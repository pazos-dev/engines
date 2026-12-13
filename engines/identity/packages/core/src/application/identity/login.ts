import type { Credential } from "../../domain/credential/index.js";
import { Session } from "../../domain/session/index.js";
import {
  CompanyId,
  Email,
  SESSION_MAX_LIFETIME_MS,
  SESSION_TTL_MS,
  SessionId,
} from "../../domain/shared/index.js";
import type { Clock, IdGenerator, PasswordHasher, TokenGenerator } from "../shared/index.js";
import type { SessionRepository } from "../session/index.js";
import { AuthenticationError } from "./errors.js";
import { requirePlainPassword } from "./plain-password.js";
import type { CredentialRepository, UserRepository } from "./ports.js";

/**
 * Hash de relleno, con la forma de un hash real y sin contrasena que lo satisfaga.
 *
 * Corre cuando el correo no existe o la cuenta no tiene credencial, para que ese intento cueste lo
 * mismo que una contrasena equivocada. Sin el, "esa cuenta no existe" responde en microsegundos y
 * "la contrasena esta mal" en 232 ms: el tiempo solo alcanza para listar el padron de usuarios.
 */
const TIMING_DECOY_HASH = `scrypt$N=32768,r=8,p=1$${"0".repeat(64)}`;

/** Lo que manda el host para entrar: el correo, la contrasena y la compania con la que se entra. */
export interface LoginInput {
  readonly email: string;
  readonly password: string;
  /**
   * La compania activa de la sesion (S2).
   *
   * La resuelve el host a partir de la membresia (T10) y la sesion la fija: la misma persona en dos
   * companias son dos sesiones distintas, nunca una sesion que cambia de compania por detras.
   */
  readonly companyId: string;
}

/**
 * Lo que devuelve un login.
 *
 * El token crudo viaja en su propio campo porque el host es el unico que lo necesita: lo pone en una
 * cookie o en un encabezado y lo olvida. La sesion guardada tiene el hash (D39), asi que este es el
 * unico instante en que el crudo existe fuera del portador.
 */
export interface LoginResult {
  readonly session: Session;
  readonly token: string;
}

/**
 * Entrar: probar la contrasena y abrir la sesion unica del usuario (S1, S7, S8, D38, D39).
 *
 * El orden importa y es el de la seguridad, no el de la escritura:
 *
 * 1. El `Email` se construye primero, asi que un correo mal formado muere en el dominio y no llega
 *    a ningun puerto.
 * 2. La contrasena se valida sin tocarla: ausente e invalida son dos errores distintos (L13). Esos
 *    dos mensajes son los unicos que distinguen algo, y no dicen nada de ninguna cuenta.
 * 3. La compania se valida antes de leer nada: una sesion sin compania no sirve para operar.
 * 4. Todo desenlace del intento —correo desconocido, cuenta sin credencial, contrasena equivocada,
 *    usuario suspendido o dado de baja— responde **el mismo error con el mismo mensaje**. Distinguir
 *    "esa cuenta no existe" de "la contrasena esta mal" es entregarle a quien prueba contrasenas el
 *    padron de usuarios del sistema.
 * 5. La verificacion de la contrasena corre **antes** del chequeo de estado. Una cuenta suspendida
 *    tarda lo mismo que una activa con la contrasena mal: si respondiera antes, el tiempo diria que
 *    la cuenta existe y esta frenada.
 * 6. Un hash que quedo atras de los parametros de hoy se rehace aca (D38), con la contrasena que el
 *    usuario acaba de escribir, que es la unica vez que esta disponible en claro.
 * 7. La sesion anterior del usuario se revoca en la misma llamada (S7). Se revoca **antes** de
 *    emitir la nueva: si la emision falla, el usuario queda sin sesion y vuelve a entrar, que es
 *    mejor que quedar con dos vivas. El adaptador envuelve las dos escrituras en una transaccion
 *    (T14); sin eso, un corte entre ellas deja al usuario con la sesion vieja revocada y sin la
 *    nueva, que tambien se arregla volviendo a entrar.
 * 8. La ventana nueva son 12 horas (D13) y la cadena arranca con un tope absoluto de 7 dias que
 *    rotar no mueve: un login es una cadena nueva, una rotacion no (T7).
 */
export class Login {
  private constructor() {}

  static async execute(
    users: UserRepository,
    credentials: CredentialRepository,
    sessions: SessionRepository,
    hasher: PasswordHasher,
    tokens: TokenGenerator,
    ids: IdGenerator,
    clock: Clock,
    input: LoginInput,
  ): Promise<LoginResult> {
    const email = new Email(input.email);
    const password = requirePlainPassword(input.password, {
      missing: () => AuthenticationError.missingPassword(),
      invalid: () => AuthenticationError.invalidPassword(),
    });
    const companyId = new CompanyId(input.companyId);

    const user = await users.findByEmail(email);
    if (user === null) {
      await hasher.verify(password, TIMING_DECOY_HASH);
      throw AuthenticationError.invalidCredentials();
    }

    const credential = await credentials.findByUserId(user.id);
    if (credential === null) {
      await hasher.verify(password, TIMING_DECOY_HASH);
      throw AuthenticationError.invalidCredentials();
    }

    if (!(await hasher.verify(password, credential.passwordHash))) {
      throw AuthenticationError.invalidCredentials();
    }

    // Despues de verificar, nunca antes: ver el punto 5 del comentario de la clase.
    if (!user.isActive) {
      throw AuthenticationError.invalidCredentials();
    }

    const now = clock.now();
    await Login.rehashIfStale(credentials, hasher, credential, password, now);

    const previous = await sessions.findActiveByUser(user.id, now);
    if (previous !== null) {
      await sessions.update(previous.revoke(now));
    }

    const issued = await tokens.issue();
    const session = new Session({
      id: new SessionId(ids.newId()),
      userId: user.id,
      companyId,
      tokenHash: issued.tokenHash,
      issuedAt: now,
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
      absoluteExpiresAt: new Date(now.getTime() + SESSION_MAX_LIFETIME_MS),
    });

    await sessions.insert(session);

    return { session, token: issued.token };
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
