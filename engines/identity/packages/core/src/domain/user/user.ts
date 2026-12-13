import type { Email } from "../shared/value-objects/email.js";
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

    return new User({ id: this.id, email: this.email, status });
  }
}
