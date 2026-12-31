import { Decimal } from "@pazos-dev/money";
import type { Currency, Money } from "@pazos-dev/money";
import { ArticleId, CostEntryId, CostLayerId, Quantity, WarehouseId } from "../../shared/index.js";
import { CostAdjustment, CostAdjustmentError } from "../cost-adjustment/index.js";
import { CostEntry } from "../cost-entry/index.js";
import { CostLayer } from "../cost-layer/index.js";
import type { CostLayerChunk } from "../cost-layer/index.js";
import { CostOfSaleRecord } from "../cost-of-sale-record/index.js";
import type { ConsumedCostLayer, IssueCostRequest } from "../cost-of-sale-record/index.js";
import { CostOfSaleRecordRules } from "../cost-of-sale-record/index.js";
import { FifoCostStateError } from "./errors.js";

const ZERO = Decimal.fromDecimal("0");

export interface FifoCostStateProps {
  readonly articleId: unknown;
  readonly warehouseId: unknown;
  readonly layers?: unknown;
}

export interface FifoIssueResult {
  readonly state: FifoCostState;
  readonly record: CostOfSaleRecord;
}

export interface FifoConsumeResult {
  readonly state: FifoCostState;
  readonly cost: Money;
  readonly consumedLayers: readonly ConsumedCostLayer[];
}

/** Estado FIFO inmutable: capas en orden de llegada y salidas que consumen desde la mas antigua. */
export class FifoCostState {
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
  readonly layers: readonly CostLayer[];

  private constructor(
    articleId: ArticleId,
    warehouseId: WarehouseId,
    layers: readonly CostLayer[],
  ) {
    this.articleId = articleId;
    this.warehouseId = warehouseId;
    this.layers = layers;
    Object.freeze(this);
  }

  static create(props: FifoCostStateProps): FifoCostState {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw FifoCostStateError.invalidState();
    }
    if (!(props.articleId instanceof ArticleId) || !(props.warehouseId instanceof WarehouseId)) {
      throw FifoCostStateError.invalidState("fifo cost state requires ArticleId and WarehouseId");
    }
    const raw = props.layers === undefined || props.layers === null ? [] : props.layers;
    if (!Array.isArray(raw)) {
      throw FifoCostStateError.invalidLayers();
    }
    const layers: CostLayer[] = [];
    const seen = new Set<string>();
    let currency: Currency | undefined;
    let previousSequence: number | undefined;
    for (const layer of raw) {
      if (!(layer instanceof CostLayer)) {
        throw FifoCostStateError.invalidLayers();
      }
      if (
        !layer.articleId.equals(props.articleId) ||
        !layer.warehouseId.equals(props.warehouseId)
      ) {
        throw FifoCostStateError.scopeMismatch();
      }
      if (previousSequence !== undefined && layer.sequence <= previousSequence) {
        throw FifoCostStateError.unorderedLayers();
      }
      previousSequence = layer.sequence;
      if (seen.has(layer.entryId.value)) {
        throw FifoCostStateError.duplicateEntry(layer.entryId.value);
      }
      seen.add(layer.entryId.value);
      if (currency === undefined) {
        currency = layer.remainingCost.currency;
      } else if (!currency.equals(layer.remainingCost.currency)) {
        throw FifoCostStateError.currencyMismatch();
      }
      layers.push(layer);
    }
    return new FifoCostState(props.articleId, props.warehouseId, Object.freeze(layers));
  }

  receive(entry: CostEntry): FifoCostState {
    if (!(entry instanceof CostEntry)) {
      throw FifoCostStateError.invalidEntry();
    }
    if (!entry.articleId.equals(this.articleId) || !entry.warehouseId.equals(this.warehouseId)) {
      throw FifoCostStateError.scopeMismatch();
    }
    if (this.layers.some((layer) => layer.entryId.equals(entry.id))) {
      throw FifoCostStateError.duplicateEntry(entry.id.value);
    }
    const first = this.layers[0];
    if (
      first !== undefined &&
      !first.remainingCost.currency.equals(entry.functionalMoney.currency)
    ) {
      throw FifoCostStateError.currencyMismatch();
    }
    // Una entrada produce una capa; el id de capa se deriva del id de entrada para ser idempotente.
    const last = this.layers[this.layers.length - 1];
    const sequence = last === undefined ? 0 : last.sequence + 1;
    const layer = CostLayer.fromEntry(entry, CostLayerId.from(entry.id.value), sequence);
    return new FifoCostState(
      this.articleId,
      this.warehouseId,
      Object.freeze([...this.layers, layer]),
    );
  }

  receiveCostChunks(chunks: readonly CostLayerChunk[]): FifoCostState {
    if (!Array.isArray(chunks)) {
      throw FifoCostStateError.invalidChunks();
    }
    const last = this.layers[this.layers.length - 1];
    let sequence = last === undefined ? 0 : last.sequence + 1;
    const created: CostLayer[] = [];
    for (const chunk of chunks) {
      created.push(CostLayer.fromChunk(this.articleId, this.warehouseId, sequence, chunk));
      sequence += 1;
    }
    if (created.length === 0) {
      return this;
    }
    return FifoCostState.create({
      articleId: this.articleId,
      warehouseId: this.warehouseId,
      layers: [...this.layers, ...created],
    });
  }

  consumeQuantity(quantity: Quantity | unknown): FifoConsumeResult {
    if (!(quantity instanceof Quantity)) {
      throw FifoCostStateError.invalidQuantity();
    }
    const consumed = this.consumeWhere(
      quantity,
      () => true,
      () => FifoCostStateError.insufficientQuantity(),
    );
    return Object.freeze({
      state: new FifoCostState(this.articleId, this.warehouseId, consumed.layers),
      cost: consumed.cost,
      consumedLayers: consumed.consumedLayers,
    });
  }

  consumeFromEntry(
    targetEntryId: CostEntryId | unknown,
    quantity: Quantity | unknown,
  ): FifoConsumeResult {
    if (!(targetEntryId instanceof CostEntryId)) {
      throw FifoCostStateError.invalidEntryTarget();
    }
    if (!(quantity instanceof Quantity)) {
      throw FifoCostStateError.invalidQuantity();
    }
    const consumed = this.consumeWhere(
      quantity,
      (layer) => layer.entryId.equals(targetEntryId),
      () => FifoCostStateError.insufficientEntryQuantity(targetEntryId.value),
    );
    return Object.freeze({
      state: new FifoCostState(this.articleId, this.warehouseId, consumed.layers),
      cost: consumed.cost,
      consumedLayers: consumed.consumedLayers,
    });
  }

  issue(request: IssueCostRequest): FifoIssueResult {
    const parsed = CostOfSaleRecordRules.parseIssueRequest(request);
    const consumed = this.consumeWhere(
      parsed.quantity,
      () => true,
      () => FifoCostStateError.insufficientQuantity(),
    );
    const record = CostOfSaleRecord.create({
      id: parsed.id,
      articleId: this.articleId,
      warehouseId: this.warehouseId,
      source: parsed.source,
      quantity: parsed.quantity,
      cost: consumed.cost,
      method: "fifo",
      consumedLayers: consumed.consumedLayers,
      occurredAt: parsed.occurredAt,
      recordedAt: parsed.recordedAt,
    });
    const state = new FifoCostState(this.articleId, this.warehouseId, consumed.layers);
    return Object.freeze({ state, record });
  }

  private consumeWhere(
    quantity: Quantity,
    include: (layer: CostLayer) => boolean,
    insufficient: () => FifoCostStateError,
  ): {
    readonly layers: readonly CostLayer[];
    readonly cost: Money;
    readonly consumedLayers: readonly ConsumedCostLayer[];
  } {
    let available = ZERO;
    for (const layer of this.layers) {
      if (include(layer)) {
        available = available.add(layer.remainingQuantity);
      }
    }
    if (available.compare(quantity.value) < 0) {
      throw insufficient();
    }

    let remaining = quantity.value;
    const updatedLayers: CostLayer[] = [];
    const consumedLayers: ConsumedCostLayer[] = [];
    let totalCost: Money | undefined;
    for (const layer of this.layers) {
      if (
        !include(layer) ||
        remaining.compare(ZERO) <= 0 ||
        layer.remainingQuantity.compare(ZERO) <= 0
      ) {
        updatedLayers.push(layer);
        continue;
      }
      const take =
        remaining.compare(layer.remainingQuantity) <= 0 ? remaining : layer.remainingQuantity;
      const takeQuantity = Quantity.fromValue(take);
      const consumption = layer.consume(takeQuantity);
      updatedLayers.push(consumption.layer);
      consumedLayers.push(
        Object.freeze({
          layerId: layer.id,
          quantity: takeQuantity,
          cost: consumption.cost,
        }),
      );
      totalCost = totalCost === undefined ? consumption.cost : totalCost.add(consumption.cost);
      remaining = remaining.subtract(take);
    }
    if (remaining.compare(ZERO) !== 0 || totalCost === undefined) {
      throw insufficient();
    }
    return {
      layers: Object.freeze(updatedLayers),
      cost: totalCost,
      consumedLayers: Object.freeze(consumedLayers),
    };
  }

  applyAdjustment(adjustment: CostAdjustment): FifoCostState {
    if (!(adjustment instanceof CostAdjustment)) {
      throw CostAdjustmentError.invalidAdjustment();
    }
    if (
      !adjustment.articleId.equals(this.articleId) ||
      !adjustment.warehouseId.equals(this.warehouseId)
    ) {
      throw CostAdjustmentError.scopeMismatch();
    }
    const target = adjustment.targetEntryId;
    if (target === undefined) {
      throw CostAdjustmentError.targetRequired();
    }
    const index = this.layers.findIndex(
      (layer) => layer.entryId.equals(target) && layer.remainingQuantity.compare(ZERO) > 0,
    );
    const current = this.layers[index];
    if (index < 0 || current === undefined) {
      throw CostAdjustmentError.targetNotFound();
    }
    if (!adjustment.amount.currency.equals(current.remainingCost.currency)) {
      throw CostAdjustmentError.currencyMismatch();
    }
    const nextCost = current.remainingCost.add(adjustment.amount);
    if (nextCost.minorUnits < 0n) {
      throw CostAdjustmentError.negativeLayerCost();
    }
    const updated = current.withRemainingCost(nextCost);
    const layers = this.layers.map((layer, position) => (position === index ? updated : layer));
    return new FifoCostState(this.articleId, this.warehouseId, Object.freeze(layers));
  }
}
