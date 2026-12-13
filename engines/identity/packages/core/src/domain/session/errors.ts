import { DomainError } from "../shared/errors/domain-error.js";
import { SECRET_HASH_MAX_LENGTH, SECRET_HASH_MIN_LENGTH } from "../shared/rules/secret-hash.js";

/**
 * Raiz de los errores de la sesion.
 *
 * Un solo error con constructores nombrados. Ninguno recibe el token ni su hash: un secreto bearer
 * no se escribe en un mensaje que puede terminar en un log (D37, AGENTS.md).
 */
export class SessionError extends DomainError {
  static alreadyRevoked(revokedAt: Date): SessionError {
    return new SessionError(
      `the session was revoked at ${revokedAt.toISOString()}`,
      "SessionAlreadyRevokedError",
    );
  }

  static expired(deadline: Date): SessionError {
    return new SessionError(
      `the session expired at ${deadline.toISOString()}`,
      "SessionExpiredError",
    );
  }

  static invalidInstant(field: string, value: unknown): SessionError {
    return new SessionError(
      `session ${field} must be a valid date, got ${String(value)}`,
      "InvalidSessionInstantError",
    );
  }

  static invalidWindow(reason: string): SessionError {
    return new SessionError(`invalid session window: ${reason}`, "InvalidSessionWindowError");
  }

  static invalidTokenHash(): SessionError {
    return new SessionError(
      `a token hash must be ${SECRET_HASH_MIN_LENGTH} to ${SECRET_HASH_MAX_LENGTH} characters of text without whitespace`,
      "InvalidSessionTokenHashError",
    );
  }
}
