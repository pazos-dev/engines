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
  /**
   * Cuando se verifico el correo, si se verifico.
   *
   * D40 pide crear un usuario "sin verificar" al invitar a alguien que no existe, asi que el estado
   * tiene que vivir en el usuario y no en una tabla aparte: sin esto, "sin verificar" no es un hecho
   * guardado, es una suposicion del host.
   */
  readonly emailVerifiedAt?: Date;
}
