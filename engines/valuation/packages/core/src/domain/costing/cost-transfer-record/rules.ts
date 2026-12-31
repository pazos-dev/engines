import { Decimal, Money } from "@pazos-dev/money";
import {
  ArticleId,
  CostLayerId,
  CostTransferRecordId,
  InstantRules,
  Quantity,
  SourceReference,
  WarehouseId,
} from "../../shared/index.js";
import { CostMethodConfigRules } from "../cost-method/index.js";
import type { CostMethod } from "../cost-method/index.js";
import type { ConsumedCostLayer } from "../cost-of-sale-record/index.js";
import { CostTransferRecordError } from "./errors.js";

const ZERO_QUANTITY = Decimal.fromDecimal("0");

/** Reglas de validacion del registro de transferencia de costo entre depositos. */
export class CostTransferRecordRules {
  private constructor() {}

  static requireId(value: unknown): CostTransferRecordId {
    if (!(value instanceof CostTransferRecordId)) {
      throw CostTransferRecordError.invalidRecord(
        "cost transfer record id must be a CostTransferRecordId",
      );
    }
    return value;
  }

  static requireArticleId(value: unknown): ArticleId {
    if (!(value instanceof ArticleId)) {
      throw CostTransferRecordError.invalidRecord(
        "cost transfer record articleId must be an ArticleId",
      );
    }
    return value;
  }

  static requireWarehouseId(value: unknown, field: string): WarehouseId {
    if (!(value instanceof WarehouseId)) {
      throw CostTransferRecordError.invalidRecord(`${field} must be a WarehouseId`);
    }
    return value;
  }

  static requireDistinctWarehouses(
    origin: unknown,
    destination: unknown,
  ): { readonly originWarehouseId: WarehouseId; readonly destinationWarehouseId: WarehouseId } {
    const originWarehouseId = CostTransferRecordRules.requireWarehouseId(
      origin,
      "cost transfer originWarehouseId",
    );
    const destinationWarehouseId = CostTransferRecordRules.requireWarehouseId(
      destination,
      "cost transfer destinationWarehouseId",
    );
    if (originWarehouseId.equals(destinationWarehouseId)) {
      throw CostTransferRecordError.sameWarehouse();
    }
    return { originWarehouseId, destinationWarehouseId };
  }

  static requireSource(value: unknown): SourceReference {
    if (!(value instanceof SourceReference)) {
      throw CostTransferRecordError.invalidRecord(
        "cost transfer record source must be a SourceReference",
      );
    }
    return value;
  }

  static requireQuantity(value: unknown): Quantity {
    if (!(value instanceof Quantity)) {
      throw CostTransferRecordError.invalidQuantity();
    }
    return value;
  }

  static requireCost(value: unknown): Money {
    if (!(value instanceof Money)) {
      throw CostTransferRecordError.invalidCost();
    }
    if (value.minorUnits < 0n) {
      throw CostTransferRecordError.negativeCost();
    }
    return value;
  }

  static parseMethod(value: unknown): CostMethod {
    return CostMethodConfigRules.parseMethod(value);
  }

  static parseOccurredAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => CostTransferRecordError.invalidOccurredAt());
  }

  static parseRecordedAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => CostTransferRecordError.invalidRecordedAt());
  }

  static requireConsumedLayers(
    originMethod: CostMethod,
    quantity: Quantity,
    cost: Money,
    value: unknown,
  ): readonly ConsumedCostLayer[] {
    const raw = value === undefined || value === null ? [] : value;
    if (!Array.isArray(raw)) {
      throw CostTransferRecordError.invalidConsumedLayers();
    }
    const layers: ConsumedCostLayer[] = [];
    let totalQuantity = ZERO_QUANTITY;
    let totalCost = Money.fromMinorUnits(0n, cost.currency);
    for (const item of raw) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) {
        throw CostTransferRecordError.invalidConsumedLayers();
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
        throw CostTransferRecordError.invalidConsumedLayers();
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
    if (originMethod === "weighted-average" && layers.length > 0) {
      throw CostTransferRecordError.unexpectedWeightedAverageLayers();
    }
    if (originMethod === "fifo" && layers.length === 0) {
      throw CostTransferRecordError.missingFifoConsumedLayers();
    }
    if (
      layers.length > 0 &&
      (totalQuantity.compare(quantity.value) !== 0 || !totalCost.equals(cost))
    ) {
      throw CostTransferRecordError.consumedLayersMismatch();
    }
    return Object.freeze(layers);
  }
}
