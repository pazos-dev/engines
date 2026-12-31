import { DomainError } from "../../shared/index.js";

/** Errores del registro inmutable de transferencia de costo entre depositos. */
export class CostTransferRecordError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidRecord(message = "cost transfer record is invalid"): CostTransferRecordError {
    return new CostTransferRecordError(message, "InvalidCostTransferRecordError");
  }

  static invalidQuantity(
    message = "cost transfer quantity must be a Quantity",
  ): CostTransferRecordError {
    return new CostTransferRecordError(message, "InvalidCostTransferRecordQuantityError");
  }

  static invalidCost(message = "cost transfer cost must be a Money"): CostTransferRecordError {
    return new CostTransferRecordError(message, "InvalidCostTransferRecordCostError");
  }

  static negativeCost(message = "cost transfer cost cannot be negative"): CostTransferRecordError {
    return new CostTransferRecordError(message, "NegativeCostTransferRecordCostError");
  }

  static sameWarehouse(
    message = "cost transfer origin and destination warehouses must differ",
  ): CostTransferRecordError {
    return new CostTransferRecordError(message, "SameCostTransferWarehouseError");
  }

  static invalidConsumedLayers(
    message = "cost transfer consumedLayers must be a list of valid consumed layers",
  ): CostTransferRecordError {
    return new CostTransferRecordError(message, "InvalidCostTransferRecordConsumedLayersError");
  }

  static unexpectedWeightedAverageLayers(
    message = "weighted-average origin transfers cannot carry consumed layers",
  ): CostTransferRecordError {
    return new CostTransferRecordError(message, "UnexpectedWeightedAverageCostTransferLayersError");
  }

  static missingFifoConsumedLayers(
    message = "fifo origin transfers require at least one consumed layer",
  ): CostTransferRecordError {
    return new CostTransferRecordError(message, "MissingFifoCostTransferLayersError");
  }

  static consumedLayersMismatch(
    message = "consumed layers must add up to the cost transfer quantity and cost",
  ): CostTransferRecordError {
    return new CostTransferRecordError(message, "CostTransferConsumedLayersMismatchError");
  }

  static invalidOccurredAt(
    message = "cost transfer occurredAt must be a valid UTC instant",
  ): CostTransferRecordError {
    return new CostTransferRecordError(message, "InvalidCostTransferRecordOccurredAtError");
  }

  static invalidRecordedAt(
    message = "cost transfer recordedAt must be a valid UTC instant",
  ): CostTransferRecordError {
    return new CostTransferRecordError(message, "InvalidCostTransferRecordRecordedAtError");
  }
}
