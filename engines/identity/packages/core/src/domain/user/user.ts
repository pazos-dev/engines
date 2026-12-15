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

  constructor(props: UserProps) {
    // Un estado ausente se completa con `active`. Uno presente pero invalido, `null` incluido, no.
    const status = props.status === undefined ? "active" : props.status;

    if (!UserRules.isStatus(status)) {
      throw UserError.unknownStatus(status);
    }

    this.id = props.id;
    this.email = props.email;
    this.status = status;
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

  suspend(): User {
    return this.transitionTo("suspended");
  }

  reactivate(): User {
    return this.transitionTo("active");
  }

  delete(): User {
    return this.transitionTo("deleted");
  }

  private transitionTo(status: UserStatus): User {
    if (!UserRules.canTransition(this.status, status)) {
      throw UserError.cannotTransition(this.status, status);
    }

    // D41: la baja anonimiza el email y conserva la fila. La direccion derivada lleva el id para no
    // chocar con la unicidad de `user(email_normalizado)` si dos personas distintas se dan de baja,
    // y libera la direccion original para que la misma persona pueda volver a registrarse.
    if (status === "deleted") {
      return new User({ id: this.id, email: anonymizedEmail(this.id), status });
    }

    return new User({ id: this.id, email: this.email, status });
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
