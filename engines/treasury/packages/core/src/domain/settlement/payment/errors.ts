import { DomainError } from "../../shared/index.js";

/** Errores del movimiento de pago registrado con clave idempotente. */
export class PaymentError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "payment id must be a non-empty string"): PaymentError {
    return new PaymentError(message, "InvalidPaymentIdError");
  }

  static invalidPartyId(message = "payment partyId must be a non-empty string"): PaymentError {
    return new PaymentError(message, "InvalidPaymentPartyIdError");
  }

  static invalidAccountId(
    message = "payment accountId must be a non-empty string or null",
  ): PaymentError {
    return new PaymentError(message, "InvalidPaymentAccountIdError");
  }

  static invalidMethod(message = "payment method is not in the closed catalogue"): PaymentError {
    return new PaymentError(message, "InvalidPaymentMethodError");
  }

  static invalidDate(message = "payment date must be a valid YYYY-MM-DD date"): PaymentError {
    return new PaymentError(message, "InvalidPaymentDateError");
  }

  static invalidAmount(message = "payment amount must be a positive Money"): PaymentError {
    return new PaymentError(message, "InvalidPaymentAmountError");
  }

  static invalidCurrency(message = "payment currency must be a Currency"): PaymentError {
    return new PaymentError(message, "InvalidPaymentCurrencyError");
  }

  static currencyMismatch(
    message = "payment currency must match its amount currency",
  ): PaymentError {
    return new PaymentError(message, "PaymentCurrencyMismatchError");
  }

  static invalidReference(
    message = "payment externalReference must be a non-empty string or null",
  ): PaymentError {
    return new PaymentError(message, "InvalidPaymentReferenceError");
  }

  static invalidState(message = "payment state must be active or cancelled"): PaymentError {
    return new PaymentError(message, "InvalidPaymentStateError");
  }

  static invalidIdempotencyKey(
    message = "payment idempotencyKey must be a non-empty string",
  ): PaymentError {
    return new PaymentError(message, "InvalidPaymentIdempotencyKeyError");
  }

  static overAllocated(paymentId: string): PaymentError {
    return new PaymentError(
      `payment ${paymentId} has allocations greater than its amount`,
      "PaymentOverAllocatedError",
    );
  }
}
