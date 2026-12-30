import { DomainError } from "../../shared/index.js";

/** Errores del ajuste de costo append-only y de su aplicacion a un estado. */
export class CostAdjustmentError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidAdjustment(message = "cost adjustment is invalid"): CostAdjustmentError {
    return new CostAdjustmentError(message, "InvalidCostAdjustmentError");
  }

  static invalidSource(
    message = "cost adjustment source must be a SourceReference",
  ): CostAdjustmentError {
    return new CostAdjustmentError(message, "InvalidCostAdjustmentSourceError");
  }

  static invalidAmount(message = "cost adjustment amount must be a Money"): CostAdjustmentError {
    return new CostAdjustmentError(message, "InvalidCostAdjustmentAmountError");
  }

  static zeroAmount(message = "cost adjustment amount must be non-zero"): CostAdjustmentError {
    return new CostAdjustmentError(message, "ZeroCostAdjustmentAmountError");
  }

  static invalidReason(
    message = "cost adjustment reason must be a non-empty string",
  ): CostAdjustmentError {
    return new CostAdjustmentError(message, "InvalidCostAdjustmentReasonError");
  }

  static invalidTarget(
    message = "cost adjustment targetEntryId must be a CostEntryId when present",
  ): CostAdjustmentError {
    return new CostAdjustmentError(message, "InvalidCostAdjustmentTargetError");
  }

  static invalidOccurredAt(
    message = "cost adjustment occurredAt must be a valid UTC instant",
  ): CostAdjustmentError {
    return new CostAdjustmentError(message, "InvalidCostAdjustmentOccurredAtError");
  }

  static invalidRecordedAt(
    message = "cost adjustment recordedAt must be a valid UTC instant",
  ): CostAdjustmentError {
    return new CostAdjustmentError(message, "InvalidCostAdjustmentRecordedAtError");
  }

  static scopeMismatch(
    message = "cost adjustment article and warehouse must match the cost state",
  ): CostAdjustmentError {
    return new CostAdjustmentError(message, "CostAdjustmentScopeMismatchError");
  }

  static currencyMismatch(
    message = "cost adjustment currency must match the cost state currency",
  ): CostAdjustmentError {
    return new CostAdjustmentError(message, "CostAdjustmentCurrencyMismatchError");
  }

  static zeroStock(
    message = "cost adjustment cannot be applied to a zero-stock weighted average state",
  ): CostAdjustmentError {
    return new CostAdjustmentError(message, "CostAdjustmentZeroStockError");
  }

  static negativeCost(
    message = "cost adjustment would leave a negative weighted average total cost",
  ): CostAdjustmentError {
    return new CostAdjustmentError(message, "CostAdjustmentNegativeCostError");
  }

  static targetRequired(
    message = "fifo cost adjustment requires a targetEntryId",
  ): CostAdjustmentError {
    return new CostAdjustmentError(message, "CostAdjustmentTargetRequiredError");
  }

  static targetNotFound(
    message = "fifo cost adjustment target must name a layer with remaining quantity",
  ): CostAdjustmentError {
    return new CostAdjustmentError(message, "CostAdjustmentTargetNotFoundError");
  }

  static negativeLayerCost(
    message = "cost adjustment would leave a negative remaining layer cost",
  ): CostAdjustmentError {
    return new CostAdjustmentError(message, "CostAdjustmentNegativeLayerCostError");
  }
}
