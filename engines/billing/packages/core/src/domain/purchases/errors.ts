import { DomainError } from "../shared/index.js";

/** Errores del agregado Purchase, sus lineas, componentes de costo y ciclo de vida. */
export class PurchaseError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "purchase id must be a non-empty string"): PurchaseError {
    return new PurchaseError(message, "InvalidPurchaseIdError");
  }

  static invalidQuoteId(): PurchaseError {
    return new PurchaseError(
      "purchase quoteId must be a non-empty string when present",
      "InvalidPurchaseQuoteIdError",
    );
  }

  static invalidCounterparty(): PurchaseError {
    return new PurchaseError(
      "purchase counterparty must be a PartySnapshot",
      "InvalidPurchaseCounterpartyError",
    );
  }

  static invalidCurrency(): PurchaseError {
    return new PurchaseError(
      "purchase currency must be a Currency",
      "InvalidPurchaseCurrencyError",
    );
  }

  static invalidPricesIncludeTaxes(): PurchaseError {
    return new PurchaseError(
      "purchase pricesIncludeTaxes must be a boolean",
      "InvalidPurchasePricesIncludeTaxesError",
    );
  }

  static invalidRoundingPolicy(): PurchaseError {
    return new PurchaseError(
      "purchase roundingPolicy must be a RoundingPolicy",
      "InvalidPurchaseRoundingPolicyError",
    );
  }

  static invalidGlobalDiscount(detail: string): PurchaseError {
    return new PurchaseError(
      `invalid purchase global discount: ${detail}`,
      "InvalidPurchaseDiscountError",
    );
  }

  static invalidLines(detail = "purchase needs at least one valid line"): PurchaseError {
    return new PurchaseError(`invalid purchase lines: ${detail}`, "InvalidPurchaseLineError");
  }

  static invalidLine(detail: string): PurchaseError {
    return new PurchaseError(`invalid purchase line: ${detail}`, "InvalidPurchaseLineError");
  }

  static invalidLineId(detail: string): PurchaseError {
    return new PurchaseError(`invalid purchase line id: ${detail}`, "InvalidPurchaseLineIdError");
  }

  static invalidPriceOverride(detail: string): PurchaseError {
    return new PurchaseError(
      `invalid purchase price override: ${detail}`,
      "InvalidPriceOverrideError",
    );
  }

  static priceOverrideRequired(lineId: string): PurchaseError {
    return new PurchaseError(
      `purchase line ${lineId} changes the reference price or has no reference and needs a priceOverride`,
      "PriceOverrideRequiredError",
    );
  }

  static invalidWarrantyPolicy(detail: string): PurchaseError {
    return new PurchaseError(
      `invalid purchase warranty policy: ${detail}`,
      "InvalidWarrantyPolicyError",
    );
  }

  static invalidCostComponent(detail: string): PurchaseError {
    return new PurchaseError(
      `invalid purchase cost component: ${detail}`,
      "InvalidPurchaseCostComponentError",
    );
  }

  static duplicateCostCharge(lineId: string): PurchaseError {
    return new PurchaseError(
      `purchase cost component duplicates a charge already included in line ${lineId}`,
      "DuplicateCostChargeError",
    );
  }

  static invalidRevision(): PurchaseError {
    return new PurchaseError(
      "purchase revision must be a positive integer",
      "InvalidPurchaseRevisionError",
    );
  }

  static revisionConflict(id: string, expectedRevision: number): PurchaseError {
    return new PurchaseError(
      `purchase ${id} revision does not match expected revision ${String(expectedRevision)}`,
      "PurchaseRevisionConflictError",
    );
  }

  static invalidStatus(): PurchaseError {
    return new PurchaseError("purchase status is not supported", "InvalidPurchaseStatusError");
  }

  static invalidFilter(detail: string): PurchaseError {
    return new PurchaseError(`invalid purchase filter: ${detail}`, "InvalidPurchaseFilterError");
  }

  static invalidState(id: string, expected: string, actual: string): PurchaseError {
    return new PurchaseError(
      `purchase ${id} cannot perform an action for ${expected} while it is ${actual}`,
      "InvalidPurchaseStateError",
    );
  }

  static invalidEffects(): PurchaseError {
    return new PurchaseError(
      "purchase downstream effects counts must be non-negative integers",
      "InvalidPurchaseEffectsError",
    );
  }

  static downstreamEffects(id: string): PurchaseError {
    return new PurchaseError(
      `purchase ${id} has downstream receipt or invoice effects and cannot be cancelled`,
      "PurchaseHasDownstreamEffectsError",
    );
  }

  static notFound(id: string): PurchaseError {
    return new PurchaseError(`purchase ${id} was not found`, "PurchaseNotFoundError");
  }

  static alreadyExists(id: string): PurchaseError {
    return new PurchaseError(`purchase ${id} already exists`, "PurchaseAlreadyExistsError");
  }
}
