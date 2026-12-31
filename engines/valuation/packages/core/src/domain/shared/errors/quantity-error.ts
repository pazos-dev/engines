import { DomainError } from "./domain-error.js";

/** Errores de la cantidad exacta de articulos o movimientos. */
export class QuantityError extends DomainError {
  private constructor(message: string, name: string, options?: ErrorOptions) {
    super(message, name, options);
  }

  static invalid(
    message = "quantity must be a positive exact decimal",
    options?: ErrorOptions,
  ): QuantityError {
    return new QuantityError(message, "InvalidQuantityError", options);
  }

  static notPositive(message = "quantity must be greater than zero"): QuantityError {
    return new QuantityError(message, "NonPositiveQuantityError");
  }
}
