import type {
  ArticleId,
  CostOfSaleRecordId,
  Quantity,
  SourceReference,
  WarehouseId,
} from "../../shared/index.js";
import { CostOfSaleRecordError } from "./errors.js";
import { CostOfSaleRecordRules } from "./rules.js";
import type { ConsumedCostLayer } from "./rules.js";
import type { CostMethod } from "../cost-method/index.js";
import type { Money } from "@pazos-dev/money";

export interface CostOfSaleRecordProps {
  readonly id: unknown;
  readonly articleId: unknown;
  readonly warehouseId: unknown;
  readonly source: unknown;
  readonly quantity: unknown;
  readonly cost: unknown;
  readonly method: unknown;
  readonly consumedLayers?: unknown;
  readonly occurredAt: unknown;
  readonly recordedAt: unknown;
}

/** Costo de ventas inmutable de un movimiento de salida, con sus capas consumidas si es FIFO. */
export class CostOfSaleRecord {
  readonly id: CostOfSaleRecordId;
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
  readonly source: SourceReference;
  readonly quantity: Quantity;
  readonly cost: Money;
  readonly method: CostMethod;
  readonly consumedLayers: readonly ConsumedCostLayer[];
  readonly #occurredAt: Date;
  readonly #recordedAt: Date;

  private constructor(
    id: CostOfSaleRecordId,
    articleId: ArticleId,
    warehouseId: WarehouseId,
    source: SourceReference,
    quantity: Quantity,
    cost: Money,
    method: CostMethod,
    consumedLayers: readonly ConsumedCostLayer[],
    occurredAt: Date,
    recordedAt: Date,
  ) {
    this.id = id;
    this.articleId = articleId;
    this.warehouseId = warehouseId;
    this.source = source;
    this.quantity = quantity;
    this.cost = cost;
    this.method = method;
    this.consumedLayers = consumedLayers;
    this.#occurredAt = occurredAt;
    this.#recordedAt = recordedAt;
    Object.freeze(this);
  }

  static create(props: CostOfSaleRecordProps): CostOfSaleRecord {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw CostOfSaleRecordError.invalidRecord();
    }
    const quantity = CostOfSaleRecordRules.requireQuantity(props.quantity);
    const cost = CostOfSaleRecordRules.requireCost(props.cost);
    const method = CostOfSaleRecordRules.parseMethod(props.method);
    const consumedLayers = CostOfSaleRecordRules.requireConsumedLayers(
      method,
      quantity,
      cost,
      props.consumedLayers,
    );
    return new CostOfSaleRecord(
      CostOfSaleRecordRules.requireId(props.id),
      CostOfSaleRecordRules.requireArticleId(props.articleId),
      CostOfSaleRecordRules.requireWarehouseId(props.warehouseId),
      CostOfSaleRecordRules.requireSource(props.source),
      quantity,
      cost,
      method,
      consumedLayers,
      CostOfSaleRecordRules.parseOccurredAt(props.occurredAt),
      CostOfSaleRecordRules.parseRecordedAt(props.recordedAt),
    );
  }

  get occurredAt(): Date {
    return new Date(this.#occurredAt.getTime());
  }

  get recordedAt(): Date {
    return new Date(this.#recordedAt.getTime());
  }

  equals(other: CostOfSaleRecord): boolean {
    return other instanceof CostOfSaleRecord && this.id.equals(other.id);
  }
}
