import { DomainError } from "./domain-error.js";

/**
 * Raiz de los errores del identificador de invitacion.
 *
 * Como el resto de los ids del motor es opaco: lo genera el host y aca solo se decide que exista.
 */
export class InvitationIdError extends DomainError {
  static invalid(message = "invitation id must be a non-empty string"): InvitationIdError {
    return new InvitationIdError(message, "InvalidInvitationIdError");
  }
}
