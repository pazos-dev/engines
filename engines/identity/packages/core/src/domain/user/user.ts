import { Email } from "../shared/value-objects/email.js";
import type { UserId } from "../shared/value-objects/user-id.js";
import type { UserProps, UserStatus } from "./dto.js";
import { UserError } from "./errors.js";
import { UserRules } from "./rules.js";

/**
 * Usuario del motor: la identidad de una persona, no su pertenencia a una compania.
 *
 * La relacion con las companias vive en `Membership` (D3): aca no hay `companyId`. Es inmutable, asi
 * que cada transicion devuelve un usuario nuevo y el original no cambia de estado.
 */
export class User {
  readonly id: UserId;
  readonly email: Email;
  readonly status: UserStatus;
  /** Epoch en milisegundos, o `null` si el correo no se verifico todavia. */
  private readonly emailVerifiedAtMs: number | null;

  constructor(props: UserProps) {
    // Un estado ausente se completa con `active`. Uno presente pero invalido, `null` incluido, no.
    const status = props.status === undefined ? "active" : props.status;

    if (!UserRules.isStatus(status)) {
      throw UserError.unknownStatus(status);
    }

    this.id = props.id;
    this.email = props.email;
    this.status = status;
    this.emailVerifiedAtMs = User.copyInstant(props.emailVerifiedAt);
    Object.freeze(this);
  }

  get isActive(): boolean {
    return this.status === "active";
  }

  get isSuspended(): boolean {
    return this.status === "suspended";
  }

  get isDeleted(): boolean {
    return this.status === "deleted";
  }

  get isEmailVerified(): boolean {
    return this.emailVerifiedAtMs !== null;
  }

  /**
   * El instante de verificacion, como copia: `Object.freeze` no congela un `Date`, asi que devolver
   * el guardado dejaria que quien lo recibe lo mueva por dentro del agregado.
   */
  get emailVerifiedAt(): Date | null {
    return this.emailVerifiedAtMs === null ? null : new Date(this.emailVerifiedAtMs);
  }

  /**
   * Marca el correo como verificado (D31, D40).
   *
   * Un correo ya verificado no se vuelve a verificar: el desafio es de un solo uso, asi que el
   * segundo intento tiene que morir en el desafio y no reescribir la fecha en silencio.
   */
  verifyEmail(now: Date): User {
    const instant = User.requireInstant(now, (value) => UserError.invalidInstant(value));

    if (this.isEmailVerified) {
      throw UserError.emailAlreadyVerified();
    }

    if (this.status === "deleted") {
      throw UserError.cannotVerifyDeletedUser();
    }

    return new User({
      id: this.id,
      email: this.email,
      status: this.status,
      emailVerifiedAt: instant,
    });
  }

  suspend(): User {
    return this.transitionTo("suspended");
  }

  reactivate(): User {
    return this.transitionTo("active");
  }

  delete(): User {
    return this.transitionTo("deleted");
  }

  private static requireInstant(value: unknown, fail: (value: unknown) => Error): Date {
    if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
      throw fail(value);
    }

    return new Date(value.getTime());
  }

  private static copyInstant(value: Date | undefined): number | null {
    if (value === undefined) {
      return null;
    }

    return User.requireInstant(value, (invalid) => UserError.invalidInstant(invalid)).getTime();
  }

  private transitionTo(status: UserStatus): User {
    if (!UserRules.canTransition(this.status, status)) {
      throw UserError.cannotTransition(this.status, status);
    }

    // D41: la baja anonimiza el email y conserva la fila para el historial. El instante de
    // verificacion pertenece a la direccion original: con ella anonimizada, no se arrastra.
    if (status === "deleted") {
      return new User({ id: this.id, email: anonymizedEmail(this.id), status });
    }

    if (this.emailVerifiedAtMs === null) {
      return new User({ id: this.id, email: this.email, status });
    }

    // `exactOptionalPropertyTypes`: un campo opcional se omite o viene con valor, nunca `undefined`.
    return new User({
      id: this.id,
      email: this.email,
      status,
      emailVerifiedAt: new Date(this.emailVerifiedAtMs),
    });
  }
}

/** La direccion que queda en una baja: opaca, unica por usuario y con forma de email valida. */
function anonymizedEmail(id: UserId): Email {
  const marker = id.value
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");

  return new Email(`deleted-${marker === "" ? "user" : marker}@users.invalid`);
}
