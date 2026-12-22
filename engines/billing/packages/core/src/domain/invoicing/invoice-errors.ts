import { DomainError } from "../shared/index.js";
import type { SupplierVoucherIdentity } from "./value-objects/supplier-voucher.js";

/** Errores del agregado Invoice, sus fuentes imputadas y el comprobante del proveedor. */
export class InvoiceError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "invoice id must be a non-empty string"): InvoiceError {
    return new InvoiceError(message, "InvalidInvoiceIdError");
  }

  static invalidDirection(): InvoiceError {
    return new InvoiceError(
      "invoice direction must be sale or purchase",
      "InvalidInvoiceDirectionError",
    );
  }

  static invalidStatus(): InvoiceError {
    return new InvoiceError("invoice status must be draft or issued", "InvalidInvoiceStatusError");
  }

  static alreadyIssued(id: string): InvoiceError {
    return new InvoiceError(
      `invoice ${id} is already issued and immutable`,
      "InvoiceAlreadyIssuedError",
    );
  }

  static invalidIssuedAt(): InvoiceError {
    return new InvoiceError(
      "invoice issuedAt must be a valid Date when issued",
      "InvalidInvoiceIssuedAtError",
    );
  }

  static invalidAccountingDate(detail: string): InvoiceError {
    return new InvoiceError(
      `invalid invoice accountingDate: ${detail}`,
      "InvalidInvoiceAccountingDateError",
    );
  }

  static invalidNumber(detail: string): InvoiceError {
    return new InvoiceError(`invalid invoice number: ${detail}`, "InvalidInvoiceNumberError");
  }

  static invalidIdempotencyKey(): InvoiceError {
    return new InvoiceError(
      "invoice issuance requires a non-empty idempotency key",
      "InvalidInvoiceIdempotencyKeyError",
    );
  }

  static invalidRevision(): InvoiceError {
    return new InvoiceError(
      "invoice revision must be a positive integer",
      "InvalidInvoiceRevisionError",
    );
  }

  static revisionConflict(id: string, expectedRevision: number): InvoiceError {
    return new InvoiceError(
      `invoice ${id} revision does not match expected revision ${String(expectedRevision)}`,
      "InvoiceRevisionConflictError",
    );
  }

  static invalidCounterparty(): InvoiceError {
    return new InvoiceError(
      "invoice counterparty must be a PartySnapshot",
      "InvalidInvoiceCounterpartyError",
    );
  }

  static invalidCurrency(detail = "invoice currency must be a Currency"): InvoiceError {
    return new InvoiceError(detail, "InvalidInvoiceCurrencyError");
  }

  static invalidPricesIncludeTaxes(): InvoiceError {
    return new InvoiceError(
      "invoice pricesIncludeTaxes must be a boolean",
      "InvalidInvoicePricesIncludeTaxesError",
    );
  }

  static invalidIssuerSnapshot(): InvoiceError {
    return new InvoiceError(
      "invoice issuerSnapshot must be an opaque JSON object",
      "InvalidInvoiceIssuerSnapshotError",
    );
  }

  static invalidSeriesId(): InvoiceError {
    return new InvoiceError(
      "invoice seriesId must be a non-empty string when present",
      "InvalidInvoiceSeriesIdError",
    );
  }

  static invalidSupplierVoucher(detail: string): InvoiceError {
    return new InvoiceError(`invalid supplier voucher: ${detail}`, "InvalidSupplierVoucherError");
  }

  static supplierVoucherRequired(): InvoiceError {
    return new InvoiceError(
      "purchase invoices require a supplier voucher",
      "SupplierVoucherRequiredError",
    );
  }

  static unexpectedSupplierVoucher(): InvoiceError {
    return new InvoiceError(
      "sale invoices must not carry a supplier voucher",
      "UnexpectedSupplierVoucherError",
    );
  }

  static duplicateSupplierVoucher(identity: SupplierVoucherIdentity): InvoiceError {
    return new InvoiceError(
      `supplier voucher ${identity.typeCode} ${identity.series} ${identity.number} ` +
        `for party ${identity.partyId} already exists in this company`,
      "DuplicateSupplierVoucherError",
    );
  }

  static invalidLines(detail = "invoice needs at least one valid line"): InvoiceError {
    return new InvoiceError(`invalid invoice lines: ${detail}`, "InvalidInvoiceLineError");
  }

  static invalidLine(detail: string): InvoiceError {
    return new InvoiceError(`invalid invoice line: ${detail}`, "InvalidInvoiceLineError");
  }

  static invalidLineId(detail: string): InvoiceError {
    return new InvoiceError(`invalid invoice line id: ${detail}`, "InvalidInvoiceLineIdError");
  }

  static duplicateLineId(lineId: string): InvoiceError {
    return new InvoiceError(
      `invoice line id ${lineId} is duplicated`,
      "DuplicateInvoiceLineIdError",
    );
  }

  static invalidSourceType(value: unknown): InvoiceError {
    return new InvoiceError(
      `unsupported invoice source type ${String(value)}`,
      "InvalidInvoiceSourceTypeError",
    );
  }

  static sourceNotFound(sourceType: string, sourceId: string): InvoiceError {
    return new InvoiceError(
      `${sourceType} ${sourceId} was not found in this company`,
      "InvoiceSourceNotFoundError",
    );
  }

  static sourceLineNotFound(
    sourceType: string,
    sourceId: string,
    sourceLineId: string,
  ): InvoiceError {
    return new InvoiceError(
      `${sourceType} ${sourceId} has no line ${sourceLineId}`,
      "InvoiceSourceLineNotFoundError",
    );
  }

  static sourceNotConfirmed(sourceType: string, sourceId: string, status: string): InvoiceError {
    return new InvoiceError(
      `${sourceType} ${sourceId} is ${status} and only confirmed sources can be invoiced`,
      "InvoiceSourceNotConfirmedError",
    );
  }

  static sourceDirectionMismatch(detail: string): InvoiceError {
    return new InvoiceError(detail, "InvoiceSourceDirectionMismatchError");
  }

  static consolidationPartyMismatch(detail: string): InvoiceError {
    return new InvoiceError(detail, "InvoiceConsolidationPartyMismatchError");
  }

  static consolidationCurrencyMismatch(detail: string): InvoiceError {
    return new InvoiceError(detail, "InvoiceConsolidationCurrencyMismatchError");
  }

  static consolidationPricesIncludeTaxesMismatch(detail: string): InvoiceError {
    return new InvoiceError(detail, "InvoiceConsolidationPricesIncludeTaxesMismatchError");
  }

  static sourceSnapshotMismatch(lineId: string): InvoiceError {
    return new InvoiceError(
      `invoice line ${lineId} groups source lines with different fiscal or price snapshots`,
      "InvoiceLineSourceSnapshotMismatchError",
    );
  }

  static duplicateLineSource(lineId: string, sourceKey: string): InvoiceError {
    return new InvoiceError(
      `invoice line ${lineId} references source ${sourceKey} more than once`,
      "DuplicateInvoiceLineSourceError",
    );
  }

  static inconsistentSourceTax(lineId: string, taxDefinitionId: string): InvoiceError {
    return new InvoiceError(
      `invoice line ${lineId} source tax ${taxDefinitionId} does not match the line snapshot`,
      "InvoiceSourceTaxMismatchError",
    );
  }

  static invalidQuantity(detail: string): InvoiceError {
    return new InvoiceError(`invalid invoice quantity: ${detail}`, "InvalidInvoiceQuantityError");
  }

  static sourceQuantityExceeded(
    sourceKey: string,
    requested: string,
    remaining: string,
  ): InvoiceError {
    return new InvoiceError(
      `source ${sourceKey} cannot impute quantity ${requested}; only ${remaining} remains`,
      "InvoiceSourceQuantityExceededError",
    );
  }

  static sourceAmountExceeded(sourceKey: string, component: string): InvoiceError {
    return new InvoiceError(
      `stored consumption for ${sourceKey} exceeds the frozen source ${component}`,
      "InvoiceSourceAmountExceededError",
    );
  }

  static invalidUsage(detail: string): InvoiceError {
    return new InvoiceError(`invalid source usage: ${detail}`, "InvalidInvoiceSourceUsageError");
  }

  static invalidAllocation(detail: string): InvoiceError {
    return new InvoiceError(
      `invalid invoice allocation: ${detail}`,
      "InvalidInvoiceSourceAllocationError",
    );
  }

  static validAmountOverflow(detail: string): InvoiceError {
    return new InvoiceError(
      `invoice amount ${detail} exceeds the signed BIGINT range`,
      "InvoiceAmountOverflowError",
    );
  }

  static notFound(id: string): InvoiceError {
    return new InvoiceError(`invoice ${id} was not found`, "InvoiceNotFoundError");
  }

  static alreadyExists(id: string): InvoiceError {
    return new InvoiceError(`invoice ${id} already exists`, "InvoiceAlreadyExistsError");
  }

  static invalidFilter(detail: string): InvoiceError {
    return new InvoiceError(`invalid invoice filter: ${detail}`, "InvalidInvoiceFilterError");
  }
}
