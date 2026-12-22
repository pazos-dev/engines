import { DomainError } from "../shared/index.js";

/** Errores de las obligaciones de pago y del plan de cuotas. */
export class ObligationError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(detail: string): ObligationError {
    return new ObligationError(`invalid obligation id: ${detail}`, "InvalidObligationIdError");
  }

  static invalidInvoiceId(): ObligationError {
    return new ObligationError(
      "obligation invoiceId must be a non-empty string",
      "InvalidObligationInvoiceIdError",
    );
  }

  static invalidNoteId(): ObligationError {
    return new ObligationError(
      "obligation noteId must be a non-empty string",
      "InvalidObligationNoteIdError",
    );
  }

  static invalidDocumentReference(detail: string): ObligationError {
    return new ObligationError(
      `invalid obligation document reference: ${detail}`,
      "InvalidObligationDocumentReferenceError",
    );
  }

  static invalidPartyId(): ObligationError {
    return new ObligationError(
      "obligation partyId must be a non-empty string",
      "InvalidObligationPartyIdError",
    );
  }

  static invalidDirection(value: unknown): ObligationError {
    return new ObligationError(
      `unsupported obligation direction ${String(value)}`,
      "InvalidObligationDirectionError",
    );
  }

  static invalidAmount(detail: string): ObligationError {
    return new ObligationError(
      `invalid obligation amount: ${detail}`,
      "InvalidObligationAmountError",
    );
  }

  static invalidDueDate(detail: string): ObligationError {
    return new ObligationError(
      `invalid obligation dueDate: ${detail}`,
      "InvalidObligationDueDateError",
    );
  }

  static invalidKind(value: unknown): ObligationError {
    return new ObligationError(
      `unsupported obligation kind ${String(value)}`,
      "InvalidObligationKindError",
    );
  }

  static invalidSequence(): ObligationError {
    return new ObligationError(
      "obligation sequence must be a positive integer",
      "InvalidObligationSequenceError",
    );
  }

  static invalidPaymentPlan(detail: string): ObligationError {
    return new ObligationError(`invalid payment plan: ${detail}`, "InvalidPaymentPlanError");
  }
}
