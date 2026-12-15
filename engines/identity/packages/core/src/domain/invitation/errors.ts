import { DomainError } from "../shared/errors/domain-error.js";
import type { InvitationStatus } from "./dto.js";
import { MAX_TOKEN_HASH_LENGTH, MIN_TOKEN_HASH_LENGTH } from "./rules.js";

/**
 * Raiz de los errores de la invitacion.
 *
 * Un solo error con constructores nombrados: quien lo atrapa cubre cualquier regla rota del
 * agregado con un import, y cada caso conserva su nombre. Ningun constructor recibe el hash ni el
 * token: un secreto bearer no se escribe en un mensaje que puede terminar en un log (D19).
 */
export class InvitationError extends DomainError {
  static cannotTransition(from: InvitationStatus, to: InvitationStatus): InvitationError {
    return new InvitationError(
      `a ${from} invitation cannot become ${to}`,
      "InvitationTransitionError",
    );
  }

  static unknownStatus(value: unknown): InvitationError {
    return new InvitationError(
      `unknown invitation status ${String(value)}`,
      "UnknownInvitationStatusError",
    );
  }

  static expired(expiresAt: Date): InvitationError {
    return new InvitationError(
      `the invitation expired at ${expiresAt.toISOString()}`,
      "InvitationExpiredError",
    );
  }

  static notYetExpired(expiresAt: Date): InvitationError {
    return new InvitationError(
      `the invitation is still valid: it expires at ${expiresAt.toISOString()}`,
      "InvitationNotExpiredError",
    );
  }

  static invalidInstant(field: string, value: unknown): InvitationError {
    return new InvitationError(
      `invitation ${field} must be a valid date, got ${String(value)}`,
      "InvalidInvitationInstantError",
    );
  }

  static invalidTokenHash(): InvitationError {
    return new InvitationError(
      `a token hash must be ${MIN_TOKEN_HASH_LENGTH} to ${MAX_TOKEN_HASH_LENGTH} characters of text without whitespace`,
      "InvalidInvitationTokenHashError",
    );
  }

  static invalidRoleIds(value: unknown): InvitationError {
    return new InvitationError(
      `invitation roles must be a list of role ids, got ${String(value)}`,
      "InvalidInvitationRoleIdsError",
    );
  }

  static invalidRoleId(value: unknown): InvitationError {
    return new InvitationError(`not a role id: ${String(value)}`, "InvalidInvitationRoleIdError");
  }

  static invalidInvitedBy(value: unknown): InvitationError {
    return new InvitationError(
      `invitation inviter must be a user id, got ${String(value)}`,
      "InvalidInvitationInviterError",
    );
  }

  static timestampMismatch(field: string, status: InvitationStatus): InvitationError {
    return new InvitationError(
      `invitation ${field} only belongs to a terminal state consistent with it, got ${status}`,
      "InvitationTimestampMismatchError",
    );
  }
}
