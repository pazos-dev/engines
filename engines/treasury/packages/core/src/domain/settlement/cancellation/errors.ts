import { DomainError } from "../../shared/index.js";

/** Errores del movimiento inverso de anulacion con motivo. */
export class CancellationError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "cancellation id must be a non-empty string"): CancellationError {
    return new CancellationError(message, "InvalidCancellationIdError");
  }

  static invalidTargetKind(
    message = "cancellation targetKind must be payment, receipt or allocation",
  ): CancellationError {
    return new CancellationError(message, "InvalidCancellationTargetKindError");
  }

  static invalidTargetId(
    message = "cancellation targetId must be a non-empty string",
  ): CancellationError {
    return new CancellationError(message, "InvalidCancellationTargetIdError");
  }

  static invalidReason(
    message = "cancellation reason must be a non-empty string",
  ): CancellationError {
    return new CancellationError(message, "InvalidCancellationReasonError");
  }

  static invalidDate(
    message = "cancellation date must be a valid YYYY-MM-DD date",
  ): CancellationError {
    return new CancellationError(message, "InvalidCancellationDateError");
  }

  static invalidAmount(
    message = "cancellation amount must be a positive Money",
  ): CancellationError {
    return new CancellationError(message, "InvalidCancellationAmountError");
  }

  static alreadyCancelled(targetKind: string, targetId: string): CancellationError {
    return new CancellationError(
      `the ${targetKind} ${targetId} is already cancelled`,
      "CancellationAlreadyCancelledError",
    );
  }
}
