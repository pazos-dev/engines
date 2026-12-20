/** Raiz de todos los errores de dominio del motor de precios. */
export class DomainError extends Error {
  constructor(message: string, name: string = new.target.name) {
    super(message);
    this.name = name;
  }
}

export type PricingErrorCode =
  | "INVALID_SELLABLE_ID"
  | "INVALID_PRICE_LIST"
  | "INVALID_PRICE_ENTRY"
  | "INVALID_OFFER"
  | "NEGATIVE_PRICE"
  | "INVALID_VALIDITY_WINDOW"
  | "PRICE_LIST_INACTIVE"
  | "INVALID_SUPERSEDES"
  | "OVERLAPPING_VALIDITY"
  | "VALIDITY_ALREADY_CLOSED";

/** Raiz de los errores del dominio de precios; cada concepto tiene sus constructores nombrados. */
export class PricingError extends DomainError {
  readonly code: PricingErrorCode;

  protected constructor(code: PricingErrorCode, name: string, message: string) {
    super(message, name);
    this.code = code;
  }
}

/** Errores del identificador opaco de unidad vendible. */
export class SellableIdError extends PricingError {
  private constructor(code: PricingErrorCode, name: string, message: string) {
    super(code, name, message);
  }

  static invalid(
    message = "sellable id must be a non-empty string without surrounding space",
  ): SellableIdError {
    return new SellableIdError("INVALID_SELLABLE_ID", "InvalidSellableIdError", message);
  }
}

/** Errores de la lista de precios. */
export class PriceListError extends PricingError {
  private constructor(code: PricingErrorCode, name: string, message: string) {
    super(code, name, message);
  }

  static invalid(message: string): PriceListError {
    return new PriceListError("INVALID_PRICE_LIST", "InvalidPriceListError", message);
  }

  static inactive(id: string): PriceListError {
    return new PriceListError(
      "PRICE_LIST_INACTIVE",
      "PriceListInactiveError",
      `price list ${id} is inactive`,
    );
  }
}

/** Errores de una entrada de precio. */
export class PriceEntryError extends PricingError {
  private constructor(code: PricingErrorCode, name: string, message: string) {
    super(code, name, message);
  }

  static invalid(message: string): PriceEntryError {
    return new PriceEntryError("INVALID_PRICE_ENTRY", "InvalidPriceEntryError", message);
  }

  static negativePrice(message = "price amount cannot be negative"): PriceEntryError {
    return new PriceEntryError("NEGATIVE_PRICE", "NegativePriceError", message);
  }

  static invalidValidityWindow(message: string): PriceEntryError {
    return new PriceEntryError("INVALID_VALIDITY_WINDOW", "InvalidValidityWindowError", message);
  }

  static invalidSupersedes(message: string): PriceEntryError {
    return new PriceEntryError("INVALID_SUPERSEDES", "InvalidSupersedesError", message);
  }

  static overlappingValidity(message: string): PriceEntryError {
    return new PriceEntryError("OVERLAPPING_VALIDITY", "OverlappingValidityError", message);
  }

  static alreadyClosed(id: string): PriceEntryError {
    return new PriceEntryError(
      "VALIDITY_ALREADY_CLOSED",
      "ValidityAlreadyClosedError",
      `price entry ${id} validity is already closed`,
    );
  }
}

/** Errores de una oferta. */
export class OfferError extends PricingError {
  private constructor(code: PricingErrorCode, name: string, message: string) {
    super(code, name, message);
  }

  static invalid(message: string): OfferError {
    return new OfferError("INVALID_OFFER", "InvalidOfferError", message);
  }

  static negativePrice(message = "offer amount cannot be negative"): OfferError {
    return new OfferError("NEGATIVE_PRICE", "NegativePriceError", message);
  }

  static invalidValidityWindow(message: string): OfferError {
    return new OfferError("INVALID_VALIDITY_WINDOW", "InvalidValidityWindowError", message);
  }

  static invalidSupersedes(message: string): OfferError {
    return new OfferError("INVALID_SUPERSEDES", "InvalidSupersedesError", message);
  }

  static overlappingValidity(message: string): OfferError {
    return new OfferError("OVERLAPPING_VALIDITY", "OverlappingValidityError", message);
  }

  static alreadyClosed(id: string): OfferError {
    return new OfferError(
      "VALIDITY_ALREADY_CLOSED",
      "ValidityAlreadyClosedError",
      `offer ${id} validity is already closed`,
    );
  }
}
