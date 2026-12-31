import type { CostMethodConfigId, WarehouseId } from "../../shared/index.js";
import { CostMethodConfigError } from "./errors.js";
import { CostMethodConfigRules } from "./rules.js";
import type { CostMethod } from "./rules.js";

export interface CostMethodConfigProps {
  readonly id: unknown;
  readonly method: unknown;
  readonly warehouseId?: unknown;
  readonly recordedAt: unknown;
}

/**
 * Configuracion inmutable del metodo de costo: sin deposito es el default de la empresa,
 * con deposito es el override de ese deposito. El metodo viaja explicito, nunca inferido.
 */
export class CostMethodConfig {
  readonly id: CostMethodConfigId;
  readonly method: CostMethod;
  readonly warehouseId?: WarehouseId;
  readonly #recordedAt: Date;

  private constructor(
    id: CostMethodConfigId,
    method: CostMethod,
    warehouseId: WarehouseId | undefined,
    recordedAt: Date,
  ) {
    this.id = id;
    this.method = method;
    if (warehouseId !== undefined) {
      this.warehouseId = warehouseId;
    }
    this.#recordedAt = recordedAt;
    Object.freeze(this);
  }

  static create(props: CostMethodConfigProps): CostMethodConfig {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw CostMethodConfigError.invalidConfig();
    }
    return new CostMethodConfig(
      CostMethodConfigRules.requireId(props.id),
      CostMethodConfigRules.parseMethod(props.method),
      CostMethodConfigRules.optionalWarehouseId(props.warehouseId),
      CostMethodConfigRules.parseRecordedAt(props.recordedAt),
    );
  }

  get recordedAt(): Date {
    return new Date(this.#recordedAt.getTime());
  }

  equals(other: CostMethodConfig): boolean {
    return other instanceof CostMethodConfig && this.id.equals(other.id);
  }
}
