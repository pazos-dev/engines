import { DomainError } from "./domain-error.js";

/** Errores del plazo de vigencia de una garantia. */
export class TermError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidLength(message = "term length must be a positive integer"): TermError {
    return new TermError(message, "InvalidTermLengthError");
  }

  static invalidUnit(message = "term unit must be day, month or year"): TermError {
    return new TermError(message, "InvalidTermUnitError");
  }

  static invalidStart(message = "term start must be a valid Date"): TermError {
    return new TermError(message, "InvalidTermStartError");
  }

  static overflow(message = "term result is outside the supported UTC calendar range"): TermError {
    return new TermError(message, "TermOverflowError");
  }
}
