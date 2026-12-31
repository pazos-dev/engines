import { DomainError } from "../../shared/index.js";

/** Errores del registro inmutable de salida de costo distinta de venta. */
export class CostOutflowRecordError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidRecord(message = "cost outflow record is invalid"): CostOutflowRecordError {
    return new CostOutflowRecordError(message, "InvalidCostOutflowRecordError");
  }

  static invalidPurpose(
    message = "cost outflow purpose must be loss, service-consumption or purchase-return",
  ): CostOutflowRecordError {
    return new CostOutflowRecordError(message, "InvalidCostOutflowPurposeError");
  }

  static invalidQuantity(
    message = "cost outflow quantity must be a Quantity",
  ): CostOutflowRecordError {
    return new CostOutflowRecordError(message, "InvalidCostOutflowRecordQuantityError");
  }

  static invalidCost(message = "cost outflow cost must be a Money"): CostOutflowRecordError {
    return new CostOutflowRecordError(message, "InvalidCostOutflowRecordCostError");
  }

  static negativeCost(message = "cost outflow cost cannot be negative"): CostOutflowRecordError {
    return new CostOutflowRecordError(message, "NegativeCostOutflowRecordCostError");
  }

  static invalidConsumedLayers(
    message = "cost outflow consumedLayers must be a list of valid consumed layers",
  ): CostOutflowRecordError {
    return new CostOutflowRecordError(message, "InvalidCostOutflowRecordConsumedLayersError");
  }

  static unexpectedWeightedAverageLayers(
    message = "weighted-average cost outflow records cannot carry consumed layers",
  ): CostOutflowRecordError {
    return new CostOutflowRecordError(message, "UnexpectedWeightedAverageCostOutflowLayersError");
  }

  static missingFifoConsumedLayers(
    message = "fifo cost outflow records require at least one consumed layer",
  ): CostOutflowRecordError {
    return new CostOutflowRecordError(message, "MissingFifoCostOutflowLayersError");
  }

  static consumedLayersMismatch(
    message = "consumed layers must add up to the cost outflow quantity and cost",
  ): CostOutflowRecordError {
    return new CostOutflowRecordError(message, "CostOutflowConsumedLayersMismatchError");
  }

  static invalidTarget(
    message = "cost outflow targetEntryId must be a CostEntryId when present",
  ): CostOutflowRecordError {
    return new CostOutflowRecordError(message, "InvalidCostOutflowTargetError");
  }

  static unexpectedTarget(
    message = "only purchase-return cost outflows may carry a targetEntryId",
  ): CostOutflowRecordError {
    return new CostOutflowRecordError(message, "UnexpectedCostOutflowTargetError");
  }

  static invalidOccurredAt(
    message = "cost outflow occurredAt must be a valid UTC instant",
  ): CostOutflowRecordError {
    return new CostOutflowRecordError(message, "InvalidCostOutflowRecordOccurredAtError");
  }

  static invalidRecordedAt(
    message = "cost outflow recordedAt must be a valid UTC instant",
  ): CostOutflowRecordError {
    return new CostOutflowRecordError(message, "InvalidCostOutflowRecordRecordedAtError");
  }
}
