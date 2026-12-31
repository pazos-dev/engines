import { Decimal, Money } from "@pazos-dev/money";
import type { Currency } from "@pazos-dev/money";
import { FifoCostState, UnitCost, WeightedAverageState } from "../../domain/index.js";
import type {
  ArticleId,
  CostAdjustment,
  CostEntry,
  ConsumedCostLayer,
  CostEntryId,
  CostMethod,
  CostOfSaleRecord,
  IssueCostRequest,
  Quantity,
  WarehouseId,
} from "../../domain/index.js";
import { CostingApplicationError } from "./errors.js";
import type { CostState } from "./ports.js";

const ZERO = Decimal.fromDecimal("0");

export interface CostStateSummary {
  readonly method: CostMethod;
  readonly quantity: Decimal;
  readonly value: Money;
  readonly unitCost: UnitCost | undefined;
}

export function emptyCostState(
  method: CostMethod,
  articleId: ArticleId,
  warehouseId: WarehouseId,
  currency: Currency,
): CostState {
  if (method === "weighted-average") {
    return WeightedAverageState.create({
      articleId,
      warehouseId,
      totalCost: Money.fromMinorUnits(0n, currency),
    });
  }
  return FifoCostState.create({ articleId, warehouseId });
}

export function stateMethod(state: CostState): CostMethod {
  return state instanceof WeightedAverageState ? "weighted-average" : "fifo";
}

/** Moneda del estado; un FIFO sin capas todavia no tiene moneda propia. */
export function stateCurrency(state: CostState): Currency | undefined {
  if (state instanceof WeightedAverageState) {
    return state.totalCost.currency;
  }
  const layer = state.layers[0];
  return layer === undefined ? undefined : layer.remainingCost.currency;
}

export function stateHasStock(state: CostState): boolean {
  if (state instanceof WeightedAverageState) {
    return state.quantity.compare(ZERO) > 0;
  }
  return state.layers.some((layer) => layer.remainingQuantity.compare(ZERO) > 0);
}

export function stateForMethod(
  existing: CostState | null,
  method: CostMethod,
  articleId: ArticleId,
  warehouseId: WarehouseId,
  currency: Currency,
): CostState {
  if (existing === null) {
    return emptyCostState(method, articleId, warehouseId, currency);
  }
  const current = stateMethod(existing);
  if (current === method) {
    return existing;
  }
  if (stateHasStock(existing)) {
    throw CostingApplicationError.costMethodConflict(warehouseId.value, current, method);
  }
  return emptyCostState(method, articleId, warehouseId, currency);
}

export function receiveIntoState(state: CostState, entry: CostEntry): CostState {
  if (state instanceof WeightedAverageState) {
    return state.receive(entry);
  }
  return state.receive(entry);
}

export interface StateConsumption {
  readonly state: CostState;
  readonly cost: Money;
  readonly consumedLayers: readonly ConsumedCostLayer[];
  readonly method: CostMethod;
}

export function consumeFromState(
  state: CostState,
  quantity: Quantity,
  targetEntryId?: CostEntryId,
): StateConsumption {
  if (state instanceof WeightedAverageState) {
    const consumed = state.consumeQuantity(quantity);
    return {
      state: consumed.state,
      cost: consumed.cost,
      consumedLayers: [],
      method: "weighted-average",
    };
  }
  const consumed =
    targetEntryId === undefined
      ? state.consumeQuantity(quantity)
      : state.consumeFromEntry(targetEntryId, quantity);
  return {
    state: consumed.state,
    cost: consumed.cost,
    consumedLayers: consumed.consumedLayers,
    method: "fifo",
  };
}

export function issueFromState(
  state: CostState,
  request: IssueCostRequest,
): { readonly state: CostState; readonly record: CostOfSaleRecord } {
  if (state instanceof WeightedAverageState) {
    return state.issue(request);
  }
  return state.issue(request);
}

export function applyAdjustmentToState(state: CostState, adjustment: CostAdjustment): CostState {
  if (state instanceof WeightedAverageState) {
    return state.applyAdjustment(adjustment);
  }
  return state.applyAdjustment(adjustment);
}

export function summarizeState(state: CostState, fallbackCurrency?: Currency): CostStateSummary {
  if (state instanceof WeightedAverageState) {
    return {
      method: "weighted-average",
      quantity: state.quantity,
      value: state.totalCost,
      unitCost: state.unitCost,
    };
  }
  let quantity = ZERO;
  let value: Money | undefined;
  for (const layer of state.layers) {
    quantity = quantity.add(layer.remainingQuantity);
    value = value === undefined ? layer.remainingCost : value.add(layer.remainingCost);
  }
  if (value === undefined) {
    if (fallbackCurrency === undefined) {
      throw CostingApplicationError.missingFunctionalCurrency();
    }
    value = Money.fromMinorUnits(0n, fallbackCurrency);
  }
  const unitCost =
    quantity.compare(ZERO) === 0
      ? undefined
      : UnitCost.fromValue(Decimal.fromDecimal(value.toDecimal()).divide(quantity, 12, "HALF_UP"));
  return { method: "fifo", quantity, value, unitCost };
}
