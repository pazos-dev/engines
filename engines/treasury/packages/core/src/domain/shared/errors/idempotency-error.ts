import { DomainError } from "./domain-error.js";

export type IdempotencyErrorCode =
  | "INVALID_IDEMPOTENCY_KEY"
  | "INVALID_IDEMPOTENCY_FINGERPRINT"
  | "IDEMPOTENCY_KEY_CONFLICT"
  | "IDEMPOTENCY_IN_PROGRESS"
  | "IDEMPOTENCY_RECORD_INCOMPLETE";

/** Errores del protocolo de claves idempotentes por ambito y operacion. */
export class IdempotencyError extends DomainError {
  readonly code: IdempotencyErrorCode;

  private constructor(code: IdempotencyErrorCode, name: string, message: string) {
    super(message, name);
    this.code = code;
  }

  static invalidKey(message = "an idempotency key must be a non-empty string"): IdempotencyError {
    return new IdempotencyError("INVALID_IDEMPOTENCY_KEY", "InvalidIdempotencyKeyError", message);
  }

  static invalidFingerprint(
    message = "an idempotency fingerprint must be a non-empty string",
  ): IdempotencyError {
    return new IdempotencyError(
      "INVALID_IDEMPOTENCY_FINGERPRINT",
      "InvalidIdempotencyFingerprintError",
      message,
    );
  }

  static keyConflict(operation: string, key?: string): IdempotencyError {
    const named = key === undefined ? "" : ` ${key}`;
    return new IdempotencyError(
      "IDEMPOTENCY_KEY_CONFLICT",
      "IdempotencyKeyConflictError",
      `the idempotency key${named} was already used with a different fingerprint for operation ${operation}`,
    );
  }

  static inProgress(operation: string): IdempotencyError {
    return new IdempotencyError(
      "IDEMPOTENCY_IN_PROGRESS",
      "IdempotencyInProgressError",
      `the idempotency key for operation ${operation} is still in progress`,
    );
  }

  static recordIncomplete(operation: string): IdempotencyError {
    return new IdempotencyError(
      "IDEMPOTENCY_RECORD_INCOMPLETE",
      "IdempotencyRecordIncompleteError",
      `the idempotency record for operation ${operation} is completed without a stored result`,
    );
  }
}
