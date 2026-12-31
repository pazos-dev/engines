import { DomainError } from "../../shared/index.js";

/** Errores del estado agregado de promedio ponderado por articulo y deposito. */
export class WeightedAverageStateError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidState(message = "weighted average state is invalid"): WeightedAverageStateError {
    return new WeightedAverageStateError(message, "InvalidWeightedAverageStateError");
  }

  static invalidEntry(
    message = "weighted average state requires a CostEntry",
  ): WeightedAverageStateError {
    return new WeightedAverageStateError(message, "InvalidWeightedAverageEntryError");
  }

  static invalidQuantity(
    message = "weighted average quantity must be a non-negative Decimal",
  ): WeightedAverageStateError {
    return new WeightedAverageStateError(message, "InvalidWeightedAverageQuantityError");
  }

  static invalidCost(
    message = "weighted average totalCost must be a non-negative Money",
  ): WeightedAverageStateError {
    return new WeightedAverageStateError(message, "InvalidWeightedAverageCostError");
  }

  static inconsistentBalance(
    message = "a zero-quantity weighted average state must have zero totalCost",
  ): WeightedAverageStateError {
    return new WeightedAverageStateError(message, "InconsistentWeightedAverageBalanceError");
  }

  static scopeMismatch(
    message = "cost entry article and warehouse must match the weighted average state",
  ): WeightedAverageStateError {
    return new WeightedAverageStateError(message, "WeightedAverageStateScopeMismatchError");
  }

  static currencyMismatch(
    message = "cost entry currency must match the weighted average state currency",
  ): WeightedAverageStateError {
    return new WeightedAverageStateError(message, "WeightedAverageCurrencyMismatchError");
  }

  static insufficientQuantity(
    message = "weighted average state does not have enough stock for the requested quantity (DV2)",
  ): WeightedAverageStateError {
    return new WeightedAverageStateError(message, "InsufficientWeightedAverageQuantityError");
  }
}
