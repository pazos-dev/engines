import { Decimal, Money } from "@pazos-dev/money";
import {
  ArticleId,
  CostEntryId,
  CostLayerId,
  CostOutflowRecordId,
  InstantRules,
  Quantity,
  SourceReference,
  WarehouseId,
} from "../../shared/index.js";
import { CostMethodConfigRules } from "../cost-method/index.js";
import type { CostMethod } from "../cost-method/index.js";
import type { ConsumedCostLayer } from "../cost-of-sale-record/index.js";
import { CostOutflowRecordError } from "./errors.js";

export const COST_OUTFLOW_PURPOSES = Object.freeze([
  "loss",
  "service-consumption",
  "purchase-return",
] as const);

export type CostOutflowPurpose = (typeof COST_OUTFLOW_PURPOSES)[number];

const ZERO_QUANTITY = Decimal.fromDecimal("0");

/** Reglas de validacion del registro de salida de costo distinta de venta. */
export class CostOutflowRecordRules {
  private constructor() {}

  static parsePurpose(value: unknown): CostOutflowPurpose {
    if (value === "loss" || value === "service-consumption" || value === "purchase-return") {
      return value;
    }
    throw CostOutflowRecordError.invalidPurpose();
  }

  static requireId(value: unknown): CostOutflowRecordId {
    if (!(value instanceof CostOutflowRecordId)) {
      throw CostOutflowRecordError.invalidRecord(
        "cost outflow record id must be a CostOutflowRecordId",
      );
    }
    return value;
  }

  static requireArticleId(value: unknown): ArticleId {
    if (!(value instanceof ArticleId)) {
      throw CostOutflowRecordError.invalidRecord(
        "cost outflow record articleId must be an ArticleId",
      );
    }
    return value;
  }

  static requireWarehouseId(value: unknown): WarehouseId {
    if (!(value instanceof WarehouseId)) {
      throw CostOutflowRecordError.invalidRecord(
        "cost outflow record warehouseId must be a WarehouseId",
      );
    }
    return value;
  }

  static requireSource(value: unknown): SourceReference {
    if (!(value instanceof SourceReference)) {
      throw CostOutflowRecordError.invalidRecord(
        "cost outflow record source must be a SourceReference",
      );
    }
    return value;
  }

  static requireQuantity(value: unknown): Quantity {
    if (!(value instanceof Quantity)) {
      throw CostOutflowRecordError.invalidQuantity();
    }
    return value;
  }

  static requireCost(value: unknown): Money {
    if (!(value instanceof Money)) {
      throw CostOutflowRecordError.invalidCost();
    }
    if (value.minorUnits < 0n) {
      throw CostOutflowRecordError.negativeCost();
    }
    return value;
  }

  static parseMethod(value: unknown): CostMethod {
    return CostMethodConfigRules.parseMethod(value);
  }

  static optionalTargetEntryId(
    purpose: CostOutflowPurpose,
    value: unknown,
  ): CostEntryId | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }
    if (!(value instanceof CostEntryId)) {
      throw CostOutflowRecordError.invalidTarget();
    }
    if (purpose !== "purchase-return") {
      throw CostOutflowRecordError.unexpectedTarget();
    }
    return value;
  }

  static parseOccurredAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => CostOutflowRecordError.invalidOccurredAt());
  }

  static parseRecordedAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => CostOutflowRecordError.invalidRecordedAt());
  }

  static requireConsumedLayers(
    method: CostMethod,
    quantity: Quantity,
    cost: Money,
    value: unknown,
  ): readonly ConsumedCostLayer[] {
    const raw = value === undefined || value === null ? [] : value;
    if (!Array.isArray(raw)) {
      throw CostOutflowRecordError.invalidConsumedLayers();
    }
    const layers: ConsumedCostLayer[] = [];
    let totalQuantity = ZERO_QUANTITY;
    let totalCost = Money.fromMinorUnits(0n, cost.currency);
    for (const item of raw) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) {
        throw CostOutflowRecordError.invalidConsumedLayers();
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
        throw CostOutflowRecordError.invalidConsumedLayers();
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
      throw CostOutflowRecordError.unexpectedWeightedAverageLayers();
    }
    if (method === "fifo" && layers.length === 0) {
      throw CostOutflowRecordError.missingFifoConsumedLayers();
    }
    if (
      layers.length > 0 &&
      (totalQuantity.compare(quantity.value) !== 0 || !totalCost.equals(cost))
    ) {
      throw CostOutflowRecordError.consumedLayersMismatch();
    }
    return Object.freeze(layers);
  }
}
