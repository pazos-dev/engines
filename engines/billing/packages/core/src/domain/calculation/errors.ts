import { DomainError } from "../shared/index.js";

/** Errores del calculo comercial exacto de lineas, descuentos, impuestos y redondeo. */
export class CommercialCalculationError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidInput(detail: string): CommercialCalculationError {
    return new CommercialCalculationError(
      `invalid commercial calculation input: ${detail}`,
      "InvalidCommercialCalculationInputError",
    );
  }

  static emptyLines(): CommercialCalculationError {
    return new CommercialCalculationError(
      "a commercial calculation needs at least one line",
      "EmptyCommercialLinesError",
    );
  }

  static invalidLine(detail: string): CommercialCalculationError {
    return new CommercialCalculationError(
      `invalid commercial line: ${detail}`,
      "InvalidCommercialLineError",
    );
  }

  static invalidQuantity(detail: string): CommercialCalculationError {
    return new CommercialCalculationError(
      `invalid commercial quantity: ${detail}`,
      "InvalidCommercialQuantityError",
    );
  }

  static invalidPrice(detail: string): CommercialCalculationError {
    return new CommercialCalculationError(
      `invalid commercial price: ${detail}`,
      "InvalidCommercialPriceError",
    );
  }

  static unconvertedCurrency(detail: string): CommercialCalculationError {
    return new CommercialCalculationError(
      `foreign currency price needs an explicit exchange rate: ${detail}`,
      "UnconvertedCurrencyError",
    );
  }

  static moneyOverflow(detail: string): CommercialCalculationError {
    return new CommercialCalculationError(
      `commercial amount is outside the BIGINT range: ${detail}`,
      "MoneyOverflowError",
    );
  }

  static invalidDiscount(detail: string): CommercialCalculationError {
    return new CommercialCalculationError(
      `invalid commercial discount: ${detail}`,
      "InvalidCommercialDiscountError",
    );
  }

  static invalidTax(detail: string): CommercialCalculationError {
    return new CommercialCalculationError(
      `invalid tax application: ${detail}`,
      "InvalidTaxApplicationError",
    );
  }

  static inconsistentTax(detail: string): CommercialCalculationError {
    return new CommercialCalculationError(
      `tax definition data is inconsistent across lines: ${detail}`,
      "InconsistentTaxDefinitionError",
    );
  }

  static inclusiveTaxExceeds(detail: string): CommercialCalculationError {
    return new CommercialCalculationError(
      `inclusive taxes exceed the included amount: ${detail}`,
      "InclusiveTaxesExceedAmountError",
    );
  }

  static invalidRoundingPolicy(detail: string): CommercialCalculationError {
    return new CommercialCalculationError(
      `invalid rounding policy: ${detail}`,
      "InvalidRoundingPolicyError",
    );
  }
}
