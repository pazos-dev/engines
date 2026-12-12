import { DomainError } from "./domain-error.js";

/**
 * Raiz de los errores del identificador de usuario.
 *
 * El identificador es opaco: el motor no sabe si el host lo genera con uuid, cuid o un contador.
 * Lo unico que decide aca es que exista y que no venga vacio.
 */
export class UserIdError extends DomainError {
  static invalid(message = "user id must be a non-empty string"): UserIdError {
    return new UserIdError(message, "InvalidUserIdError");
  }
}
