import { DomainError } from "../../shared/index.js";

/** Errores de la imputacion de un pago o cobro a una obligacion opaca de Billing. */
export class AllocationError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "allocation id must be a non-empty string"): AllocationError {
    return new AllocationError(message, "InvalidAllocationIdError");
  }

  static invalidIdempotencyKey(
    message = "allocation idempotencyKey must be a non-empty string",
  ): AllocationError {
    return new AllocationError(message, "InvalidAllocationIdempotencyKeyError");
  }

  static missingSource(
    message = "allocation requires either a paymentId or a receiptId",
  ): AllocationError {
    return new AllocationError(message, "AllocationMissingSourceError");
  }

  static ambiguousSource(
    message = "allocation cannot reference both a paymentId and a receiptId",
  ): AllocationError {
    return new AllocationError(message, "AllocationAmbiguousSourceError");
  }

  static sourceKindMismatch(expected: string, received: string): AllocationError {
    return new AllocationError(
      `allocation source ${received} does not match ${expected}`,
      "AllocationSourceKindMismatchError",
    );
  }

  static invalidPayment(message = "allocation requires a Payment instance"): AllocationError {
    return new AllocationError(message, "InvalidAllocationPaymentError");
  }

  static invalidReceipt(message = "allocation requires a Receipt instance"): AllocationError {
    return new AllocationError(message, "InvalidAllocationReceiptError");
  }

  static invalidPaymentId(
    message = "allocation paymentId must be a non-empty string",
  ): AllocationError {
    return new AllocationError(message, "InvalidAllocationPaymentIdError");
  }

  static invalidReceiptId(
    message = "allocation receiptId must be a non-empty string",
  ): AllocationError {
    return new AllocationError(message, "InvalidAllocationReceiptIdError");
  }

  static paymentIdMismatch(allocationPaymentId: string, paymentId: string): AllocationError {
    return new AllocationError(
      `allocation paymentId ${allocationPaymentId} does not match payment ${paymentId}`,
      "AllocationPaymentIdMismatchError",
    );
  }

  static receiptIdMismatch(allocationReceiptId: string, receiptId: string): AllocationError {
    return new AllocationError(
      `allocation receiptId ${allocationReceiptId} does not match receipt ${receiptId}`,
      "AllocationReceiptIdMismatchError",
    );
  }

  static paymentCancelled(paymentId: string): AllocationError {
    return new AllocationError(
      `payment ${paymentId} is cancelled and cannot receive allocations`,
      "AllocationPaymentCancelledError",
    );
  }

  static receiptCancelled(receiptId: string): AllocationError {
    return new AllocationError(
      `receipt ${receiptId} is cancelled and cannot receive allocations`,
      "AllocationReceiptCancelledError",
    );
  }

  static invalidDate(message = "allocation date must be a valid YYYY-MM-DD date"): AllocationError {
    return new AllocationError(message, "InvalidAllocationDateError");
  }

  static invalidAmount(message = "allocation amount must be a positive Money"): AllocationError {
    return new AllocationError(message, "InvalidAllocationAmountError");
  }

  static paymentCurrencyMismatch(
    message = "allocation amount must use the payment currency",
  ): AllocationError {
    return new AllocationError(message, "AllocationPaymentCurrencyMismatchError");
  }

  static receiptCurrencyMismatch(
    message = "allocation amount must use the receipt currency",
  ): AllocationError {
    return new AllocationError(message, "AllocationReceiptCurrencyMismatchError");
  }

  static partyMismatch(sourcePartyId: string, obligationPartyId: string): AllocationError {
    return new AllocationError(
      `source party ${sourcePartyId} does not match obligation party ${obligationPartyId}`,
      "AllocationPartyMismatchError",
    );
  }

  static directionMismatch(sourceKind: string, direction: string): AllocationError {
    const expected = sourceKind === "payment" ? "payable" : "receivable";
    return new AllocationError(
      `allocation source ${sourceKind} requires a ${expected} obligation but got ${direction}`,
      "AllocationDirectionMismatchError",
    );
  }

  static invalidExchangeRate(
    message = "allocation exchangeRate must be an ExchangeRate or null",
  ): AllocationError {
    return new AllocationError(message, "InvalidAllocationExchangeRateError");
  }

  static missingExchangeRate(paymentCurrency: string, obligationCurrency: string): AllocationError {
    return new AllocationError(
      `allocating ${paymentCurrency} to ${obligationCurrency} requires an ExchangeRate`,
      "AllocationMissingExchangeRateError",
    );
  }

  static exchangeRateMismatch(
    message = "exchangeRate must convert the payment currency to the obligation currency",
  ): AllocationError {
    return new AllocationError(message, "AllocationExchangeRateMismatchError");
  }

  static unexpectedExchangeRate(
    message = "same-currency allocation must not carry an ExchangeRate",
  ): AllocationError {
    return new AllocationError(message, "AllocationUnexpectedExchangeRateError");
  }

  static invalidConvertedAmount(
    message = "converted obligation amount must be a positive Money",
  ): AllocationError {
    return new AllocationError(message, "AllocationInvalidConvertedAmountError");
  }

  static exceedsPaymentAvailability(
    paymentId: string,
    available: string,
    requested: string,
  ): AllocationError {
    return new AllocationError(
      `allocation of ${requested} exceeds available ${available} on payment ${paymentId}`,
      "AllocationExceedsPaymentAvailabilityError",
    );
  }

  static exceedsReceiptAvailability(
    receiptId: string,
    available: string,
    requested: string,
  ): AllocationError {
    return new AllocationError(
      `allocation of ${requested} exceeds available ${available} on receipt ${receiptId}`,
      "AllocationExceedsReceiptAvailabilityError",
    );
  }

  static exceedsObligationBalance(
    obligationId: string,
    available: string,
    requested: string,
  ): AllocationError {
    return new AllocationError(
      `allocation of ${requested} exceeds available ${available} on obligation ${obligationId}`,
      "AllocationExceedsObligationBalanceError",
    );
  }

  static invalidObligation(message = "obligation snapshot must be an object"): AllocationError {
    return new AllocationError(message, "InvalidAllocationObligationError");
  }

  static invalidObligationId(
    message = "obligation id must be a non-empty string",
  ): AllocationError {
    return new AllocationError(message, "InvalidObligationIdError");
  }

  static invalidObligationPartyId(
    message = "obligation partyId must be a non-empty string",
  ): AllocationError {
    return new AllocationError(message, "InvalidObligationPartyIdError");
  }

  static invalidObligationDocumentId(
    message = "obligation documentId must be a non-empty string or null",
  ): AllocationError {
    return new AllocationError(message, "InvalidObligationDocumentIdError");
  }

  static invalidObligationInstallmentId(
    message = "obligation installmentId must be a non-empty string or null",
  ): AllocationError {
    return new AllocationError(message, "InvalidObligationInstallmentIdError");
  }

  static invalidObligationDueDate(
    message = "obligation dueDate must be a valid YYYY-MM-DD date or null",
  ): AllocationError {
    return new AllocationError(message, "InvalidObligationDueDateError");
  }

  static invalidObligationNoteId(
    message = "obligation noteId must be a non-empty string or null",
  ): AllocationError {
    return new AllocationError(message, "InvalidObligationNoteIdError");
  }

  static invalidObligationAmount(
    message = "obligation obligationAmount must be a non-negative Money",
  ): AllocationError {
    return new AllocationError(message, "InvalidObligationAmountError");
  }

  static invalidObligationDirection(
    message = "obligation direction must be receivable or payable",
  ): AllocationError {
    return new AllocationError(message, "InvalidObligationDirectionError");
  }

  static invalidObligationCurrency(
    message = "obligation currency must match its obligationAmount currency",
  ): AllocationError {
    return new AllocationError(message, "InvalidObligationCurrencyError");
  }
}
