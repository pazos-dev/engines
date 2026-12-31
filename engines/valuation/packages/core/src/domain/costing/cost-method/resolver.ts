import { CostMethodConfig } from "./cost-method-config.js";
import { CostMethodConfigError } from "./errors.js";
import { WarehouseId } from "../../shared/index.js";
import type { CostMethod } from "./rules.js";

/** Resuelve el metodo efectivo: override del deposito sobre default de empresa, snapshot mas reciente; sin configuracion rige promedio ponderado (DV1). */
export class CostMethodResolver {
  private constructor() {}

  static resolve(configs: readonly CostMethodConfig[], warehouseId: WarehouseId): CostMethod {
    if (!(warehouseId instanceof WarehouseId)) {
      throw CostMethodConfigError.invalidWarehouse();
    }
    if (!Array.isArray(configs)) {
      throw CostMethodConfigError.invalidConfigList();
    }
    for (const config of configs) {
      if (!(config instanceof CostMethodConfig)) {
        throw CostMethodConfigError.invalidConfigList();
      }
    }

    const override = latest(
      configs.filter((config) => config.warehouseId?.equals(warehouseId) === true),
    );
    if (override !== undefined) {
      return override.method;
    }
    const companyDefault = latest(configs.filter((config) => config.warehouseId === undefined));
    if (companyDefault !== undefined) {
      return companyDefault.method;
    }
    return "weighted-average";
  }
}

function latest(configs: readonly CostMethodConfig[]): CostMethodConfig | undefined {
  let selected: CostMethodConfig | undefined;
  for (const config of configs) {
    if (selected === undefined || config.recordedAt.getTime() > selected.recordedAt.getTime()) {
      selected = config;
    }
  }
  return selected;
}
