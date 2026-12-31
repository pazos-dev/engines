import { DomainError } from "../../shared/index.js";

/** Errores de la capa de costo FIFO y de su consumo. */
export class CostLayerError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidLayer(message = "cost layer is invalid"): CostLayerError {
    return new CostLayerError(message, "InvalidCostLayerError");
  }

  static invalidQuantity(message = "cost layer quantity must be a Quantity"): CostLayerError {
    return new CostLayerError(message, "InvalidCostLayerQuantityError");
  }

  static invalidRemainingQuantity(
    message = "cost layer remainingQuantity must be a non-negative Decimal within quantity",
  ): CostLayerError {
    return new CostLayerError(message, "InvalidCostLayerRemainingQuantityError");
  }

  static invalidCost(message = "cost layer cost must be a Money"): CostLayerError {
    return new CostLayerError(message, "InvalidCostLayerCostError");
  }

  static negativeRemainingCost(
    message = "cost layer remainingCost cannot be negative",
  ): CostLayerError {
    return new CostLayerError(message, "NegativeCostLayerCostError");
  }

  static inconsistentBalance(
    message = "an exhausted cost layer must have zero remainingCost",
  ): CostLayerError {
    return new CostLayerError(message, "InconsistentCostLayerBalanceError");
  }

  static invalidSequence(
    message = "cost layer sequence must be a non-negative safe integer",
  ): CostLayerError {
    return new CostLayerError(message, "InvalidCostLayerSequenceError");
  }

  static insufficientQuantity(
    message = "cannot consume more than the remaining cost layer quantity",
  ): CostLayerError {
    return new CostLayerError(message, "InsufficientCostLayerQuantityError");
  }

  static allocationFailed(
    message = "cost layer allocation did not produce two parts",
  ): CostLayerError {
    return new CostLayerError(message, "CostLayerAllocationFailedError");
  }

  static invalidOccurredAt(
    message = "cost layer occurredAt must be a valid UTC instant",
  ): CostLayerError {
    return new CostLayerError(message, "InvalidCostLayerOccurredAtError");
  }

  static invalidRecordedAt(
    message = "cost layer recordedAt must be a valid UTC instant",
  ): CostLayerError {
    return new CostLayerError(message, "InvalidCostLayerRecordedAtError");
  }
}
