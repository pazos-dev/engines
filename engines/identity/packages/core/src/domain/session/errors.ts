import { DomainError } from "../shared/errors/domain-error.js";
import { SESSION_MAX_LIFETIME_MS } from "../shared/rules/parameters.js";
import { SECRET_HASH_MAX_LENGTH, SECRET_HASH_MIN_LENGTH } from "../shared/rules/secret-hash.js";
import { MAX_SESSION_DEVICE_LABEL_LENGTH } from "./rules.js";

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

  /**
   * Una cadena emitida para vivir mas que el tope de D13 (S16).
   *
   * Es un error de **emision**: la fila guardada entra por `Session.rehydrate`, asi que leer una
   * sesion vieja no puede morir aca.
   */
  static lifetimeExceeded(issuedAt: Date, absoluteExpiresAt: Date): SessionError {
    return new SessionError(
      `a session issued at ${issuedAt.toISOString()} cannot stay alive until ${absoluteExpiresAt.toISOString()}: the maximum lifetime is ${SESSION_MAX_LIFETIME_MS} ms`,
      "SessionLifetimeExceededError",
    );
  }

  /** La etiqueta opcional de dispositivo no es texto valido o pasa el tope (S22). */
  static invalidDeviceLabel(value: unknown): SessionError {
    return new SessionError(
      `a session device label must be non-empty text of at most ${MAX_SESSION_DEVICE_LABEL_LENGTH} characters, got ${String(value)}`,
      "InvalidSessionDeviceLabelError",
    );
  }

  /** La politica de sesiones vivas concurrentes que llego del host no se puede aplicar (S22, A16). */
  static invalidSessionPolicy(reason: string, value: unknown): SessionError {
    return new SessionError(
      `session policy ${reason}, got ${String(value)}`,
      "InvalidSessionPolicyError",
    );
  }
}
