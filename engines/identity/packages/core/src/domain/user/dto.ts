import type { Email } from "../shared/value-objects/email.js";
import type { UserId } from "../shared/value-objects/user-id.js";

/**
 * Estados del usuario (D30). `deleted` es terminal: D41 conserva el historial de quien opero, asi
 * que borrar no es un paso previo a otra cosa.
 */
export type UserStatus = "active" | "suspended" | "deleted";

export interface UserProps {
  readonly id: UserId;
  readonly email: Email;
  readonly status?: UserStatus;
}
