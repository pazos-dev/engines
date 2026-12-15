import { DomainError } from "./domain-error.js";

/**
 * Raiz de los errores del identificador de sesion.
 *
 * Como el resto de los ids del motor es opaco: lo genera el host y aca solo se decide que exista.
 */
export class SessionIdError extends DomainError {
  static invalid(message = "session id must be a non-empty string"): SessionIdError {
    return new SessionIdError(message, "InvalidSessionIdError");
  }
}
