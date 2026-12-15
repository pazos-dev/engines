import { ApplicationError } from "../shared/index.js";

/**
 * Raiz de los errores de idempotencia (S7, D43, A7).
 *
 * Ningun mensaje lleva la clave ni su hash: son material del cliente y un log o una respuesta que
 * los repite es un secreto filtrado. El nombre de la operacion si aparece, porque es del motor.
 */
export class IdempotencyError extends ApplicationError {
  /** La misma clave ya se uso con otro payload en el mismo alcance. */
  static keyConflict(operation: string): IdempotencyError {
    return new IdempotencyError(
      `the idempotency key was already used with a different request for operation ${operation}`,
      "IdempotencyKeyConflictError",
    );
  }

  static invalidKey(): IdempotencyError {
    return new IdempotencyError(
      "an idempotency key must be a non-empty string of at most 200 characters",
      "InvalidIdempotencyKeyError",
    );
  }

  static storeNotConfigured(operation: string): IdempotencyError {
    return new IdempotencyError(
      `operation ${operation} received an idempotency key but no idempotency store is configured`,
      "IdempotencyStoreNotConfiguredError",
    );
  }

  static replayUnavailable(operation: string): IdempotencyError {
    return new IdempotencyError(
      `the stored idempotency result for operation ${operation} cannot be resolved anymore`,
      "IdempotencyReplayUnavailableError",
    );
  }

  static invalidResult(field: string): IdempotencyError {
    return new IdempotencyError(
      `the stored idempotency result has an invalid field: ${field}`,
      "InvalidIdempotencyResultError",
    );
  }
}
