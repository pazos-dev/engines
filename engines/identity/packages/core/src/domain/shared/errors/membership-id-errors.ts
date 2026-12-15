import { DomainError } from "./domain-error.js";

/**
 * Raiz de los errores del identificador de membresia.
 *
 * Como el resto de los ids del motor es opaco: lo genera el host y aca solo se decide que exista.
 */
export class MembershipIdError extends DomainError {
  static invalid(message = "membership id must be a non-empty string"): MembershipIdError {
    return new MembershipIdError(message, "InvalidMembershipIdError");
  }
}
