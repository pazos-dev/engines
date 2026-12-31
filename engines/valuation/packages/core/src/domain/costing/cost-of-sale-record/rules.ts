import { Decimal, Money } from "@pazos-dev/money";
import {
  ArticleId,
  CostLayerId,
  CostOfSaleRecordId,
  InstantRules,
  Quantity,
  SourceReference,
  WarehouseId,
} from "../../shared/index.js";
import { CostMethodConfigRules } from "../cost-method/index.js";
import type { CostMethod } from "../cost-method/index.js";
import { CostOfSaleRecordError } from "./errors.js";

const ZERO_QUANTITY = Decimal.fromDecimal("0");

export interface IssueCostRequest {
  readonly id: CostOfSaleRecordId;
  readonly source: SourceReference;
  readonly quantity: Quantity;
  readonly occurredAt: Date | string;
  readonly recordedAt: Date | string;
}

export interface ParsedIssueCostRequest {
  readonly id: CostOfSaleRecordId;
  readonly source: SourceReference;
  readonly quantity: Quantity;
  readonly occurredAt: Date;
  readonly recordedAt: Date;
}

export interface ConsumedCostLayer {
  readonly layerId: CostLayerId;
  readonly quantity: Quantity;
  readonly cost: Money;
}

/** Reglas de validacion del costo de ventas, sus capas consumidas y la solicitud de salida. */
export class CostOfSaleRecordRules {
  private constructor() {}

  static parseIssueRequest(value: unknown): ParsedIssueCostRequest {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw CostOfSaleRecordError.invalidRequest();
    }
    const candidate = value as {
      readonly id?: unknown;
      readonly source?: unknown;
      readonly quantity?: unknown;
      readonly occurredAt?: unknown;
      readonly recordedAt?: unknown;
    };
    if (
      !(candidate.id instanceof CostOfSaleRecordId) ||
      !(candidate.source instanceof SourceReference) ||
      !(candidate.quantity instanceof Quantity)
    ) {
      throw CostOfSaleRecordError.invalidRequest();
    }
    return {
      id: candidate.id,
      source: candidate.source,
      quantity: candidate.quantity,
      occurredAt: InstantRules.parseInstant(candidate.occurredAt, () =>
        CostOfSaleRecordError.invalidOccurredAt(),
      ),
      recordedAt: InstantRules.parseInstant(candidate.recordedAt, () =>
        CostOfSaleRecordError.invalidRecordedAt(),
      ),
    };
  }

  static requireId(value: unknown): CostOfSaleRecordId {
    if (!(value instanceof CostOfSaleRecordId)) {
      throw CostOfSaleRecordError.invalidRecord(
        "cost of sale record id must be a CostOfSaleRecordId",
      );
    }
    return value;
  }

  static requireArticleId(value: unknown): ArticleId {
    if (!(value instanceof ArticleId)) {
      throw CostOfSaleRecordError.invalidRecord(
        "cost of sale record articleId must be an ArticleId",
      );
    }
    return value;
  }

  static requireWarehouseId(value: unknown): WarehouseId {
    if (!(value instanceof WarehouseId)) {
      throw CostOfSaleRecordError.invalidRecord(
        "cost of sale record warehouseId must be a WarehouseId",
      );
    }
    return value;
  }

  static requireSource(value: unknown): SourceReference {
    if (!(value instanceof SourceReference)) {
      throw CostOfSaleRecordError.invalidRecord(
        "cost of sale record source must be a SourceReference",
      );
    }
    return value;
  }

  static requireQuantity(value: unknown): Quantity {
    if (!(value instanceof Quantity)) {
      throw CostOfSaleRecordError.invalidQuantity();
    }
    return value;
  }

  static requireCost(value: unknown): Money {
    if (!(value instanceof Money)) {
      throw CostOfSaleRecordError.invalidCost();
    }
    if (value.minorUnits < 0n) {
      throw CostOfSaleRecordError.negativeCost();
    }
    return value;
  }

  static parseMethod(value: unknown): CostMethod {
    return CostMethodConfigRules.parseMethod(value);
  }

  static parseOccurredAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => CostOfSaleRecordError.invalidOccurredAt());
  }

  static parseRecordedAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => CostOfSaleRecordError.invalidRecordedAt());
  }

  static requireConsumedLayers(
    method: CostMethod,
    quantity: Quantity,
    cost: Money,
    value: unknown,
  ): readonly ConsumedCostLayer[] {
    const raw = value === undefined || value === null ? [] : value;
    if (!Array.isArray(raw)) {
      throw CostOfSaleRecordError.invalidConsumedLayers();
    }
    const layers: ConsumedCostLayer[] = [];
    let totalQuantity = ZERO_QUANTITY;
    let totalCost = Money.fromMinorUnits(0n, cost.currency);
    for (const item of raw) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) {
        throw CostOfSaleRecordError.invalidConsumedLayers();
      }
      const candidate = item as {
        readonly layerId?: unknown;
        readonly quantity?: unknown;
        readonly cost?: unknown;
      };
      if (
        !(candidate.layerId instanceof CostLayerId) ||
        !(candidate.quantity instanceof Quantity) ||
        !(candidate.cost instanceof Money) ||
        candidate.cost.minorUnits < 0n ||
        !candidate.cost.currency.equals(cost.currency)
      ) {
        throw CostOfSaleRecordError.invalidConsumedLayers();
      }
      const entry = Object.freeze({
        layerId: candidate.layerId,
        quantity: candidate.quantity,
        cost: candidate.cost,
      });
      layers.push(entry);
      totalQuantity = totalQuantity.add(entry.quantity.value);
      totalCost = totalCost.add(entry.cost);
    }
    if (method === "weighted-average" && layers.length > 0) {
      throw CostOfSaleRecordError.unexpectedWeightedAverageLayers();
    }
    if (method === "fifo" && layers.length === 0) {
      throw CostOfSaleRecordError.missingFifoConsumedLayers();
    }
    if (
      layers.length > 0 &&
      (totalQuantity.compare(quantity.value) !== 0 || !totalCost.equals(cost))
    ) {
      throw CostOfSaleRecordError.consumedLayersMismatch();
    }
    return Object.freeze(layers);
  }
}
