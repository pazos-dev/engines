import { DomainError } from "../../shared/index.js";

/** Errores del registro de costo de ventas y de la solicitud de salida que lo origina. */
export class CostOfSaleRecordError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidRecord(message = "cost of sale record is invalid"): CostOfSaleRecordError {
    return new CostOfSaleRecordError(message, "InvalidCostOfSaleRecordError");
  }

  static invalidRequest(message = "issue cost request is invalid"): CostOfSaleRecordError {
    return new CostOfSaleRecordError(message, "InvalidIssueCostRequestError");
  }

  static invalidQuantity(
    message = "cost of sale quantity must be a Quantity",
  ): CostOfSaleRecordError {
    return new CostOfSaleRecordError(message, "InvalidCostOfSaleRecordQuantityError");
  }

  static invalidCost(message = "cost of sale cost must be a Money"): CostOfSaleRecordError {
    return new CostOfSaleRecordError(message, "InvalidCostOfSaleRecordCostError");
  }

  static negativeCost(message = "cost of sale cost cannot be negative"): CostOfSaleRecordError {
    return new CostOfSaleRecordError(message, "NegativeCostOfSaleRecordCostError");
  }

  static invalidConsumedLayers(
    message = "cost of sale consumedLayers must be a list of valid consumed layers",
  ): CostOfSaleRecordError {
    return new CostOfSaleRecordError(message, "InvalidCostOfSaleRecordConsumedLayersError");
  }

  static unexpectedWeightedAverageLayers(
    message = "weighted-average cost of sale records cannot carry consumed layers",
  ): CostOfSaleRecordError {
    return new CostOfSaleRecordError(message, "UnexpectedWeightedAverageConsumedLayersError");
  }

  static missingFifoConsumedLayers(
    message = "fifo cost of sale records require at least one consumed layer",
  ): CostOfSaleRecordError {
    return new CostOfSaleRecordError(message, "MissingFifoConsumedLayersError");
  }

  static consumedLayersMismatch(
    message = "consumed layers must add up to the cost of sale quantity and cost",
  ): CostOfSaleRecordError {
    return new CostOfSaleRecordError(message, "CostOfSaleConsumedLayersMismatchError");
  }

  static invalidOccurredAt(
    message = "cost of sale occurredAt must be a valid UTC instant",
  ): CostOfSaleRecordError {
    return new CostOfSaleRecordError(message, "InvalidCostOfSaleRecordOccurredAtError");
  }

  static invalidRecordedAt(
    message = "cost of sale recordedAt must be a valid UTC instant",
  ): CostOfSaleRecordError {
    return new CostOfSaleRecordError(message, "InvalidCostOfSaleRecordRecordedAtError");
  }
}
