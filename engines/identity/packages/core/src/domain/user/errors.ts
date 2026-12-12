import { DomainError } from "../shared/errors/domain-error.js";
import type { UserStatus } from "./dto.js";

/**
 * Raiz de los errores del usuario.
 *
 * Una sola clase con constructores nombrados: quien la atrapa cubre cualquier regla rota del
 * agregado con un import, y cada error conserva su nombre.
 */
export class UserError extends DomainError {
  static cannotTransition(from: UserStatus, to: UserStatus): UserError {
    return new UserError(`a ${from} user cannot become ${to}`, "UserTransitionError");
  }

  static unknownStatus(value: unknown): UserError {
    return new UserError(`unknown user status ${String(value)}`, "UnknownUserStatusError");
  }
}
