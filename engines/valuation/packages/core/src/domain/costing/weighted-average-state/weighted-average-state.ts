import { Decimal, Money } from "@pazos-dev/money";
import { ArticleId, Quantity, UnitCost, WarehouseId } from "../../shared/index.js";
import { CostAdjustment, CostAdjustmentError } from "../cost-adjustment/index.js";
import { CostEntry } from "../cost-entry/index.js";
import { CostOfSaleRecord } from "../cost-of-sale-record/index.js";
import type { IssueCostRequest } from "../cost-of-sale-record/index.js";
import { CostOfSaleRecordRules } from "../cost-of-sale-record/index.js";
import { WeightedAverageStateError } from "./errors.js";

const ZERO = Decimal.fromDecimal("0");

export interface WeightedAverageStateProps {
  readonly articleId: unknown;
  readonly warehouseId: unknown;
  readonly quantity?: unknown;
  readonly totalCost: unknown;
}

export interface WeightedAverageIssueResult {
  readonly state: WeightedAverageState;
  readonly record: CostOfSaleRecord;
}

export interface WeightedAverageConsumeResult {
  readonly state: WeightedAverageState;
  readonly cost: Money;
}

/** Estado inmutable de promedio ponderado; el costo unitario se deriva, nunca se guarda. */
export class WeightedAverageState {
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
  readonly quantity: Decimal;
  readonly totalCost: Money;

  private constructor(
    articleId: ArticleId,
    warehouseId: WarehouseId,
    quantity: Decimal,
    totalCost: Money,
  ) {
    this.articleId = articleId;
    this.warehouseId = warehouseId;
    this.quantity = quantity;
    this.totalCost = totalCost;
    Object.freeze(this);
  }

  static create(props: WeightedAverageStateProps): WeightedAverageState {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw WeightedAverageStateError.invalidState();
    }
    if (!(props.articleId instanceof ArticleId) || !(props.warehouseId instanceof WarehouseId)) {
      throw WeightedAverageStateError.invalidState(
        "weighted average state requires ArticleId and WarehouseId",
      );
    }
    const quantity =
      props.quantity === undefined || props.quantity === null ? ZERO : props.quantity;
    if (!(quantity instanceof Decimal) || quantity.compare(ZERO) < 0) {
      throw WeightedAverageStateError.invalidQuantity();
    }
    if (!(props.totalCost instanceof Money) || props.totalCost.minorUnits < 0n) {
      throw WeightedAverageStateError.invalidCost();
    }
    if (quantity.compare(ZERO) === 0 && props.totalCost.minorUnits !== 0n) {
      throw WeightedAverageStateError.inconsistentBalance();
    }
    return new WeightedAverageState(props.articleId, props.warehouseId, quantity, props.totalCost);
  }

  get unitCost(): UnitCost | undefined {
    if (this.quantity.compare(ZERO) === 0) {
      return undefined;
    }
    const unit = Decimal.fromDecimal(this.totalCost.toDecimal()).divide(
      this.quantity,
      12,
      "HALF_UP",
    );
    return UnitCost.fromValue(unit);
  }

  receive(entry: CostEntry): WeightedAverageState {
    if (!(entry instanceof CostEntry)) {
      throw WeightedAverageStateError.invalidEntry();
    }
    if (!entry.articleId.equals(this.articleId) || !entry.warehouseId.equals(this.warehouseId)) {
      throw WeightedAverageStateError.scopeMismatch();
    }
    if (!entry.functionalMoney.currency.equals(this.totalCost.currency)) {
      throw WeightedAverageStateError.currencyMismatch();
    }
    return new WeightedAverageState(
      this.articleId,
      this.warehouseId,
      this.quantity.add(entry.quantity.value),
      this.totalCost.add(entry.functionalMoney),
    );
  }

  receiveCost(quantity: Quantity, cost: Money): WeightedAverageState {
    if (!(quantity instanceof Quantity)) {
      throw WeightedAverageStateError.invalidQuantity("received quantity must be a Quantity");
    }
    if (!(cost instanceof Money)) {
      throw WeightedAverageStateError.invalidCost("received cost must be a Money");
    }
    if (cost.minorUnits < 0n) {
      throw WeightedAverageStateError.invalidCost("received cost cannot be negative");
    }
    if (!cost.currency.equals(this.totalCost.currency)) {
      throw WeightedAverageStateError.currencyMismatch(
        "received cost currency must match the weighted average state currency",
      );
    }
    return new WeightedAverageState(
      this.articleId,
      this.warehouseId,
      this.quantity.add(quantity.value),
      this.totalCost.add(cost),
    );
  }

  consumeQuantity(quantity: Quantity | unknown): WeightedAverageConsumeResult {
    if (!(quantity instanceof Quantity)) {
      throw WeightedAverageStateError.invalidQuantity(
        "weighted average consumption quantity must be a Quantity",
      );
    }
    const consumed = this.consume(quantity);
    const state = new WeightedAverageState(
      this.articleId,
      this.warehouseId,
      consumed.remainingQuantity,
      consumed.remainingCost,
    );
    return Object.freeze({ state, cost: consumed.cost });
  }

  issue(request: IssueCostRequest): WeightedAverageIssueResult {
    const parsed = CostOfSaleRecordRules.parseIssueRequest(request);
    const consumed = this.consume(parsed.quantity);
    const record = CostOfSaleRecord.create({
      id: parsed.id,
      articleId: this.articleId,
      warehouseId: this.warehouseId,
      source: parsed.source,
      quantity: parsed.quantity,
      cost: consumed.cost,
      method: "weighted-average",
      consumedLayers: [],
      occurredAt: parsed.occurredAt,
      recordedAt: parsed.recordedAt,
    });
    const state = new WeightedAverageState(
      this.articleId,
      this.warehouseId,
      consumed.remainingQuantity,
      consumed.remainingCost,
    );
    return Object.freeze({ state, record });
  }

  private consume(quantity: Quantity): {
    readonly cost: Money;
    readonly remainingCost: Money;
    readonly remainingQuantity: Decimal;
  } {
    if (quantity.value.compare(this.quantity) > 0) {
      throw WeightedAverageStateError.insufficientQuantity();
    }
    const entire = quantity.value.compare(this.quantity) === 0;
    if (entire) {
      return {
        cost: this.totalCost,
        remainingCost: Money.fromMinorUnits(0n, this.totalCost.currency),
        remainingQuantity: ZERO,
      };
    }
    // Reparto exacto en unidades menores: total * salida / stock con un unico HALF_UP del kernel.
    const issued = quantity.value;
    const numerator = Decimal.fromDecimal(
      (
        this.totalCost.minorUnits *
        issued.coefficient *
        10n ** BigInt(this.quantity.scale)
      ).toString(),
    );
    const denominator = Decimal.fromDecimal(
      (this.quantity.coefficient * 10n ** BigInt(issued.scale)).toString(),
    );
    const minorUnits = numerator.divide(denominator, 0, "HALF_UP").coefficient;
    const cost = Money.fromMinorUnits(minorUnits, this.totalCost.currency);
    return {
      cost,
      remainingCost: this.totalCost.subtract(cost),
      remainingQuantity: this.quantity.subtract(issued),
    };
  }

  applyAdjustment(adjustment: CostAdjustment): WeightedAverageState {
    if (!(adjustment instanceof CostAdjustment)) {
      throw CostAdjustmentError.invalidAdjustment();
    }
    if (
      !adjustment.articleId.equals(this.articleId) ||
      !adjustment.warehouseId.equals(this.warehouseId)
    ) {
      throw CostAdjustmentError.scopeMismatch();
    }
    if (this.quantity.compare(ZERO) === 0) {
      throw CostAdjustmentError.zeroStock();
    }
    if (!adjustment.amount.currency.equals(this.totalCost.currency)) {
      throw CostAdjustmentError.currencyMismatch();
    }
    const nextTotal = this.totalCost.add(adjustment.amount);
    if (nextTotal.minorUnits < 0n) {
      throw CostAdjustmentError.negativeCost();
    }
    return new WeightedAverageState(this.articleId, this.warehouseId, this.quantity, nextTotal);
  }
}
