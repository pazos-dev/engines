import type { Money } from "@pazos-dev/money";
import type {
  ArticleId,
  CostEntryId,
  CostOutflowRecordId,
  Quantity,
  SourceReference,
  WarehouseId,
} from "../../shared/index.js";
import type { CostMethod } from "../cost-method/index.js";
import type { ConsumedCostLayer } from "../cost-of-sale-record/index.js";
import { CostOutflowRecordError } from "./errors.js";
import { CostOutflowRecordRules } from "./rules.js";
import type { CostOutflowPurpose } from "./rules.js";

export interface CostOutflowRecordProps {
  readonly id: unknown;
  readonly purpose: unknown;
  readonly articleId: unknown;
  readonly warehouseId: unknown;
  readonly source: unknown;
  readonly quantity: unknown;
  readonly cost: unknown;
  readonly method: unknown;
  readonly consumedLayers?: unknown;
  readonly targetEntryId?: unknown;
  readonly occurredAt: unknown;
  readonly recordedAt: unknown;
}

/** Salida de costo inmutable que no es venta (perdida, consumo de servicio o devolucion a proveedor). */
export class CostOutflowRecord {
  readonly id: CostOutflowRecordId;
  readonly purpose: CostOutflowPurpose;
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
  readonly source: SourceReference;
  readonly quantity: Quantity;
  readonly cost: Money;
  readonly method: CostMethod;
  readonly consumedLayers: readonly ConsumedCostLayer[];
  readonly targetEntryId?: CostEntryId;
  readonly #occurredAt: Date;
  readonly #recordedAt: Date;

  private constructor(
    id: CostOutflowRecordId,
    purpose: CostOutflowPurpose,
    articleId: ArticleId,
    warehouseId: WarehouseId,
    source: SourceReference,
    quantity: Quantity,
    cost: Money,
    method: CostMethod,
    consumedLayers: readonly ConsumedCostLayer[],
    targetEntryId: CostEntryId | undefined,
    occurredAt: Date,
    recordedAt: Date,
  ) {
    this.id = id;
    this.purpose = purpose;
    this.articleId = articleId;
    this.warehouseId = warehouseId;
    this.source = source;
    this.quantity = quantity;
    this.cost = cost;
    this.method = method;
    this.consumedLayers = consumedLayers;
    if (targetEntryId !== undefined) {
      this.targetEntryId = targetEntryId;
    }
    this.#occurredAt = occurredAt;
    this.#recordedAt = recordedAt;
    Object.freeze(this);
  }

  static create(props: CostOutflowRecordProps): CostOutflowRecord {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw CostOutflowRecordError.invalidRecord();
    }
    const purpose = CostOutflowRecordRules.parsePurpose(props.purpose);
    const quantity = CostOutflowRecordRules.requireQuantity(props.quantity);
    const cost = CostOutflowRecordRules.requireCost(props.cost);
    const method = CostOutflowRecordRules.parseMethod(props.method);
    const consumedLayers = CostOutflowRecordRules.requireConsumedLayers(
      method,
      quantity,
      cost,
      props.consumedLayers,
    );
    const targetEntryId = CostOutflowRecordRules.optionalTargetEntryId(
      purpose,
      props.targetEntryId,
    );
    return new CostOutflowRecord(
      CostOutflowRecordRules.requireId(props.id),
      purpose,
      CostOutflowRecordRules.requireArticleId(props.articleId),
      CostOutflowRecordRules.requireWarehouseId(props.warehouseId),
      CostOutflowRecordRules.requireSource(props.source),
      quantity,
      cost,
      method,
      consumedLayers,
      targetEntryId,
      CostOutflowRecordRules.parseOccurredAt(props.occurredAt),
      CostOutflowRecordRules.parseRecordedAt(props.recordedAt),
    );
  }

  get occurredAt(): Date {
    return new Date(this.#occurredAt.getTime());
  }

  get recordedAt(): Date {
    return new Date(this.#recordedAt.getTime());
  }

  equals(other: CostOutflowRecord): boolean {
    return other instanceof CostOutflowRecord && this.id.equals(other.id);
  }
}
