import { CostMethodConfigId, InstantRules, WarehouseId } from "../../shared/index.js";
import { CostMethodConfigError } from "./errors.js";

export const COST_METHODS = Object.freeze(["weighted-average", "fifo"] as const);

export type CostMethod = (typeof COST_METHODS)[number];

/** Reglas de validacion de la configuracion del metodo de costo. */
export class CostMethodConfigRules {
  private constructor() {}

  static parseMethod(value: unknown): CostMethod {
    if (value === "weighted-average" || value === "fifo") {
      return value;
    }
    throw CostMethodConfigError.invalidMethod();
  }

  static requireId(value: unknown): CostMethodConfigId {
    if (!(value instanceof CostMethodConfigId)) {
      throw CostMethodConfigError.invalidConfig(
        "cost method config id must be a CostMethodConfigId",
      );
    }
    return value;
  }

  static optionalWarehouseId(value: unknown): WarehouseId | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }
    if (!(value instanceof WarehouseId)) {
      throw CostMethodConfigError.invalidWarehouse();
    }
    return value;
  }

  static parseRecordedAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => CostMethodConfigError.invalidRecordedAt());
  }
}
