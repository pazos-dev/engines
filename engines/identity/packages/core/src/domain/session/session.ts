import { InstantRules } from "../shared/rules/instant.js";
import { SESSION_TTL_MS } from "../shared/rules/parameters.js";
import { TextRules } from "../shared/rules/text.js";
import type { CompanyId } from "../shared/value-objects/company-id.js";
import type { SessionId } from "../shared/value-objects/session-id.js";
import type { UserId } from "../shared/value-objects/user-id.js";
import type { SessionProps } from "./dto.js";
import { SessionError } from "./errors.js";
import { SessionRules } from "./rules.js";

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

  constructor(props: SessionProps) {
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

    // Ausente es viva. Presente pero invalido —`null` incluido— no puede pasar por viva (L13).
    this.#revokedAt =
      props.revokedAt === undefined ? undefined : Session.instant("revokedAt", props.revokedAt);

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
   * El vencimiento incluye el instante exacto: a las `expiresAt` la sesion ya no vale. El tope
   * absoluto gana sobre la ventana, aunque una fila traida de la base tenga la ventana corrida mas
   * alla: el tope es una garantia, no una sugerencia.
   */
  isActiveAt(now: Date): boolean {
    Session.assertInstant("now", now);

    return !this.isRevoked && now.getTime() < this.deadline;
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

    return new Session({
      id: this.id,
      userId: this.userId,
      companyId: this.companyId,
      tokenHash: this.tokenHash,
      issuedAt: this.issuedAt,
      expiresAt: this.expiresAt,
      absoluteExpiresAt: this.absoluteExpiresAt,
      revokedAt: new Date(now.getTime()),
    });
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

    return new Session({
      id: this.id,
      userId: this.userId,
      companyId: this.companyId,
      tokenHash: newTokenHash,
      issuedAt: new Date(now.getTime()),
      expiresAt: new Date(windowEnd),
      absoluteExpiresAt: this.absoluteExpiresAt,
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
