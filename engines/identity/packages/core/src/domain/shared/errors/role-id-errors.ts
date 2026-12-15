import { DomainError } from "./domain-error.js";

/**
 * Raiz de los errores del identificador de rol.
 *
 * Los roles base (`owner`, `admin`, `member`, `accountant`) tambien tienen id: ninguna regla del
 * dominio compara roles por nombre, se comparan por id o por conjunto de permisos (D23).
 */
export class RoleIdError extends DomainError {
  static invalid(message = "role id must be a non-empty string"): RoleIdError {
    return new RoleIdError(message, "InvalidRoleIdError");
  }
}
