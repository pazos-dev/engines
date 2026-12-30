import { Money } from "@pazos-dev/money";
import {
  ArticleId,
  CostAdjustmentId,
  CostEntryId,
  InstantRules,
  SourceReference,
  TextRules,
  WarehouseId,
} from "../../shared/index.js";
import { CostAdjustmentError } from "./errors.js";

export interface CostAdjustmentProps {
  readonly id: unknown;
  readonly articleId: unknown;
  readonly warehouseId: unknown;
  readonly source: unknown;
  readonly targetEntryId?: unknown;
  readonly amount: unknown;
  readonly reason: unknown;
  readonly occurredAt: unknown;
  readonly recordedAt: unknown;
}

/**
 * Ajuste de costo append-only con motivo y fecha. Nunca edita un costo registrado:
 * el estado lo aplica como evento nuevo y el periodo cerrado se valida con la regla.
 * El source es la identidad durable del hecho de negocio: un replay tras purgar la
 * idempotencia no debe crear un segundo ajuste.
 */
export class CostAdjustment {
  readonly id: CostAdjustmentId;
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
  readonly source: SourceReference;
  readonly targetEntryId?: CostEntryId;
  readonly amount: Money;
  readonly reason: string;
  readonly #occurredAt: Date;
  readonly #recordedAt: Date;

  private constructor(
    id: CostAdjustmentId,
    articleId: ArticleId,
    warehouseId: WarehouseId,
    source: SourceReference,
    targetEntryId: CostEntryId | undefined,
    amount: Money,
    reason: string,
    occurredAt: Date,
    recordedAt: Date,
  ) {
    this.id = id;
    this.articleId = articleId;
    this.warehouseId = warehouseId;
    this.source = source;
    if (targetEntryId !== undefined) {
      this.targetEntryId = targetEntryId;
    }
    this.amount = amount;
    this.reason = reason;
    this.#occurredAt = occurredAt;
    this.#recordedAt = recordedAt;
    Object.freeze(this);
  }

  static create(props: CostAdjustmentProps): CostAdjustment {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw CostAdjustmentError.invalidAdjustment();
    }
    if (!(props.id instanceof CostAdjustmentId)) {
      throw CostAdjustmentError.invalidAdjustment("cost adjustment id must be a CostAdjustmentId");
    }
    if (!(props.articleId instanceof ArticleId)) {
      throw CostAdjustmentError.invalidAdjustment("cost adjustment articleId must be an ArticleId");
    }
    if (!(props.warehouseId instanceof WarehouseId)) {
      throw CostAdjustmentError.invalidAdjustment(
        "cost adjustment warehouseId must be a WarehouseId",
      );
    }
    if (!(props.source instanceof SourceReference)) {
      throw CostAdjustmentError.invalidSource();
    }
    let targetEntryId: CostEntryId | undefined;
    if (props.targetEntryId !== undefined && props.targetEntryId !== null) {
      if (!(props.targetEntryId instanceof CostEntryId)) {
        throw CostAdjustmentError.invalidTarget();
      }
      targetEntryId = props.targetEntryId;
    }
    if (!(props.amount instanceof Money)) {
      throw CostAdjustmentError.invalidAmount();
    }
    if (props.amount.minorUnits === 0n) {
      throw CostAdjustmentError.zeroAmount();
    }
    if (!TextRules.isNonEmptyText(props.reason)) {
      throw CostAdjustmentError.invalidReason();
    }
    const occurredAt = InstantRules.parseInstant(props.occurredAt, () =>
      CostAdjustmentError.invalidOccurredAt(),
    );
    const recordedAt = InstantRules.parseInstant(props.recordedAt, () =>
      CostAdjustmentError.invalidRecordedAt(),
    );
    return new CostAdjustment(
      props.id,
      props.articleId,
      props.warehouseId,
      props.source,
      targetEntryId,
      props.amount,
      props.reason,
      occurredAt,
      recordedAt,
    );
  }

  get occurredAt(): Date {
    return new Date(this.#occurredAt.getTime());
  }

  get recordedAt(): Date {
    return new Date(this.#recordedAt.getTime());
  }

  equals(other: CostAdjustment): boolean {
    return other instanceof CostAdjustment && this.id.equals(other.id);
  }
}
