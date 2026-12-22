import { DomainError } from "../shared/index.js";

/** Errores de las notas de credito y debito emitidas sobre comprobantes. */
export class NoteError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(): NoteError {
    return new NoteError("note id must be a non-empty string", "InvalidNoteIdError");
  }

  static invalidKind(value: unknown): NoteError {
    return new NoteError(
      `note kind must be credit or debit, received ${String(value)}`,
      "InvalidNoteKindError",
    );
  }

  static invalidDirection(): NoteError {
    return new NoteError("note direction must be sale or purchase", "InvalidNoteDirectionError");
  }

  static invalidReason(): NoteError {
    return new NoteError("note reason must be a non-empty string", "InvalidNoteReasonError");
  }

  static invalidActor(): NoteError {
    return new NoteError("note actorId must be a non-empty string", "InvalidNoteActorError");
  }

  static invalidStatus(): NoteError {
    return new NoteError("note status must be issued", "InvalidNoteStatusError");
  }

  static invalidDate(field: string): NoteError {
    return new NoteError(
      `invalid note ${field}`,
      `InvalidNote${field[0]?.toUpperCase() ?? ""}${field.slice(1)}Error`,
    );
  }

  static invalidSeriesId(): NoteError {
    return new NoteError(
      "note seriesId must be a non-empty string when present",
      "InvalidNoteSeriesIdError",
    );
  }

  static invalidNumber(detail: string): NoteError {
    return new NoteError(`invalid note number: ${detail}`, "InvalidNoteNumberError");
  }

  static invalidSourceInvoiceId(): NoteError {
    return new NoteError(
      "note sourceInvoiceId must be a non-empty string",
      "InvalidNoteSourceInvoiceIdError",
    );
  }

  static invalidReturnId(): NoteError {
    return new NoteError(
      "note returnId must be a non-empty string when present",
      "InvalidNoteReturnIdError",
    );
  }

  static invalidCounterparty(): NoteError {
    return new NoteError(
      "note counterparty must be a PartySnapshot",
      "InvalidNoteCounterpartyError",
    );
  }

  static invalidCurrency(detail = "note currency must be a Currency"): NoteError {
    return new NoteError(detail, "InvalidNoteCurrencyError");
  }

  static invalidPricesIncludeTaxes(): NoteError {
    return new NoteError(
      "note pricesIncludeTaxes must be a boolean",
      "InvalidNotePricesIncludeTaxesError",
    );
  }

  static invalidIssuerSnapshot(): NoteError {
    return new NoteError(
      "note issuerSnapshot must be an opaque JSON object",
      "InvalidNoteIssuerSnapshotError",
    );
  }

  static invalidSupplierVoucher(detail: string): NoteError {
    return new NoteError(
      `invalid note supplier voucher: ${detail}`,
      "InvalidNoteSupplierVoucherError",
    );
  }

  static supplierVoucherRequired(): NoteError {
    return new NoteError(
      "purchase notes require a supplier voucher",
      "NoteSupplierVoucherRequiredError",
    );
  }

  static unexpectedSupplierVoucher(): NoteError {
    return new NoteError(
      "sale notes must not carry a supplier voucher",
      "UnexpectedNoteSupplierVoucherError",
    );
  }

  static invalidLines(detail = "note needs at least one valid line"): NoteError {
    return new NoteError(`invalid note lines: ${detail}`, "InvalidNoteLineError");
  }

  static duplicateLine(invoiceLineId: string): NoteError {
    return new NoteError(`note line ${invoiceLineId} is duplicated`, "DuplicateNoteLineError");
  }

  static sourceLineNotFound(invoiceId: string, invoiceLineId: string): NoteError {
    return new NoteError(
      `invoice ${invoiceId} has no line ${invoiceLineId}`,
      "NoteSourceLineNotFoundError",
    );
  }

  static sourceInvoiceNotFound(invoiceId: string): NoteError {
    return new NoteError(
      `source invoice ${invoiceId} was not found in this company`,
      "NoteSourceInvoiceNotFoundError",
    );
  }

  static sourceInvoiceNotIssued(invoiceId: string, status: string): NoteError {
    return new NoteError(
      `source invoice ${invoiceId} is ${status}; notes require an issued invoice`,
      "NoteSourceInvoiceNotIssuedError",
    );
  }

  static returnNotFound(returnId: string): NoteError {
    return new NoteError(`return ${returnId} was not found`, "NoteReturnNotFoundError");
  }

  static returnDirectionMismatch(returnId: string, direction: string): NoteError {
    return new NoteError(
      `return ${returnId} is ${direction} and cannot link this note`,
      "NoteReturnDirectionMismatchError",
    );
  }

  static invalidLine(detail: string): NoteError {
    return new NoteError(`invalid note line: ${detail}`, "InvalidNoteLineError");
  }

  static invalidAmount(detail: string): NoteError {
    return new NoteError(`invalid note amount: ${detail}`, "InvalidNoteAmountError");
  }

  static amountOverflow(detail: string): NoteError {
    return new NoteError(
      `note amount ${detail} exceeds the signed BIGINT range`,
      "NoteAmountOverflowError",
    );
  }

  static overCredit(invoiceLineId: string, remaining: string, requested: string): NoteError {
    return new NoteError(
      `invoice line ${invoiceLineId} has ${remaining} creditable, cannot credit ${requested}`,
      "NoteOverCreditError",
    );
  }

  static alreadyExists(id: string): NoteError {
    return new NoteError(`note ${id} already exists`, "NoteAlreadyExistsError");
  }

  static duplicateNumber(detail: string): NoteError {
    return new NoteError(
      `note number conflicts with an existing note: ${detail}`,
      "DuplicateNoteNumberError",
    );
  }

  static invalidIdempotencyKey(): NoteError {
    return new NoteError(
      "note issuance requires a non-empty idempotency key",
      "InvalidNoteIdempotencyKeyError",
    );
  }

  static invalidFilter(detail: string): NoteError {
    return new NoteError(`invalid note filter: ${detail}`, "InvalidNoteFilterError");
  }

  static notFound(id: string): NoteError {
    return new NoteError(`note ${id} was not found`, "NoteNotFoundError");
  }
}
