import { InstantRules } from "../shared/rules/instant.js";
import { SESSION_MAX_LIFETIME_MS, SESSION_TTL_MS } from "../shared/rules/parameters.js";
import { TextRules } from "../shared/rules/text.js";
import type { CompanyId } from "../shared/value-objects/company-id.js";
import type { SessionId } from "../shared/value-objects/session-id.js";
import type { UserId } from "../shared/value-objects/user-id.js";
import type { SessionOpenProps, SessionProps, SessionView } from "./dto.js";
import { SessionError } from "./errors.js";
import { SessionRules } from "./rules.js";

/**
 * La llave del constructor que **no** re-valida el tope absoluto (S16).
 *
 * No se exporta a proposito: deja que `rehydrate` sea la unica puerta para una fila guardada, y que
 * "aceptar cualquier instante" sea imposible desde afuera del modulo.
 */
const STORED = Symbol("Session.stored");

/**
 * Una sesion abierta: el token con estado en servidor de D39, no un JWT.
 *
 * Hay dos plazos y no uno. `expiresAt` es la ventana corta de 12 horas que se renueva al rotar;
 * `absoluteExpiresAt` es el tope de la cadena, contado desde su primera emision, y no se renueva
 * nunca: rotar no es un login nuevo (S7, D13).
 *
 * Es inmutable y el dominio no lee el reloj: toda operacion que depende del tiempo recibe `now`.
 * Que el usuario tenga una sola sesion activa **no** se decide aca: el login de T8 revoca la
 * anterior a traves del repositorio (S7).
 *
 * Los instantes no se pasan a mano (S16): `open` abre una cadena nueva y `reopenChain` la reabre
 * rotando la ventana, y las dos derivan los plazos de las constantes de D13. `rehydrate` es la unica
 * puerta para una fila guardada, y es la unica que se saltea el tope absoluto.
 */
export class Session {
  readonly id: SessionId;
  readonly userId: UserId;
  readonly companyId: CompanyId;
  readonly tokenHash: string;
  readonly #issuedAt: number;
  readonly #expiresAt: number;
  readonly #absoluteExpiresAt: number;
  readonly #revokedAt: number | undefined;
  readonly deviceLabel: string | undefined;

  /**
   * Abrir una sesion nueva: la unica puerta que **deriva** los dos plazos (S16).
   *
   * `issuedAt` es `now`, la ventana son 12 horas y el tope de la cadena son 7 dias, contados desde
   * esta emision. Antes de esta factory los instantes los ponia el llamador y el tope dependia de su
   * disciplina; ahora los pone el dominio, que es quien los puede garantizar.
   *
   * El `id` lo sigue trayendo el llamador: generarlo es del puerto `IdGenerator` (T8) y el dominio no
   * inventa identificadores.
   */
  static open(props: SessionOpenProps): Session {
    const issuedAt = Session.instant("now", props.now);

    return new Session({
      id: props.id,
      userId: props.userId,
      companyId: props.companyId,
      tokenHash: props.tokenHash,
      issuedAt: new Date(issuedAt),
      expiresAt: new Date(issuedAt + SESSION_TTL_MS),
      absoluteExpiresAt: new Date(issuedAt + SESSION_MAX_LIFETIME_MS),
      ...(props.deviceLabel === undefined ? {} : { deviceLabel: props.deviceLabel }),
    });
  }

  /**
   * Reabrir la cadena de una fila vigente, rotando su ventana (S16).
   *
   * Es `rotate` visto desde afuera del agregado: `previous` son los campos de la fila guardada —con
   * el hash del token **nuevo**, que es el que la ventana nueva va a llevar— y el tope que sobrevive
   * es el de la primera emision de la cadena, no `now + 7 dias`. Como pasa por `rehydrate`, una
   * cadena revocada o una que ya gasto su ventana se rechazan con el mismo error que `rotate`: eso
   * es un login nuevo, y un login nuevo es `open`.
   */
  static reopenChain(previous: SessionProps, now: Date): Session {
    return Session.rehydrate(previous).rotate(previous.tokenHash, now);
  }

  /**
   * Leer una fila guardada, sin re-validar el tope absoluto (S16).
   *
   * Todo lo demas se valida igual que en el constructor: instantes reales, ventana que no termina
   * antes de empezar, hash con forma de hash. Lo unico que se saltea es la vida maxima, porque es
   * una regla de **emision** y no de lectura: una fila escrita antes de esta regla —o por un
   * llamador viejo— tiene que poder cargarse, revocarse y rotarse. El tope igual gana donde se
   * decide si la sesion sirve, que es `isActiveAt`.
   */
  static rehydrate(props: SessionProps): Session {
    return new Session(props, STORED);
  }

  /**
   * El unico constructor. El segundo parametro es la llave de `rehydrate` (ver `STORED`): desde
   * afuera del modulo solo se puede omitir, asi que toda construccion directa paga el tope.
   */
  constructor(props: SessionProps, stored?: typeof STORED) {
    if (!SessionRules.isTokenHash(props.tokenHash)) {
      throw SessionError.invalidTokenHash();
    }

    this.#issuedAt = Session.instant("issuedAt", props.issuedAt);
    this.#expiresAt = Session.instant("expiresAt", props.expiresAt);
    this.#absoluteExpiresAt = Session.instant("absoluteExpiresAt", props.absoluteExpiresAt);

    if (!SessionRules.isWindow(props.issuedAt, props.expiresAt, props.absoluteExpiresAt)) {
      throw SessionError.invalidWindow(
        "expiresAt and absoluteExpiresAt must both be after issuedAt",
      );
    }

    // El tope es una garantia del agregado, no una convencion del llamador (S16). La fila guardada
    // entra con la llave de `rehydrate`: lo que puede violar esta regla es una emision, no una fila.
    if (
      stored !== STORED &&
      !SessionRules.isLifetimeWithinCap(this.#issuedAt, this.#absoluteExpiresAt)
    ) {
      throw SessionError.lifetimeExceeded(
        new Date(this.#issuedAt),
        new Date(this.#absoluteExpiresAt),
      );
    }

    // Ausente es viva. Presente pero invalido —`null` incluido— no puede pasar por viva (L13).
    this.#revokedAt =
      props.revokedAt === undefined ? undefined : Session.instant("revokedAt", props.revokedAt);

    if (props.deviceLabel !== undefined && !SessionRules.isDeviceLabel(props.deviceLabel)) {
      throw SessionError.invalidDeviceLabel(props.deviceLabel);
    }

    this.deviceLabel =
      props.deviceLabel === undefined ? undefined : TextRules.normalizeText(props.deviceLabel);
    this.id = props.id;
    this.userId = props.userId;
    this.companyId = props.companyId;
    this.tokenHash = TextRules.normalizeText(props.tokenHash);
    Object.freeze(this);
  }

  get issuedAt(): Date {
    return new Date(this.#issuedAt);
  }

  get expiresAt(): Date {
    return new Date(this.#expiresAt);
  }

  get absoluteExpiresAt(): Date {
    return new Date(this.#absoluteExpiresAt);
  }

  get revokedAt(): Date | undefined {
    return this.#revokedAt === undefined ? undefined : new Date(this.#revokedAt);
  }

  get isRevoked(): boolean {
    return this.#revokedAt !== undefined;
  }

  /**
   * Si la sesion sigue sirviendo en `now`.
   *
   * La ventana tiene dos bordes (S9): antes de `issuedAt` la sesion todavia no empieza y no sirve,
   * asi que aceptarla convertiria una fila con la emision corrida al futuro en una credencial valida
   * por adelantado. El borde de arriba incluye el instante exacto —a las `expiresAt` la sesion ya no
   * vale— y el tope absoluto gana sobre la ventana, aunque una fila traida de la base tenga la
   * ventana corrida mas alla: el tope es una garantia, no una sugerencia.
   *
   * Estar antes de la emision **no** es estar vencida, y `isExpiredAt` sigue contestando que no por
   * eso: vencida es haber muerto por tiempo, y una sesion que aun no empezo no murio de nada. La
   * pregunta operativa —¿sirve?— la contesta siempre esta.
   */
  isActiveAt(now: Date): boolean {
    Session.assertInstant("now", now);

    return !this.isRevoked && now.getTime() >= this.#issuedAt && now.getTime() < this.deadline;
  }

  /**
   * Si la sesion murio por tiempo, que es distinto de estar revocada.
   *
   * Una sesion revocada no esta vencida: esta revocada, en cualquier instante (la misma distincion
   * que hace `Invitation` con `expired` y `revoked`).
   */
  isExpiredAt(now: Date): boolean {
    Session.assertInstant("now", now);

    return !this.isRevoked && now.getTime() >= this.deadline;
  }

  /** Si la sesion es de ese usuario. Se compara por valor, no por identidad del objeto. */
  belongsTo(userId: UserId): boolean {
    return this.userId.equals(userId);
  }

  /**
   * Cerrar la sesion. No es idempotente a proposito: revocar lo ya revocado es un error con nombre,
   * y revocar lo ya vencido tambien, porque anotarlo como revocado seria escribir un hecho que no
   * ocurrio.
   */
  revoke(now: Date): Session {
    Session.assertInstant("now", now);
    this.assertAlive(now);

    // Derivada de una fila existente, la copia no vuelve a juzgar el tope: si esta sesion entro por
    // `rehydrate`, revocarla no puede fallar por una regla de emision (S16).
    return new Session(
      {
        id: this.id,
        userId: this.userId,
        companyId: this.companyId,
        tokenHash: this.tokenHash,
        issuedAt: this.issuedAt,
        expiresAt: this.expiresAt,
        absoluteExpiresAt: this.absoluteExpiresAt,
        revokedAt: new Date(now.getTime()),
        ...(this.deviceLabel === undefined ? {} : { deviceLabel: this.deviceLabel }),
      },
      STORED,
    );
  }

  /**
   * Cambiar el token de la sesion y abrir una ventana nueva de 12 horas (S7, D13).
   *
   * La sesion es la misma —mismo id, mismo usuario, misma compania y el mismo tope absoluto—; lo que
   * cambia es el secreto y la ventana. Si `now + 12 h` pasa el tope, la ventana se recorta al tope
   * en vez de pasarlo.
   *
   * El dominio **no** revoca a la sesion anterior: reemplazarla es del caso de uso (T8), que es quien
   * sabe si la persistencia guarda una fila o dos.
   */
  rotate(newTokenHash: string, now: Date): Session {
    Session.assertInstant("now", now);
    this.assertAlive(now);

    const windowEnd = Math.min(now.getTime() + SESSION_TTL_MS, this.#absoluteExpiresAt);

    // Igual que en `revoke`: rotar conserva el tope de la cadena tal como estaba guardado.
    return new Session(
      {
        id: this.id,
        userId: this.userId,
        companyId: this.companyId,
        tokenHash: newTokenHash,
        issuedAt: new Date(now.getTime()),
        expiresAt: new Date(windowEnd),
        absoluteExpiresAt: this.absoluteExpiresAt,
        ...(this.deviceLabel === undefined ? {} : { deviceLabel: this.deviceLabel }),
      },
      STORED,
    );
  }

  /** Vista serializable y redactada: nunca expone `tokenHash` (S19/A12). */
  toView(): SessionView {
    return Object.freeze({
      id: this.id.value,
      userId: this.userId.value,
      companyId: this.companyId.value,
      status: this.isRevoked ? "revoked" : "active",
      issuedAt: new Date(this.#issuedAt).toISOString(),
      expiresAt: new Date(this.#expiresAt).toISOString(),
      absoluteExpiresAt: new Date(this.#absoluteExpiresAt).toISOString(),
      ...(this.#revokedAt === undefined
        ? {}
        : { revokedAt: new Date(this.#revokedAt).toISOString() }),
      ...(this.deviceLabel === undefined ? {} : { deviceLabel: this.deviceLabel }),
    });
  }

  /** El instante en que la sesion deja de servir: el primero de los dos plazos. */
  private get deadline(): number {
    return Math.min(this.#expiresAt, this.#absoluteExpiresAt);
  }

  private assertAlive(now: Date): void {
    if (this.#revokedAt !== undefined) {
      throw SessionError.alreadyRevoked(new Date(this.#revokedAt));
    }

    if (this.isExpiredAt(now)) {
      throw SessionError.expired(new Date(this.deadline));
    }
  }

  private static assertInstant(field: string, value: unknown): void {
    if (!InstantRules.isInstant(value)) {
      throw SessionError.invalidInstant(field, value);
    }
  }

  /** El instante guardado, en milisegundos; un `Date` es mutable y no se guarda tal cual. */
  private static instant(field: string, value: Date): number {
    Session.assertInstant(field, value);

    return value.getTime();
  }
}
