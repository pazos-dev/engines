import {
  ArticleId,
  ClosedPeriod,
  ClosedPeriodId,
  CostAdjustment,
  CostAdjustmentId,
  CostEntry,
  CostEntryId,
  CostLayer,
  CostLayerId,
  CostMethodConfig,
  CostMethodConfigId,
  CostOfSaleRecord,
  CostOfSaleRecordId,
  CostOutflowRecord,
  CostOutflowRecordId,
  CostTransferRecord,
  CostTransferRecordId,
  FifoCostState,
  Quantity,
  SourceReference,
  WarehouseId,
  WeightedAverageState,
} from "@pazos-dev/valuation-core";
import type { CostState } from "@pazos-dev/valuation-core";

import {
  currencyFromRow,
  decodeDecimal,
  moneyFromRow,
  type AdjustmentRow,
  type ClosedPeriodRow,
  type ConsumptionRow,
  type CostEntryRow,
  type CostLayerRow,
  type CostOfSaleRow,
  type CostOutflowRow,
  type CostTransferRow,
  type MethodConfigRow,
  type WeightedStateRow,
} from "./costing-rows.js";
import { ValuationPostgresError } from "./errors.js";
import { moneyKernel } from "./money-kernel.js";

export function methodConfigFromRow(row: MethodConfigRow): CostMethodConfig {
  return CostMethodConfig.create({
    id: CostMethodConfigId.from(row.id),
    method: row.method,
    ...(row.warehouse_id === null ? {} : { warehouseId: WarehouseId.from(row.warehouse_id) }),
    recordedAt: row.recorded_at,
  });
}

export function closedPeriodFromRow(row: ClosedPeriodRow): ClosedPeriod {
  return ClosedPeriod.create({
    id: ClosedPeriodId.from(row.id),
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    closedAt: row.closed_at,
  });
}

export function weightedStateFromRow(row: WeightedStateRow): WeightedAverageState {
  return WeightedAverageState.create({
    articleId: ArticleId.from(row.article_id),
    warehouseId: WarehouseId.from(row.warehouse_id),
    quantity: decodeDecimal(row.quantity, "quantity"),
    totalCost: moneyFromRow(
      row.total_cost_minor_units,
      row.currency_code,
      row.currency_scale,
      "totalCost",
    ),
  });
}

export function costLayerFromRow(row: CostLayerRow): CostLayer {
  return CostLayer.create({
    id: CostLayerId.from(row.id),
    entryId: CostEntryId.from(row.entry_id),
    articleId: ArticleId.from(row.article_id),
    warehouseId: WarehouseId.from(row.warehouse_id),
    source: SourceReference.create({
      kind: row.source_kind,
      referenceId: row.source_reference_id,
    }),
    quantity: Quantity.fromDecimal(row.quantity),
    remainingQuantity: decodeDecimal(row.remaining_quantity, "remainingQuantity"),
    remainingCost: moneyFromRow(
      row.remaining_cost_minor_units,
      row.currency_code,
      row.currency_scale,
      "remainingCost",
    ),
    sequence: row.sequence,
    occurredAt: row.occurred_at,
    recordedAt: row.recorded_at,
  });
}

export function fifoStateFromRows(
  articleId: ArticleId,
  warehouseId: WarehouseId,
  rows: readonly CostLayerRow[],
): FifoCostState {
  return FifoCostState.create({
    articleId,
    warehouseId,
    layers: rows.map((row) => costLayerFromRow(row)),
  });
}

export function entryExchangeRateFromRow(row: CostEntryRow): unknown | undefined {
  if (row.exchange_rate_factor === null) {
    if (
      row.exchange_rate_from_code !== null ||
      row.exchange_rate_from_scale !== null ||
      row.exchange_rate_to_code !== null ||
      row.exchange_rate_to_scale !== null
    ) {
      throw ValuationPostgresError.invalidRow(
        "exchange rate columns must be all null when factor is null",
      );
    }
    return undefined;
  }
  if (
    row.exchange_rate_from_code === null ||
    row.exchange_rate_from_scale === null ||
    row.exchange_rate_to_code === null ||
    row.exchange_rate_to_scale === null
  ) {
    throw ValuationPostgresError.invalidRow("exchange rate columns are incomplete");
  }
  return moneyKernel.ExchangeRate.create({
    from: currencyFromRow(row.exchange_rate_from_code, row.exchange_rate_from_scale),
    to: currencyFromRow(row.exchange_rate_to_code, row.exchange_rate_to_scale),
    factor: decodeDecimal(row.exchange_rate_factor, "exchangeRateFactor"),
  });
}

export function entryFromRow(row: CostEntryRow): CostEntry {
  const exchangeRate = entryExchangeRateFromRow(row);
  return CostEntry.create({
    id: CostEntryId.from(row.id),
    articleId: ArticleId.from(row.article_id),
    warehouseId: WarehouseId.from(row.warehouse_id),
    source: SourceReference.create({
      kind: row.source_kind,
      referenceId: row.source_reference_id,
    }),
    quantity: Quantity.fromDecimal(row.quantity),
    documentMoney: moneyFromRow(
      row.document_minor_units,
      row.document_currency_code,
      row.document_currency_scale,
      "documentMoney",
    ),
    functionalCurrency: currencyFromRow(
      row.functional_currency_code,
      row.functional_currency_scale,
    ),
    ...(exchangeRate === undefined ? {} : { exchangeRate }),
    occurredAt: row.occurred_at,
    recordedAt: row.recorded_at,
  });
}

export function saleFromRow(
  row: CostOfSaleRow,
  consumptions: readonly ConsumptionRow[],
): CostOfSaleRecord {
  return CostOfSaleRecord.create({
    id: CostOfSaleRecordId.from(row.id),
    articleId: ArticleId.from(row.article_id),
    warehouseId: WarehouseId.from(row.warehouse_id),
    source: SourceReference.create({
      kind: row.source_kind,
      referenceId: row.source_reference_id,
    }),
    quantity: Quantity.fromDecimal(row.quantity),
    cost: moneyFromRow(row.cost_minor_units, row.currency_code, row.currency_scale, "cost"),
    method: row.method,
    consumedLayers: consumptions.map((consumption) => ({
      layerId: CostLayerId.from(consumption.layer_id),
      quantity: Quantity.fromDecimal(consumption.quantity),
      cost: moneyFromRow(
        consumption.cost_minor_units,
        consumption.currency_code,
        consumption.currency_scale,
        "consumedLayerCost",
      ),
    })),
    occurredAt: row.occurred_at,
    recordedAt: row.recorded_at,
  });
}

export function outflowFromRow(
  row: CostOutflowRow,
  consumptions: readonly ConsumptionRow[],
): CostOutflowRecord {
  return CostOutflowRecord.create({
    id: CostOutflowRecordId.from(row.id),
    purpose: row.purpose,
    articleId: ArticleId.from(row.article_id),
    warehouseId: WarehouseId.from(row.warehouse_id),
    source: SourceReference.create({
      kind: row.source_kind,
      referenceId: row.source_reference_id,
    }),
    quantity: Quantity.fromDecimal(row.quantity),
    cost: moneyFromRow(row.cost_minor_units, row.currency_code, row.currency_scale, "cost"),
    method: row.method,
    consumedLayers: consumptions.map((consumption) => ({
      layerId: CostLayerId.from(consumption.layer_id),
      quantity: Quantity.fromDecimal(consumption.quantity),
      cost: moneyFromRow(
        consumption.cost_minor_units,
        consumption.currency_code,
        consumption.currency_scale,
        "consumedLayerCost",
      ),
    })),
    ...(row.target_entry_id === null
      ? {}
      : { targetEntryId: CostEntryId.from(row.target_entry_id) }),
    occurredAt: row.occurred_at,
    recordedAt: row.recorded_at,
  });
}

export function transferFromRow(
  row: CostTransferRow,
  consumptions: readonly ConsumptionRow[],
): CostTransferRecord {
  return CostTransferRecord.create({
    id: CostTransferRecordId.from(row.id),
    articleId: ArticleId.from(row.article_id),
    originWarehouseId: WarehouseId.from(row.origin_warehouse_id),
    destinationWarehouseId: WarehouseId.from(row.destination_warehouse_id),
    source: SourceReference.create({
      kind: row.source_kind,
      referenceId: row.source_reference_id,
    }),
    quantity: Quantity.fromDecimal(row.quantity),
    cost: moneyFromRow(row.cost_minor_units, row.currency_code, row.currency_scale, "cost"),
    originMethod: row.origin_method,
    destinationMethod: row.destination_method,
    consumedLayers: consumptions.map((consumption) => ({
      layerId: CostLayerId.from(consumption.layer_id),
      quantity: Quantity.fromDecimal(consumption.quantity),
      cost: moneyFromRow(
        consumption.cost_minor_units,
        consumption.currency_code,
        consumption.currency_scale,
        "consumedLayerCost",
      ),
    })),
    occurredAt: row.occurred_at,
    recordedAt: row.recorded_at,
  });
}

export function adjustmentFromRow(row: AdjustmentRow): CostAdjustment {
  return CostAdjustment.create({
    id: CostAdjustmentId.from(row.id),
    articleId: ArticleId.from(row.article_id),
    warehouseId: WarehouseId.from(row.warehouse_id),
    source: SourceReference.create({
      kind: row.source_kind,
      referenceId: row.source_reference_id,
    }),
    ...(row.target_entry_id === null
      ? {}
      : { targetEntryId: CostEntryId.from(row.target_entry_id) }),
    amount: moneyFromRow(row.amount_minor_units, row.currency_code, row.currency_scale, "amount"),
    reason: row.reason,
    occurredAt: row.occurred_at,
    recordedAt: row.recorded_at,
  });
}

export function isWeightedAverageState(state: CostState): state is WeightedAverageState {
  return state instanceof WeightedAverageState;
}

export function isFifoCostState(state: CostState): state is FifoCostState {
  return state instanceof FifoCostState;
}
