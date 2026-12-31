import type { Decimal, Money } from "@pazos-dev/money";
import { Decimal as DecimalValue, Money as MoneyValue } from "@pazos-dev/money";
import type {
  ArticleId,
  CostEntryId,
  CostLayerId,
  Quantity,
  SourceReference,
  WarehouseId,
} from "../../shared/index.js";
import { CostEntry } from "../cost-entry/index.js";
import { CostLayerError } from "./errors.js";
import { CostLayerRules } from "./rules.js";

const ZERO = DecimalValue.fromDecimal("0");

export interface CostLayerProps {
  readonly id: unknown;
  readonly entryId: unknown;
  readonly articleId: unknown;
  readonly warehouseId: unknown;
  readonly source: unknown;
  readonly quantity: unknown;
  readonly remainingQuantity: unknown;
  readonly remainingCost: unknown;
  readonly sequence: unknown;
  readonly occurredAt: unknown;
  readonly recordedAt: unknown;
}

export interface CostLayerConsumption {
  readonly layer: CostLayer;
  readonly cost: Money;
}

export interface CostLayerChunk {
  readonly id: CostLayerId;
  readonly entryId: CostEntryId;
  readonly quantity: Quantity;
  readonly cost: Money;
  readonly source: SourceReference;
  readonly occurredAt: Date;
  readonly recordedAt: Date;
}

/** Capa de costo FIFO inmutable por entrada; su consumo devuelve una capa nueva sin mutar la previa. */
export class CostLayer {
  readonly id: CostLayerId;
  readonly entryId: CostEntryId;
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
  readonly source: SourceReference;
  readonly quantity: Quantity;
  readonly remainingQuantity: Decimal;
  readonly remainingCost: Money;
  readonly sequence: number;
  readonly #occurredAt: Date;
  readonly #recordedAt: Date;

  private constructor(
    id: CostLayerId,
    entryId: CostEntryId,
    articleId: ArticleId,
    warehouseId: WarehouseId,
    source: SourceReference,
    quantity: Quantity,
    remainingQuantity: Decimal,
    remainingCost: Money,
    sequence: number,
    occurredAt: Date,
    recordedAt: Date,
  ) {
    this.id = id;
    this.entryId = entryId;
    this.articleId = articleId;
    this.warehouseId = warehouseId;
    this.source = source;
    this.quantity = quantity;
    this.remainingQuantity = remainingQuantity;
    this.remainingCost = remainingCost;
    this.sequence = sequence;
    this.#occurredAt = occurredAt;
    this.#recordedAt = recordedAt;
    Object.freeze(this);
  }

  static create(props: CostLayerProps): CostLayer {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw CostLayerError.invalidLayer();
    }
    const quantity = CostLayerRules.requireQuantity(props.quantity);
    const remainingQuantity = CostLayerRules.requireRemainingQuantity(
      props.remainingQuantity,
      quantity,
    );
    const remainingCost = CostLayerRules.requireRemainingCost(props.remainingCost);
    CostLayerRules.requireConsistentBalance(remainingQuantity, remainingCost);
    return new CostLayer(
      CostLayerRules.requireId(props.id),
      CostLayerRules.requireEntryId(props.entryId),
      CostLayerRules.requireArticleId(props.articleId),
      CostLayerRules.requireWarehouseId(props.warehouseId),
      CostLayerRules.requireSource(props.source),
      quantity,
      remainingQuantity,
      remainingCost,
      CostLayerRules.requireSequence(props.sequence),
      CostLayerRules.parseOccurredAt(props.occurredAt),
      CostLayerRules.parseRecordedAt(props.recordedAt),
    );
  }

  static fromEntry(entry: CostEntry, id: CostLayerId, sequence: number): CostLayer {
    if (!(entry instanceof CostEntry)) {
      throw CostLayerError.invalidLayer("cost layer requires a CostEntry");
    }
    return CostLayer.create({
      id,
      entryId: entry.id,
      articleId: entry.articleId,
      warehouseId: entry.warehouseId,
      source: entry.source,
      quantity: entry.quantity,
      remainingQuantity: entry.quantity.value,
      remainingCost: entry.functionalMoney,
      sequence,
      occurredAt: entry.occurredAt,
      recordedAt: entry.recordedAt,
    });
  }

  static fromChunk(
    articleId: ArticleId,
    warehouseId: WarehouseId,
    sequence: number,
    chunk: CostLayerChunk,
  ): CostLayer {
    if (typeof chunk !== "object" || chunk === null || Array.isArray(chunk)) {
      throw CostLayerError.invalidLayer("cost layer chunk is invalid");
    }
    const quantity = CostLayerRules.requireQuantity(chunk.quantity);
    return CostLayer.create({
      id: chunk.id,
      entryId: chunk.entryId,
      articleId,
      warehouseId,
      source: chunk.source,
      quantity,
      remainingQuantity: quantity.value,
      remainingCost: chunk.cost,
      sequence,
      occurredAt: chunk.occurredAt,
      recordedAt: chunk.recordedAt,
    });
  }

  consume(quantity: Quantity): CostLayerConsumption {
    const consumed = CostLayerRules.requireQuantity(quantity);
    const comparison = consumed.value.compare(this.remainingQuantity);
    if (comparison > 0) {
      throw CostLayerError.insufficientQuantity();
    }
    if (comparison === 0) {
      const zeroMoney = MoneyValue.fromMinorUnits(0n, this.remainingCost.currency);
      const layer = new CostLayer(
        this.id,
        this.entryId,
        this.articleId,
        this.warehouseId,
        this.source,
        this.quantity,
        ZERO,
        zeroMoney,
        this.sequence,
        new Date(this.#occurredAt.getTime()),
        new Date(this.#recordedAt.getTime()),
      );
      return Object.freeze({ layer, cost: this.remainingCost });
    }
    const after = this.remainingQuantity.subtract(consumed.value);
    const allocated = CostLayerRules.allocateCost(this.remainingCost, consumed.value, after);
    const layer = new CostLayer(
      this.id,
      this.entryId,
      this.articleId,
      this.warehouseId,
      this.source,
      this.quantity,
      after,
      allocated.remaining,
      this.sequence,
      new Date(this.#occurredAt.getTime()),
      new Date(this.#recordedAt.getTime()),
    );
    return Object.freeze({ layer, cost: allocated.consumed });
  }

  withRemainingCost(remainingCost: Money): CostLayer {
    return CostLayer.create({
      id: this.id,
      entryId: this.entryId,
      articleId: this.articleId,
      warehouseId: this.warehouseId,
      source: this.source,
      quantity: this.quantity,
      remainingQuantity: this.remainingQuantity,
      remainingCost,
      sequence: this.sequence,
      occurredAt: this.occurredAt,
      recordedAt: this.recordedAt,
    });
  }

  get occurredAt(): Date {
    return new Date(this.#occurredAt.getTime());
  }

  get recordedAt(): Date {
    return new Date(this.#recordedAt.getTime());
  }

  equals(other: CostLayer): boolean {
    return other instanceof CostLayer && this.id.equals(other.id);
  }
}
