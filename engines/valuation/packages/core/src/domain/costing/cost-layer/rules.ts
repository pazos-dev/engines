import type { Decimal, Money } from "@pazos-dev/money";
import { Decimal as DecimalValue, Money as MoneyValue } from "@pazos-dev/money";
import {
  ArticleId,
  CostEntryId,
  CostLayerId,
  InstantRules,
  Quantity,
  SourceReference,
  WarehouseId,
} from "../../shared/index.js";
import { CostLayerError } from "./errors.js";

const ZERO = DecimalValue.fromDecimal("0");

export interface AllocatedLayerCost {
  readonly consumed: Money;
  readonly remaining: Money;
}

/** Reglas de validacion y reparto exacto de una capa FIFO. */
export class CostLayerRules {
  private constructor() {}

  static requireId(value: unknown): CostLayerId {
    if (!(value instanceof CostLayerId)) {
      throw CostLayerError.invalidLayer("cost layer id must be a CostLayerId");
    }
    return value;
  }

  static requireEntryId(value: unknown): CostEntryId {
    if (!(value instanceof CostEntryId)) {
      throw CostLayerError.invalidLayer("cost layer entryId must be a CostEntryId");
    }
    return value;
  }

  static requireArticleId(value: unknown): ArticleId {
    if (!(value instanceof ArticleId)) {
      throw CostLayerError.invalidLayer("cost layer articleId must be an ArticleId");
    }
    return value;
  }

  static requireWarehouseId(value: unknown): WarehouseId {
    if (!(value instanceof WarehouseId)) {
      throw CostLayerError.invalidLayer("cost layer warehouseId must be a WarehouseId");
    }
    return value;
  }

  static requireSource(value: unknown): SourceReference {
    if (!(value instanceof SourceReference)) {
      throw CostLayerError.invalidLayer("cost layer source must be a SourceReference");
    }
    return value;
  }

  static requireQuantity(value: unknown): Quantity {
    if (!(value instanceof Quantity)) {
      throw CostLayerError.invalidQuantity();
    }
    return value;
  }

  static requireRemainingQuantity(value: unknown, original: Quantity): Decimal {
    if (!(value instanceof DecimalValue)) {
      throw CostLayerError.invalidRemainingQuantity();
    }
    if (value.compare(ZERO) < 0 || value.compare(original.value) > 0) {
      throw CostLayerError.invalidRemainingQuantity();
    }
    return value;
  }

  static requireRemainingCost(value: unknown): Money {
    if (!(value instanceof MoneyValue)) {
      throw CostLayerError.invalidCost();
    }
    if (value.minorUnits < 0n) {
      throw CostLayerError.negativeRemainingCost();
    }
    return value;
  }

  static requireConsistentBalance(remainingQuantity: Decimal, remainingCost: Money): void {
    if (remainingQuantity.compare(ZERO) === 0 && remainingCost.minorUnits !== 0n) {
      throw CostLayerError.inconsistentBalance();
    }
  }

  static requireSequence(value: unknown): number {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
      throw CostLayerError.invalidSequence();
    }
    return value;
  }

  static parseOccurredAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => CostLayerError.invalidOccurredAt());
  }

  static parseRecordedAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => CostLayerError.invalidRecordedAt());
  }

  /** Reparto con pesos decimales exactos; las sumas siempre reconciliaron con el total. */
  static allocateCost(
    total: Money,
    consumed: Decimal,
    remainingAfter: Decimal,
  ): AllocatedLayerCost {
    if (consumed.compare(ZERO) <= 0 || remainingAfter.compare(ZERO) <= 0) {
      throw CostLayerError.invalidRemainingQuantity();
    }
    const scale = Math.max(consumed.scale, remainingAfter.scale);
    const consumedWeight = consumed.coefficient * 10n ** BigInt(scale - consumed.scale);
    const remainingWeight =
      remainingAfter.coefficient * 10n ** BigInt(scale - remainingAfter.scale);
    const parts = total.allocate([consumedWeight, remainingWeight]);
    const first = parts[0];
    const second = parts[1];
    if (first === undefined || second === undefined) {
      throw CostLayerError.allocationFailed();
    }
    return Object.freeze({ consumed: first, remaining: second });
  }
}
