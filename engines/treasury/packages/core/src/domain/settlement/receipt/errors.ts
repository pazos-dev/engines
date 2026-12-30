import { DomainError } from "../../shared/index.js";

/** Errores del movimiento de cobro registrado con clave idempotente. */
export class ReceiptError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "receipt id must be a non-empty string"): ReceiptError {
    return new ReceiptError(message, "InvalidReceiptIdError");
  }

  static invalidPartyId(message = "receipt partyId must be a non-empty string"): ReceiptError {
    return new ReceiptError(message, "InvalidReceiptPartyIdError");
  }

  static invalidAccountId(
    message = "receipt accountId must be a non-empty string or null",
  ): ReceiptError {
    return new ReceiptError(message, "InvalidReceiptAccountIdError");
  }

  static invalidMethod(message = "receipt method is not in the closed catalogue"): ReceiptError {
    return new ReceiptError(message, "InvalidReceiptMethodError");
  }

  static invalidDate(message = "receipt date must be a valid YYYY-MM-DD date"): ReceiptError {
    return new ReceiptError(message, "InvalidReceiptDateError");
  }

  static invalidAmount(message = "receipt amount must be a positive Money"): ReceiptError {
    return new ReceiptError(message, "InvalidReceiptAmountError");
  }

  static invalidCurrency(message = "receipt currency must be a Currency"): ReceiptError {
    return new ReceiptError(message, "InvalidReceiptCurrencyError");
  }

  static currencyMismatch(
    message = "receipt currency must match its amount currency",
  ): ReceiptError {
    return new ReceiptError(message, "ReceiptCurrencyMismatchError");
  }

  static invalidReference(
    message = "receipt externalReference must be a non-empty string or null",
  ): ReceiptError {
    return new ReceiptError(message, "InvalidReceiptReferenceError");
  }

  static invalidState(message = "receipt state must be active or cancelled"): ReceiptError {
    return new ReceiptError(message, "InvalidReceiptStateError");
  }

  static invalidIdempotencyKey(
    message = "receipt idempotencyKey must be a non-empty string",
  ): ReceiptError {
    return new ReceiptError(message, "InvalidReceiptIdempotencyKeyError");
  }

  static overAllocated(receiptId: string): ReceiptError {
    return new ReceiptError(
      `receipt ${receiptId} has allocations greater than its amount`,
      "ReceiptOverAllocatedError",
    );
  }
}
