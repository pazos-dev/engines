import { ApplicationError } from "./application-error.js";

export type IdempotencyErrorCode =
  | "INVALID_IDEMPOTENCY_KEY"
  | "IDEMPOTENCY_KEY_CONFLICT"
  | "IDEMPOTENCY_IN_PROGRESS"
  | "IDEMPOTENCY_RECORD_INCOMPLETE";

/** Errores del protocolo de claves idempotentes por operacion. */
export class IdempotencyError extends ApplicationError {
  readonly code: IdempotencyErrorCode;

  private constructor(code: IdempotencyErrorCode, name: string, message: string) {
    super(message, name);
    this.code = code;
  }

  static invalidKey(): IdempotencyError {
    return new IdempotencyError(
      "INVALID_IDEMPOTENCY_KEY",
      "InvalidIdempotencyKeyError",
      "an idempotency key must be a non-empty string",
    );
  }

  static keyConflict(operation: string): IdempotencyError {
    return new IdempotencyError(
      "IDEMPOTENCY_KEY_CONFLICT",
      "IdempotencyKeyConflictError",
      `the idempotency key was already used with a different fingerprint for operation ${operation}`,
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
      `the idempotency record for operation ${operation} could not be completed or read`,
    );
  }
}
