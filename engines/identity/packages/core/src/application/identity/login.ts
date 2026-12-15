import {
  DEFAULT_LOCKOUT_POLICY,
  LockoutRules,
  type Credential,
  type LockoutPolicy,
  type LockoutState,
} from "../../domain/credential/index.js";
import {
  DEFAULT_SESSION_POLICY,
  Session,
  SessionPolicyRules,
  type SessionPolicy,
  type SessionView,
} from "../../domain/session/index.js";
import { CompanyId, Email, SessionId, type UserId } from "../../domain/shared/index.js";
import type { User } from "../../domain/user/index.js";
import { AuditEntry, IdentityEvents } from "../shared/index.js";
import type {
  AuditWriter,
  Clock,
  IdentityEvent,
  IdGenerator,
  PasswordHasher,
  TokenGenerator,
} from "../shared/index.js";
import type { CompanyRepository } from "../company/index.js";
import { CompanyContextError, SessionPolicyError } from "../session/index.js";
import type { SessionRepository } from "../session/index.js";
import { AuthenticationError } from "./errors.js";
import { requirePlainPassword } from "./plain-password.js";
import { runLockedForUser } from "./user-lock.js";
import type {
  CredentialRepository,
  MembershipReader,
  UserRepository,
  UserUnitOfWork,
} from "./ports.js";

/** Lo que manda el host para entrar: el correo, la contrasena y la compania con la que se entra. */
export interface LoginInput {
  readonly email: string;
  readonly password: string;
  /**
   * La compania activa de la sesion (S2, S14).
   *
   * El host elige **cual** —la que la persona selecciono, o la unica que tiene— y el motor verifica
   * **si puede**: la membresia del usuario en esa compania tiene que existir y estar activa, o no se
   * emite sesion. Lo que no vale es la palabra del host. Mientras la pertenencia se resolvia afuera,
   * cualquiera con una contrasena valida entraba a una compania de la que no era miembro, y la
   * compania viaja adentro de la sesion.
   *
   * La sesion la fija: la misma persona en dos companias son dos sesiones distintas, nunca una
   * sesion que cambia de compania por detras.
   */
  readonly companyId: string;
  /** Identificador de correlacion de la request, para la auditoria (A6). */
  readonly correlationId?: string | undefined;
  /** Etiqueta opaca del cliente o dispositivo, sin vinculo a hardware (S22, A16). */
  readonly deviceLabel?: string | undefined;
}

/**
 * Lo que devuelve un login.
 *
 * El token crudo viaja en su propio campo porque el host es el unico que lo necesita: lo pone en una
 * cookie o en un encabezado y lo olvida. La sesion guardada tiene el hash (D39), asi que este es el
 * unico instante en que el crudo existe fuera del portador.
 */
export interface LoginResult {
  readonly session: SessionView;
  readonly token: string;
  /** `SessionRevoked` por cada sesion que el login tumbo; vacio si no tumbo ninguna. */
  readonly events: readonly IdentityEvent[];
}

/**
 * Entrar: probar la contrasena y abrir la sesion unica del usuario (S1, S7, S8, S14, D38, D39).
 *
 * El orden importa y es el de la seguridad, no el de la escritura:
 *
 * 1. El `Email` se construye primero, asi que un correo mal formado muere en el dominio y no llega
 *    a ningun puerto.
 * 2. La contrasena se valida sin tocarla: ausente e invalida son dos errores distintos (L13). Esos
 *    dos mensajes son los unicos que distinguen algo, y no dicen nada de ninguna cuenta.
 * 3. La compania se valida antes de leer nada: una sesion sin compania no sirve para operar. Que el
 *    usuario **pueda** entrar a esa compania se decide mas abajo, con la membresia en la mano (S14).
 * 4. Todo desenlace del intento —correo desconocido, cuenta sin credencial, contrasena equivocada,
 *    usuario suspendido o dado de baja, **cuenta bloqueada**— responde **el mismo error con el mismo
 *    mensaje**. Distinguir "esa cuenta no existe" de "la contrasena esta mal" o de "la cuenta esta
 *    frenada" es entregarle a quien prueba contrasenas el padron de usuarios del sistema y el estado
 *    de cada cuenta (S4). El relleno de S15 se paga por el puerto, no con un literal aca.
 * 5. La verificacion de la contrasena corre **antes** del chequeo de estado. Una cuenta suspendida
 *    tarda lo mismo que una activa con la contrasena mal: si respondiera antes, el tiempo diria que
 *    la cuenta existe y esta frenada.
 * 6. Un bloqueo vigente de D34 se mira **antes** del KDF y desde la credencial que ya se leyo: si la
 *    cuenta esta bloqueada no se paga scrypt. Es la resistencia a la denegacion de servicio por
 *    hashing de S4 —un atacante no puede usar la cuenta como amortiguador de CPU— y por eso el
 *    rechazo por bloqueo es el mismo error opaco del punto 4. El bloqueo se vuelve a mirar adentro
 *    del bloqueo del usuario, porque la lectura de afuera puede ser vieja: la que decide es la de
 *    adentro.
 * 7. scrypt corre **una sola vez y afuera del bloqueo** (L11): se verifica contra la credencial
 *    leida y despues se pide `runLocked(user.id)`. Todo lo que decide y todo lo que escribe corre
 *    adentro de ese bloqueo, y lo primero que hace adentro es **releer** la credencial y exigir que
 *    siga siendo la que se verifico (S4): la copia de afuera es una copia vieja con otro estado
 *    posible, y ninguna escritura sale de ella. Si la fila cambio —otra contrasena, o la migracion
 *    de D38 de otro login— el intento se rechaza y la persona vuelve a entrar. Una contrasena mal
 *    tambien entra al bloqueo, pero solo para **registrar el intento fallido** (D34): el contador se
 *    mueve en la base con una sola sentencia, y el bloqueo del usuario serializa ese contador contra
 *    el reinicio de un login exitoso simultaneo.
 * 8. La pertenencia se exige tambien adentro del bloqueo y **despues** de probar la contrasena: la
 *    membresia del usuario en la compania pedida tiene que existir y estar activa (S14). Antes de
 *    probarla seria un oraculo de pertenencia; despues de escribir, una escritura de mas. La
 *    compania se lee a continuacion con `CompanyRepository` y se exige activa (A4): una compania
 *    suspendida o archivada no recibe sesiones nuevas.
 * 9. El contador de D34 se reinicia cuando el login ya paso todas las pruebas. El lugar no es
 *    casual: mas arriba, cualquier rechazo posterior —membresia, por ejemplo— revierte la
 *    transaccion y el reinicio se perderia igual; mas abajo, la sesion ya se emitio. Y solo se
 *    escribe si habia algo que reiniciar (`hasLockoutState`), para no tocar la fila de mas.
 * 10. Un hash que quedo atras de los parametros de hoy se rehace aca (D38), con la contrasena que el
 *    usuario acaba de escribir, que es la unica vez que esta disponible en claro, y sobre la copia
 *    leida adentro del bloqueo. Rehashear no reinicia D34: son dos decisiones distintas y la segunda
 *    tiene su propio metodo del puerto.
 * 11. La politica de sesiones vivas concurrentes decide el lugar (S22, A16): se cierra lo vencido,
 *    se cuenta lo vivo con `countLiveByUser` y, si el usuario llega al tope, `revoke-oldest` revoca
 *    las mas antiguas necesarias antes de emitir la nueva o `reject` corta con
 *    `SessionLimitReachedError` sin escribir sesion. Todo corre bajo el mismo lock de S4, asi que
 *    dos logins simultaneos no pueden superar el tope. Cada sesion revocada viaja como
 *    `SessionRevoked` en el resultado (T13, D36) y **sin** el token.
 *
 *    El barrido de vencidas no es una revocacion —nadie decidio terminarlas, se terminaron— y es
 *    idempotente; va una sola vez y sin condicional.
 * 12. Los instantes de la sesion nueva los deriva el agregado (S16). Sin sesion viva, `Session.open`
 *    abre una cadena de 12 horas bajo un tope de 7 dias (D13). Con una sesion viva, `reopenChain`
 *    rota la ventana **bajo el tope que la cadena ya tenia**: volver a entrar no regala siete dias
 *    nuevos, y el login no hace aritmetica de plazos por su cuenta.
 *
 * La politica de D34 es un parametro opcional y la de sesiones concurrentes va al final: el host que
 * no las configura usa `DEFAULT_LOCKOUT_POLICY` y `DEFAULT_SESSION_POLICY`, y las llamadas que ya
 * existian siguen funcionando igual.
 */
export class Login {
  private constructor() {}

  static async execute(
    unitOfWork: UserUnitOfWork,
    users: UserRepository,
    credentials: CredentialRepository,
    memberships: MembershipReader,
    companies: CompanyRepository,
    sessions: SessionRepository,
    hasher: PasswordHasher,
    tokens: TokenGenerator,
    ids: IdGenerator,
    clock: Clock,
    input: LoginInput,
    policy: LockoutPolicy = DEFAULT_LOCKOUT_POLICY,
    audit?: AuditWriter,
    sessionPolicy: SessionPolicy = DEFAULT_SESSION_POLICY,
  ): Promise<LoginResult> {
    // La politica llega del host: si no se puede aplicar, no se empieza el intento. Un cero o un
    // `NaN` aca se convertiria en un bloqueo de duracion absurda o en ninguno.
    LockoutRules.assertValid(policy);
    SessionPolicyRules.assertValid(sessionPolicy);

    const email = new Email(input.email);
    // Un password por encima del tope del dominio se rechaza antes de cualquier puerto: no se paga
    // KDF ni se consulta la cuenta, y la respuesta es el mismo error opaco de siempre. Asi un
    // atacante no puede usar el login como amortiguador de CPU ni distinguir una cuenta bloqueada
    // de una desconocida por el error del hasher (T23, anti-DoS).
    const password = requirePlainPassword(input.password, {
      missing: () => AuthenticationError.missingPassword(),
      invalid: () => AuthenticationError.invalidPassword(),
      tooLong: () => AuthenticationError.invalidCredentials(),
    });
    const companyId = new CompanyId(input.companyId);
    const correlationId = input.correlationId;

    const fail = (userId?: string) =>
      audit?.record(
        AuditEntry.rejected({
          action: "login.failed",
          resourceType: "user",
          resourceId: userId ?? "unknown",
          occurredAt: clock.now().getTime(),
          correlationId,
        }),
      );

    const user = await users.findByEmail(email);
    if (user === null) {
      await fail();
      await Login.payDecoy(hasher, password);
      throw AuthenticationError.invalidCredentials();
    }

    const verified = await credentials.findByUserId(user.id);
    if (verified === null) {
      await fail(user.id.value);
      await Login.payDecoy(hasher, password);
      throw AuthenticationError.invalidCredentials();
    }

    // D34: el bloqueo se mira antes del KDF. La cuenta bloqueada no paga scrypt, y desde afuera el
    // rechazo es el mismo que una contrasena mala (S4).
    if (verified.isLockedAt(clock.now())) {
      await fail(user.id.value);
      throw AuthenticationError.invalidCredentials();
    }

    // scrypt corre una sola vez y afuera del bloqueo (L11): la contrasena se verifica contra la
    // copia leida, y esa copia es la prueba que el bloqueo va a exigir que siga vigente (S4).
    if (!(await hasher.verify(password, verified.passwordHash))) {
      const lockState = await Login.recordFailedAttempt(
        unitOfWork,
        credentials,
        user.id,
        verified,
        policy,
        clock,
      );
      await fail(user.id.value);
      if (lockState !== null && lockState.lockedUntil !== undefined) {
        await audit?.record(
          AuditEntry.accepted({
            action: "credential.locked",
            resourceType: "credential",
            resourceId: user.id.value,
            occurredAt: clock.now().getTime(),
            correlationId,
          }),
        );
      }
      throw AuthenticationError.invalidCredentials();
    }

    // Despues de verificar, nunca antes: ver el punto 5 del comentario de la clase.
    if (!user.isActive) {
      await fail(user.id.value);
      throw AuthenticationError.invalidCredentials();
    }

    if (!user.isEmailVerified) {
      await fail(user.id.value);
      throw AuthenticationError.emailNotVerified();
    }

    // Todo lo que decide y escribe corre bajo el bloqueo de la fila del usuario (S4): dos logins
    // simultaneos se serializan aca en vez de escribir los dos sobre lo mismo.
    try {
      // Orden de bloqueos company -> user (T23/A13): el lock de la compania serializa contra
      // SuspendMember/RemoveMember/SuspendCompany/ArchiveCompany y el de usuario contra otro login.
      return await runLockedForUser(unitOfWork, user.id, [companyId], async () => {
        const credential = Login.assertStillCurrent(
          await credentials.findByUserId(user.id),
          verified,
        );

        const now = clock.now();

        // D34: la lectura de afuera puede ser vieja. Si otra instancia bloqueo la credencial entre esa
        // lectura y este bloqueo, el intento se rechaza igual y sin escribir nada (S4).
        if (credential.isLockedAt(now)) {
          throw AuthenticationError.invalidCredentials();
        }

        // A4/S3: el usuario se relee adentro del lock. Una suspension concurrente pudo commitear entre
        // la lectura de afuera y este bloqueo; la copia vieja no puede emitir una sesion nueva.
        const currentUser = await users.findById(user.id);
        if (currentUser === null || !currentUser.isActive) {
          throw AuthenticationError.invalidCredentials();
        }

        // S14: la pertenencia se exige despues de probar la contrasena y antes de escribir nada. Antes
        // de probarla seria un oraculo de pertenencia; despues de rehashear o de emitir, habria una
        // escritura que ya no corresponde.
        const membership = await memberships.findByUserAndCompany(companyId, user.id);
        if (membership === null || !membership.isActive) {
          throw AuthenticationError.notAMemberOfCompany();
        }

        // A4: una compania suspendida o archivada no es un lugar donde operar; la lectura corre bajo
        // el bloqueo del usuario y despues de la membresia, igual que el resto de las decisiones.
        const company = await companies.findById(companyId);
        if (company === null || !company.isActive) {
          throw CompanyContextError.companyNotActive(company === null ? "missing" : company.status);
        }

        // S22/A16: se cierra lo vencido, se cuenta lo vivo y la politica decide si hay lugar. Todo
        // corre bajo el bloqueo del usuario, asi que dos logins de la misma persona no pueden leer el
        // mismo conteo y superar el tope.
        await sessions.closeExpiredByUser(user.id, now);

        const liveCount = await sessions.countLiveByUser(user.id, now);
        const live =
          liveCount > 0
            ? (await sessions.listActiveByUser(user.id, now)).toSorted(oldestSessionFirst)
            : [];
        const previous = live.at(-1) ?? null;
        const revokedSessions: Session[] = [];

        if (liveCount >= sessionPolicy.maxActiveSessionsPerUser) {
          if (sessionPolicy.onLimit === "reject") {
            throw SessionPolicyError.limitReached(sessionPolicy.maxActiveSessionsPerUser);
          }

          // Se revocan las mas viejas hasta hacer lugar para la nueva; si la politica se bajo, son
          // mas de una y el login igual entra. La copia revocada no se guarda: la escritura es estrecha.
          const toRevoke = liveCount - sessionPolicy.maxActiveSessionsPerUser + 1;

          for (const candidate of live) {
            if (revokedSessions.length >= toRevoke) {
              break;
            }

            if (await sessions.revoke(candidate.id, now)) {
              revokedSessions.push(candidate);
            }
          }
        }

        // D34: el exito reinicia el contador y el bloqueo. Se escribe solo si habia algo que reiniciar,
        // y aca: mas arriba un rechazo posterior revierte la transaccion, mas abajo la sesion ya salio.
        if (credential.hasLockoutState) {
          await credentials.resetLockout(user.id);
        }

        await Login.rehashIfStale(credentials, hasher, credential, password, now);

        const issued = await tokens.issue();
        const session = Login.openSession(
          previous,
          currentUser,
          companyId,
          issued.tokenHash,
          ids,
          now,
          input.deviceLabel,
        );

        await sessions.insert(session);

        for (const revoked of revokedSessions) {
          await audit?.record(
            AuditEntry.accepted({
              action: "session.revoked",
              resourceType: "session",
              resourceId: revoked.id.value,
              occurredAt: now.getTime(),
              actorUserId: user.id.value,
              companyId: revoked.companyId.value,
              correlationId,
            }),
          );
        }

        await audit?.record(
          AuditEntry.accepted({
            action: "login.succeeded",
            resourceType: "session",
            resourceId: session.id.value,
            occurredAt: now.getTime(),
            actorUserId: user.id.value,
            companyId: company.id.value,
            correlationId,
          }),
        );

        return {
          session: session.toView(),
          token: issued.token,
          events: IdentityEvents.of(
            ...revokedSessions.map((revoked) =>
              IdentityEvents.sessionRevoked({
                sessionId: revoked.id.value,
                userId: revoked.userId.value,
                companyId: revoked.companyId.value,
                occurredAt: now.getTime(),
              }),
            ),
          ),
        };
      });
    } catch (error) {
      const failure =
        error instanceof Error && error.name === "CompanyNotLockableError"
          ? CompanyContextError.companyNotActive("missing")
          : error;

      if (
        failure instanceof AuthenticationError ||
        failure instanceof CompanyContextError ||
        failure instanceof SessionPolicyError
      ) {
        await fail(user.id.value);
      }

      throw failure;
    }
  }

  /**
   * La credencial sobre la que se puede escribir, o nada (S4).
   *
   * Entre la lectura de afuera del bloqueo y esta pasaron cosas: la contrasena pudo cambiar, la fila
   * pudo desaparecer. La verificacion que el caso de uso ya hizo vale para el hash que leyo, no para
   * la fila de ahora, asi que la unica escritura segura es sobre una fila que sigue siendo la misma.
   * Si cambio, se responde el error de siempre y ninguna escritura sale de la copia vieja.
   *
   * La comparacion es entre dos digests guardados en el servidor —no entre una contrasena y un
   * hash—, asi que no hay secreto que el tiempo pueda delatar: lo que compara secretos es el hasher.
   *
   * Re-verificar aca la contrasena contra el hash de ahora seria lo mismo con el costo de scrypt
   * adentro de la transaccion, que L11 prohibe: el bloqueo no se paga con 232 ms de KDF. Si el hash
   * cambio, la prueba que hay en la mano es de otro estado y se rechaza (cierra, no adivina).
   */
  private static assertStillCurrent(
    credential: Credential | null,
    verified: Credential,
  ): Credential {
    if (credential === null || credential.passwordHash !== verified.passwordHash) {
      throw AuthenticationError.invalidCredentials();
    }

    return credential;
  }

  /**
   * Registrar el intento fallido de D34 bajo el bloqueo de la persona (S4).
   *
   * La contrasena no verifico, asi que el intento se cuenta. Se cuenta **adentro** del bloqueo del
   * usuario porque el reinicio de un login exitoso simultaneo escribe la misma fila: sin el bloqueo,
   * un exito podria borrar el fallo que acaba de entrar, o un fallo posterior a un exito dejaria un
   * contador que ya no corresponde a nadie. La sentencia del adaptador es atomica igual, pero el orden
   * entre el fallo y el exito tambien importa.
   *
   * La credencial se relee como en el camino exitoso: si el hash cambio entre la verificacion y el
   * bloqueo, el fallo es de otra contrasena y no se registra. La respuesta externa no cambia: es el
   * mismo error opaco de siempre.
   */
  private static async recordFailedAttempt(
    unitOfWork: UserUnitOfWork,
    credentials: CredentialRepository,
    userId: UserId,
    verified: Credential,
    policy: LockoutPolicy,
    clock: Clock,
  ): Promise<LockoutState | null> {
    return unitOfWork.runLocked(userId, async () => {
      const current = await credentials.findByUserId(userId);

      if (current === null || current.passwordHash !== verified.passwordHash) {
        return null;
      }

      return credentials.recordFailedAttempt(userId, clock.now(), policy);
    });
  }

  /**
   * La sesion nueva, armada por el dominio (S16).
   *
   * Sin sesion viva es una cadena nueva: `Session.open` deriva los dos plazos de las constantes de
   * D13 —12 horas de ventana y 7 dias de tope—, que es justo la aritmetica que antes vivia aca.
   *
   * Con una sesion viva la cadena sigue: `Session.reopenChain` rota la ventana **bajo el tope que la
   * cadena ya tenia**, asi que volver a entrar no regala siete dias nuevos, y si a la ventana nueva
   * le queda menos que el tope, se recorta al tope. Lo que se hereda son los tres instantes, no la
   * fila: el id es nuevo porque el login revoca la sesion anterior y emite otra (S7), y la compania
   * es la que se pidio, no la de la sesion que se esta cerrando.
   *
   * `reopenChain` rechaza una ventana gastada. En este flujo no puede pasar: `findActiveByUser` solo
   * devuelve sesiones vivas en `now`, asi que rotarlas nunca las encuentra revocadas ni vencidas. Si
   * pasara, el error del agregado sale antes de escribir y no se emite sesion: cerrado.
   */
  private static openSession(
    previous: Session | null,
    user: User,
    companyId: CompanyId,
    tokenHash: string,
    ids: IdGenerator,
    now: Date,
    deviceLabel: string | undefined,
  ): Session {
    const id = new SessionId(ids.newId());
    const label = deviceLabel === undefined ? {} : { deviceLabel };

    if (previous === null) {
      return Session.open({ id, userId: user.id, companyId, tokenHash, now, ...label });
    }

    return Session.reopenChain(
      {
        id,
        userId: user.id,
        companyId,
        tokenHash,
        issuedAt: previous.issuedAt,
        expiresAt: previous.expiresAt,
        absoluteExpiresAt: previous.absoluteExpiresAt,
        ...label,
      },
      now,
    );
  }

  /**
   * El costo de un intento fallido, pagado donde corresponde (S15).
   *
   * El puerto produce un hash de relleno con la forma y el costo de uno real, de una contrasena que
   * nadie conoce; aca se verifica contra el y se descarta la respuesta. El literal que vivia en este
   * archivo se fue por dos razones: un hash escrito a mano queda con los parametros de ayer el dia
   * que D38 los mueva, y el core no tiene por que conocer el formato del KDF. Sin este gasto, "esa
   * cuenta no existe" responde en microsegundos y "la contrasena esta mal" en 232 ms: el tiempo solo
   * alcanza para listar el padron de usuarios.
   */
  private static async payDecoy(hasher: PasswordHasher, password: string): Promise<void> {
    await hasher.verify(password, await hasher.decoyHash());
  }

  /**
   * La migracion perezosa de D38: el hash viejo se reconoce por su formato y se rehace al entrar.
   *
   * Hay dos preguntas y las contesta cada uno en lo suyo: el agregado sabe si el **algoritmo**
   * guardado es el de hoy, y el hasher sabe si los **parametros** que lleva adentro el string
   * quedaron atras. Un hash ilegible responde `true` en el puerto, asi que tambien se reemplaza.
   */
  private static async rehashIfStale(
    credentials: CredentialRepository,
    hasher: PasswordHasher,
    credential: Credential,
    password: string,
    now: Date,
  ): Promise<void> {
    const stale =
      credential.needsRehash(hasher.algorithm) || hasher.needsRehash(credential.passwordHash);

    if (!stale) {
      return;
    }

    const passwordHash = await hasher.hash(password);
    await credentials.save(credential.withHash(hasher.algorithm, passwordHash, now));
  }
}

function oldestSessionFirst(left: Session, right: Session): number {
  const byIssue = left.issuedAt.getTime() - right.issuedAt.getTime();

  return byIssue !== 0 ? byIssue : left.id.value.localeCompare(right.id.value);
}
