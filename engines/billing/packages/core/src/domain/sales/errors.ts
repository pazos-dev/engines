import { DomainError } from "../shared/index.js";

/** Errores del snapshot de contraparte comercial que viaja en presupuestos y ventas. */
export class PartySnapshotError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidPartyId(): PartySnapshotError {
    return new PartySnapshotError(
      "counterparty partyId must be a non-empty string",
      "InvalidPartyIdError",
    );
  }

  static invalidName(): PartySnapshotError {
    return new PartySnapshotError(
      "counterparty name must be a non-empty string",
      "InvalidPartyNameError",
    );
  }

  static invalidField(field: string): PartySnapshotError {
    return new PartySnapshotError(
      `counterparty ${field} must be a non-empty string when present`,
      "InvalidPartyFieldError",
    );
  }
}

/** Errores del presupuesto comercial y de su conversion. */
export class QuoteError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "quote id must be a non-empty string"): QuoteError {
    return new QuoteError(message, "InvalidQuoteIdError");
  }

  static invalidDirection(): QuoteError {
    return new QuoteError("quote direction must be sale or purchase", "InvalidQuoteDirectionError");
  }

  static invalidCounterparty(): QuoteError {
    return new QuoteError(
      "quote counterparty must be a PartySnapshot",
      "InvalidQuoteCounterpartyError",
    );
  }

  static invalidCurrency(): QuoteError {
    return new QuoteError("quote currency must be a Currency", "InvalidQuoteCurrencyError");
  }

  static invalidPricesIncludeTaxes(): QuoteError {
    return new QuoteError(
      "quote pricesIncludeTaxes must be a boolean",
      "InvalidQuotePricesIncludeTaxesError",
    );
  }

  static invalidRoundingPolicy(): QuoteError {
    return new QuoteError(
      "quote roundingPolicy must be a RoundingPolicy",
      "InvalidQuoteRoundingPolicyError",
    );
  }

  static invalidValidity(): QuoteError {
    return new QuoteError(
      "quote validUntil must be a valid Date when present",
      "InvalidQuoteValidityError",
    );
  }

  static invalidTime(): QuoteError {
    return new QuoteError("quote command now must be a valid Date", "InvalidQuoteTimeError");
  }

  static invalidGlobalDiscount(detail: string): QuoteError {
    return new QuoteError(`invalid quote global discount: ${detail}`, "InvalidQuoteDiscountError");
  }

  static invalidLines(detail = "quote needs at least one valid line"): QuoteError {
    return new QuoteError(`invalid quote lines: ${detail}`, "InvalidQuoteLineError");
  }

  static invalidLine(detail: string): QuoteError {
    return new QuoteError(`invalid quote line: ${detail}`, "InvalidQuoteLineError");
  }

  static invalidLineId(detail: string): QuoteError {
    return new QuoteError(`invalid quote line id: ${detail}`, "InvalidQuoteLineIdError");
  }

  static invalidPriceOverride(detail: string): QuoteError {
    return new QuoteError(`invalid quote price override: ${detail}`, "InvalidPriceOverrideError");
  }

  static priceOverrideRequired(lineId: string): QuoteError {
    return new QuoteError(
      `quote line ${lineId} changes the reference price or has no reference and needs a priceOverride`,
      "PriceOverrideRequiredError",
    );
  }

  static invalidWarrantyPolicy(detail: string): QuoteError {
    return new QuoteError(`invalid quote warranty policy: ${detail}`, "InvalidWarrantyPolicyError");
  }

  static invalidRevision(): QuoteError {
    return new QuoteError("quote revision must be a positive integer", "InvalidQuoteRevisionError");
  }

  static revisionConflict(id: string, expectedRevision: number): QuoteError {
    return new QuoteError(
      `quote ${id} revision does not match expected revision ${String(expectedRevision)}`,
      "QuoteRevisionConflictError",
    );
  }

  static invalidStatus(): QuoteError {
    return new QuoteError("quote status is not supported", "InvalidQuoteStatusError");
  }

  static invalidFilter(detail: string): QuoteError {
    return new QuoteError(`invalid quote filter: ${detail}`, "InvalidQuoteFilterError");
  }

  static invalidState(id: string, expected: string, actual: string): QuoteError {
    return new QuoteError(
      `quote ${id} cannot perform an action for ${expected} while it is ${actual}`,
      "InvalidQuoteStateError",
    );
  }

  static notFound(id: string): QuoteError {
    return new QuoteError(`quote ${id} was not found`, "QuoteNotFoundError");
  }

  static alreadyExists(id: string): QuoteError {
    return new QuoteError(`quote ${id} already exists`, "QuoteAlreadyExistsError");
  }

  static expired(id: string): QuoteError {
    return new QuoteError(`quote ${id} is expired and cannot be accepted`, "QuoteExpiredError");
  }

  static notExpired(id: string): QuoteError {
    return new QuoteError(
      `quote ${id} cannot be marked expired before its validUntil`,
      "QuoteNotExpiredError",
    );
  }

  static alreadyConverted(id: string, saleId: string): QuoteError {
    return new QuoteError(
      `quote ${id} was already converted into sale ${saleId}`,
      "QuoteAlreadyConvertedError",
    );
  }

  static directionNotConvertible(id: string, direction: string): QuoteError {
    return new QuoteError(
      `quote ${id} has direction ${direction} and cannot be converted into a Sale`,
      "QuoteDirectionNotConvertibleError",
    );
  }

  static directionNotConvertibleToPurchase(id: string, direction: string): QuoteError {
    return new QuoteError(
      `quote ${id} has direction ${direction} and cannot be converted into a Purchase`,
      "QuoteDirectionNotConvertibleError",
    );
  }

  static alreadyConvertedToPurchase(id: string, purchaseId: string): QuoteError {
    return new QuoteError(
      `quote ${id} was already converted into purchase ${purchaseId}`,
      "QuoteAlreadyConvertedError",
    );
  }
}

/** Errores de la venta comercial y de su ciclo de vida. */
export class SaleError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "sale id must be a non-empty string"): SaleError {
    return new SaleError(message, "InvalidSaleIdError");
  }

  static invalidQuoteId(): SaleError {
    return new SaleError(
      "sale quoteId must be a non-empty string when present",
      "InvalidSaleQuoteIdError",
    );
  }

  static invalidCounterparty(): SaleError {
    return new SaleError(
      "sale counterparty must be a PartySnapshot",
      "InvalidSaleCounterpartyError",
    );
  }

  static invalidCurrency(): SaleError {
    return new SaleError("sale currency must be a Currency", "InvalidSaleCurrencyError");
  }

  static invalidPricesIncludeTaxes(): SaleError {
    return new SaleError(
      "sale pricesIncludeTaxes must be a boolean",
      "InvalidSalePricesIncludeTaxesError",
    );
  }

  static invalidRoundingPolicy(): SaleError {
    return new SaleError(
      "sale roundingPolicy must be a RoundingPolicy",
      "InvalidSaleRoundingPolicyError",
    );
  }

  static invalidGlobalDiscount(detail: string): SaleError {
    return new SaleError(`invalid sale global discount: ${detail}`, "InvalidSaleDiscountError");
  }

  static invalidLines(detail = "sale needs at least one valid line"): SaleError {
    return new SaleError(`invalid sale lines: ${detail}`, "InvalidSaleLineError");
  }

  static invalidLine(detail: string): SaleError {
    return new SaleError(`invalid sale line: ${detail}`, "InvalidSaleLineError");
  }

  static invalidLineId(detail: string): SaleError {
    return new SaleError(`invalid sale line id: ${detail}`, "InvalidSaleLineIdError");
  }

  static invalidPriceOverride(detail: string): SaleError {
    return new SaleError(`invalid sale price override: ${detail}`, "InvalidPriceOverrideError");
  }

  static priceOverrideRequired(lineId: string): SaleError {
    return new SaleError(
      `sale line ${lineId} changes the reference price or has no reference and needs a priceOverride`,
      "PriceOverrideRequiredError",
    );
  }

  static invalidWarrantyPolicy(detail: string): SaleError {
    return new SaleError(`invalid sale warranty policy: ${detail}`, "InvalidWarrantyPolicyError");
  }

  static invalidRevision(): SaleError {
    return new SaleError("sale revision must be a positive integer", "InvalidSaleRevisionError");
  }

  static revisionConflict(id: string, expectedRevision: number): SaleError {
    return new SaleError(
      `sale ${id} revision does not match expected revision ${String(expectedRevision)}`,
      "SaleRevisionConflictError",
    );
  }

  static invalidStatus(): SaleError {
    return new SaleError("sale status is not supported", "InvalidSaleStatusError");
  }

  static invalidFilter(detail: string): SaleError {
    return new SaleError(`invalid sale filter: ${detail}`, "InvalidSaleFilterError");
  }

  static invalidState(id: string, expected: string, actual: string): SaleError {
    return new SaleError(
      `sale ${id} cannot perform an action for ${expected} while it is ${actual}`,
      "InvalidSaleStateError",
    );
  }

  static invalidEffects(): SaleError {
    return new SaleError(
      "sale downstream effects counts must be non-negative integers",
      "InvalidSaleEffectsError",
    );
  }

  static downstreamEffects(id: string): SaleError {
    return new SaleError(
      `sale ${id} has downstream invoice or delivery effects and cannot be cancelled`,
      "SaleHasDownstreamEffectsError",
    );
  }

  static notFound(id: string): SaleError {
    return new SaleError(`sale ${id} was not found`, "SaleNotFoundError");
  }

  static alreadyExists(id: string): SaleError {
    return new SaleError(`sale ${id} already exists`, "SaleAlreadyExistsError");
  }
}
