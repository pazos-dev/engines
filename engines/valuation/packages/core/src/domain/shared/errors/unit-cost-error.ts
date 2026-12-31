import { DomainError } from "./domain-error.js";

/** Errores del costo unitario exacto derivado de una entrada o estado. */
export class UnitCostError extends DomainError {
  private constructor(message: string, name: string, options?: ErrorOptions) {
    super(message, name, options);
  }

  static invalid(
    message = "unit cost must be a non-negative exact decimal",
    options?: ErrorOptions,
  ): UnitCostError {
    return new UnitCostError(message, "InvalidUnitCostError", options);
  }

  static negative(message = "unit cost cannot be negative"): UnitCostError {
    return new UnitCostError(message, "NegativeUnitCostError");
  }
}
