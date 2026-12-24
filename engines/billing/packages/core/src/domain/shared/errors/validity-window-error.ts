import { DomainError } from "./domain-error.js";

/** Errores de una ventana de vigencia [desde, hasta). */
export class ValidityWindowError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidDate(field: string): ValidityWindowError {
    return new ValidityWindowError(`${field} must be a valid Date`, "InvalidValidityWindowError");
  }

  static invalidRange(): ValidityWindowError {
    return new ValidityWindowError(
      "validity window requires validUntil to be after validFrom",
      "InvalidValidityWindowError",
    );
  }
}
