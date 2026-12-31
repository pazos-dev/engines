import { DomainError } from "../../shared/index.js";

/** Errores de la configuracion del metodo de costo y de su resolucion. */
export class CostMethodConfigError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidConfig(message = "cost method config is invalid"): CostMethodConfigError {
    return new CostMethodConfigError(message, "InvalidCostMethodConfigError");
  }

  static invalidMethod(
    message = "cost method must be weighted-average or fifo",
  ): CostMethodConfigError {
    return new CostMethodConfigError(message, "InvalidCostMethodError");
  }

  static invalidWarehouse(
    message = "cost method warehouseId must be a WarehouseId",
  ): CostMethodConfigError {
    return new CostMethodConfigError(message, "InvalidCostMethodWarehouseError");
  }

  static invalidRecordedAt(
    message = "cost method config recordedAt must be a valid UTC instant",
  ): CostMethodConfigError {
    return new CostMethodConfigError(message, "InvalidCostMethodConfigRecordedAtError");
  }

  static invalidConfigList(
    message = "cost method configs must be a list of CostMethodConfig",
  ): CostMethodConfigError {
    return new CostMethodConfigError(message, "InvalidCostMethodConfigListError");
  }

  static missingConfiguration(warehouseId: string): CostMethodConfigError {
    return new CostMethodConfigError(
      `no cost method is configured for warehouse ${warehouseId}`,
      "MissingCostMethodConfigError",
    );
  }
}
