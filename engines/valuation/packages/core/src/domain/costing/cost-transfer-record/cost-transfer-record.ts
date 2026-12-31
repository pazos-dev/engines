import type { Money } from "@pazos-dev/money";
import type {
  ArticleId,
  CostTransferRecordId,
  Quantity,
  SourceReference,
  WarehouseId,
} from "../../shared/index.js";
import type { CostMethod } from "../cost-method/index.js";
import type { ConsumedCostLayer } from "../cost-of-sale-record/index.js";
import { CostTransferRecordError } from "./errors.js";
import { CostTransferRecordRules } from "./rules.js";

export interface CostTransferRecordProps {
  readonly id: unknown;
  readonly articleId: unknown;
  readonly originWarehouseId: unknown;
  readonly destinationWarehouseId: unknown;
  readonly source: unknown;
  readonly quantity: unknown;
  readonly cost: unknown;
  readonly originMethod: unknown;
  readonly destinationMethod: unknown;
  readonly consumedLayers?: unknown;
  readonly occurredAt: unknown;
  readonly recordedAt: unknown;
}

/** Transferencia inmutable de costo entre depositos, con los consumos del origen si es FIFO. */
export class CostTransferRecord {
  readonly id: CostTransferRecordId;
  readonly articleId: ArticleId;
  readonly originWarehouseId: WarehouseId;
  readonly destinationWarehouseId: WarehouseId;
  readonly source: SourceReference;
  readonly quantity: Quantity;
  readonly cost: Money;
  readonly originMethod: CostMethod;
  readonly destinationMethod: CostMethod;
  readonly consumedLayers: readonly ConsumedCostLayer[];
  readonly #occurredAt: Date;
  readonly #recordedAt: Date;

  private constructor(
    id: CostTransferRecordId,
    articleId: ArticleId,
    originWarehouseId: WarehouseId,
    destinationWarehouseId: WarehouseId,
    source: SourceReference,
    quantity: Quantity,
    cost: Money,
    originMethod: CostMethod,
    destinationMethod: CostMethod,
    consumedLayers: readonly ConsumedCostLayer[],
    occurredAt: Date,
    recordedAt: Date,
  ) {
    this.id = id;
    this.articleId = articleId;
    this.originWarehouseId = originWarehouseId;
    this.destinationWarehouseId = destinationWarehouseId;
    this.source = source;
    this.quantity = quantity;
    this.cost = cost;
    this.originMethod = originMethod;
    this.destinationMethod = destinationMethod;
    this.consumedLayers = consumedLayers;
    this.#occurredAt = occurredAt;
    this.#recordedAt = recordedAt;
    Object.freeze(this);
  }

  static create(props: CostTransferRecordProps): CostTransferRecord {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw CostTransferRecordError.invalidRecord();
    }
    const { originWarehouseId, destinationWarehouseId } =
      CostTransferRecordRules.requireDistinctWarehouses(
        props.originWarehouseId,
        props.destinationWarehouseId,
      );
    const quantity = CostTransferRecordRules.requireQuantity(props.quantity);
    const cost = CostTransferRecordRules.requireCost(props.cost);
    const originMethod = CostTransferRecordRules.parseMethod(props.originMethod);
    const destinationMethod = CostTransferRecordRules.parseMethod(props.destinationMethod);
    const consumedLayers = CostTransferRecordRules.requireConsumedLayers(
      originMethod,
      quantity,
      cost,
      props.consumedLayers,
    );
    return new CostTransferRecord(
      CostTransferRecordRules.requireId(props.id),
      CostTransferRecordRules.requireArticleId(props.articleId),
      originWarehouseId,
      destinationWarehouseId,
      CostTransferRecordRules.requireSource(props.source),
      quantity,
      cost,
      originMethod,
      destinationMethod,
      consumedLayers,
      CostTransferRecordRules.parseOccurredAt(props.occurredAt),
      CostTransferRecordRules.parseRecordedAt(props.recordedAt),
    );
  }

  get occurredAt(): Date {
    return new Date(this.#occurredAt.getTime());
  }

  get recordedAt(): Date {
    return new Date(this.#recordedAt.getTime());
  }

  equals(other: CostTransferRecord): boolean {
    return other instanceof CostTransferRecord && this.id.equals(other.id);
  }
}
