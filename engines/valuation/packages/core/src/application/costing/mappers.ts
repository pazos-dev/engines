import { Currency, Decimal, ExchangeRate, Money } from "@pazos-dev/money";
import type { CurrencyJSON, ExchangeRateJSON, MoneyJSON } from "@pazos-dev/money";
import {
  ArticleId,
  CostAdjustment,
  CostAdjustmentError,
  CostAdjustmentId,
  CostEntry,
  CostEntryId,
  CostLayerId,
  CostOfSaleRecord,
  CostOfSaleRecordId,
  CostOutflowRecord,
  CostOutflowRecordError,
  CostOutflowRecordId,
  CostTransferRecord,
  CostTransferRecordError,
  CostTransferRecordId,
  Quantity,
  SourceReference,
  WarehouseId,
} from "../../domain/index.js";
import type {
  ClosedPeriod,
  ConsumedCostLayer,
  CostLayer,
  CostMethodConfig,
} from "../../domain/index.js";
import type {
  ClosedPeriodDto,
  ConsumedCostLayerDto,
  CostAdjustmentDto,
  CostEntryDto,
  CostLayerDto,
  CostMethodConfigDto,
  CostOfSaleRecordDto,
  CostOutflowRecordDto,
  CostTransferRecordDto,
  SourceReferenceDto,
} from "./dto.js";

export function freezeCurrencyDto(value: CurrencyJSON): CurrencyJSON {
  return Object.freeze({ code: value.code, scale: value.scale });
}

export function freezeMoneyDto(value: MoneyJSON): MoneyJSON {
  return Object.freeze({
    minorUnits: value.minorUnits,
    currency: freezeCurrencyDto(value.currency),
  });
}

export function freezeExchangeRateDto(value: ExchangeRateJSON): ExchangeRateJSON {
  return Object.freeze({
    from: freezeCurrencyDto(value.from),
    to: freezeCurrencyDto(value.to),
    factor: value.factor,
  });
}

export function sourceReferenceFromDto(value: unknown): SourceReference {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return SourceReference.create({ kind: undefined, referenceId: undefined });
  }
  const candidate = value as { readonly kind?: unknown; readonly referenceId?: unknown };
  return SourceReference.create({
    kind: candidate.kind,
    referenceId: candidate.referenceId,
  });
}

export function sourceReferenceToDto(source: SourceReference): SourceReferenceDto {
  return Object.freeze({ kind: source.kind, referenceId: source.referenceId });
}

export function moneyFromDto(value: unknown): Money {
  return Money.fromJSON(value);
}

export function exchangeRateFromDto(value: ExchangeRateJSON): ExchangeRate {
  const candidate = value as unknown as {
    readonly from?: unknown;
    readonly to?: unknown;
    readonly factor?: unknown;
  };
  const factor = typeof candidate.factor === "string" ? candidate.factor : String(candidate.factor);
  return ExchangeRate.create({
    from: Currency.fromJSON(candidate.from),
    to: Currency.fromJSON(candidate.to),
    factor: Decimal.fromDecimal(factor),
  });
}

export function closedPeriodToDto(period: ClosedPeriod): ClosedPeriodDto {
  return Object.freeze({
    id: period.id.value,
    startsAt: period.startsAt.toISOString(),
    endsAt: period.endsAt.toISOString(),
    closedAt: period.closedAt.toISOString(),
  });
}

export function costMethodConfigToDto(config: CostMethodConfig): CostMethodConfigDto {
  return Object.freeze({
    id: config.id.value,
    method: config.method,
    warehouseId: config.warehouseId === undefined ? null : config.warehouseId.value,
    recordedAt: config.recordedAt.toISOString(),
  });
}

export function costEntryToDto(entry: CostEntry): CostEntryDto {
  return Object.freeze({
    id: entry.id.value,
    articleId: entry.articleId.value,
    warehouseId: entry.warehouseId.value,
    source: sourceReferenceToDto(entry.source),
    quantity: entry.quantity.toDecimal(),
    documentMoney: freezeMoneyDto(entry.documentMoney.toJSON()),
    exchangeRate:
      entry.exchangeRate === undefined ? null : freezeExchangeRateDto(entry.exchangeRate.toJSON()),
    functionalMoney: freezeMoneyDto(entry.functionalMoney.toJSON()),
    unitCost: entry.unitCost.toDecimal(),
    occurredAt: entry.occurredAt.toISOString(),
    recordedAt: entry.recordedAt.toISOString(),
  });
}

export function costEntryFromDto(value: unknown): CostEntry {
  const dto = value as CostEntryDto;
  const functionalMoney = Money.fromJSON(dto.functionalMoney);
  const exchangeRate =
    dto.exchangeRate === null || dto.exchangeRate === undefined
      ? undefined
      : exchangeRateFromDto(dto.exchangeRate);
  return CostEntry.create({
    id: CostEntryId.from(dto.id),
    articleId: ArticleId.from(dto.articleId),
    warehouseId: WarehouseId.from(dto.warehouseId),
    source: sourceReferenceFromDto(dto.source),
    quantity: Quantity.fromDecimal(dto.quantity),
    documentMoney: Money.fromJSON(dto.documentMoney),
    functionalCurrency: functionalMoney.currency,
    ...(exchangeRate === undefined ? {} : { exchangeRate }),
    occurredAt: dto.occurredAt,
    recordedAt: dto.recordedAt,
  });
}

export function costOfSaleRecordToDto(record: CostOfSaleRecord): CostOfSaleRecordDto {
  return Object.freeze({
    id: record.id.value,
    articleId: record.articleId.value,
    warehouseId: record.warehouseId.value,
    source: sourceReferenceToDto(record.source),
    quantity: record.quantity.toDecimal(),
    cost: freezeMoneyDto(record.cost.toJSON()),
    method: record.method,
    consumedLayers: Object.freeze(record.consumedLayers.map((layer) => consumedLayerToDto(layer))),
    occurredAt: record.occurredAt.toISOString(),
    recordedAt: record.recordedAt.toISOString(),
  });
}

function consumedLayerToDto(layer: ConsumedCostLayer): ConsumedCostLayerDto {
  return Object.freeze({
    layerId: layer.layerId.value,
    quantity: layer.quantity.toDecimal(),
    cost: freezeMoneyDto(layer.cost.toJSON()),
  });
}

function consumedLayerFromDto(layer: ConsumedCostLayerDto): ConsumedCostLayer {
  return {
    layerId: CostLayerId.from(layer.layerId),
    quantity: Quantity.fromDecimal(layer.quantity),
    cost: Money.fromJSON(layer.cost),
  };
}

export function costOutflowRecordToDto(record: CostOutflowRecord): CostOutflowRecordDto {
  return Object.freeze({
    id: record.id.value,
    purpose: record.purpose,
    articleId: record.articleId.value,
    warehouseId: record.warehouseId.value,
    source: sourceReferenceToDto(record.source),
    quantity: record.quantity.toDecimal(),
    cost: freezeMoneyDto(record.cost.toJSON()),
    method: record.method,
    consumedLayers: Object.freeze(record.consumedLayers.map((layer) => consumedLayerToDto(layer))),
    targetEntryId: record.targetEntryId === undefined ? null : record.targetEntryId.value,
    occurredAt: record.occurredAt.toISOString(),
    recordedAt: record.recordedAt.toISOString(),
  });
}

export function costOutflowRecordFromDto(value: unknown): CostOutflowRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw CostOutflowRecordError.invalidRecord();
  }
  const dto = value as CostOutflowRecordDto;
  const consumedLayers = Array.isArray(dto.consumedLayers)
    ? dto.consumedLayers.map((layer) => consumedLayerFromDto(layer))
    : [];
  return CostOutflowRecord.create({
    id: CostOutflowRecordId.from(dto.id),
    purpose: dto.purpose,
    articleId: ArticleId.from(dto.articleId),
    warehouseId: WarehouseId.from(dto.warehouseId),
    source: sourceReferenceFromDto(dto.source),
    quantity: Quantity.fromDecimal(dto.quantity),
    cost: Money.fromJSON(dto.cost),
    method: dto.method,
    consumedLayers,
    ...(dto.targetEntryId === null || dto.targetEntryId === undefined
      ? {}
      : { targetEntryId: CostEntryId.from(dto.targetEntryId) }),
    occurredAt: dto.occurredAt,
    recordedAt: dto.recordedAt,
  });
}

export function costTransferRecordToDto(record: CostTransferRecord): CostTransferRecordDto {
  return Object.freeze({
    id: record.id.value,
    articleId: record.articleId.value,
    originWarehouseId: record.originWarehouseId.value,
    destinationWarehouseId: record.destinationWarehouseId.value,
    source: sourceReferenceToDto(record.source),
    quantity: record.quantity.toDecimal(),
    cost: freezeMoneyDto(record.cost.toJSON()),
    originMethod: record.originMethod,
    destinationMethod: record.destinationMethod,
    consumedLayers: Object.freeze(record.consumedLayers.map((layer) => consumedLayerToDto(layer))),
    occurredAt: record.occurredAt.toISOString(),
    recordedAt: record.recordedAt.toISOString(),
  });
}

export function costTransferRecordFromDto(value: unknown): CostTransferRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw CostTransferRecordError.invalidRecord();
  }
  const dto = value as CostTransferRecordDto;
  const consumedLayers = Array.isArray(dto.consumedLayers)
    ? dto.consumedLayers.map((layer) => consumedLayerFromDto(layer))
    : [];
  return CostTransferRecord.create({
    id: CostTransferRecordId.from(dto.id),
    articleId: ArticleId.from(dto.articleId),
    originWarehouseId: WarehouseId.from(dto.originWarehouseId),
    destinationWarehouseId: WarehouseId.from(dto.destinationWarehouseId),
    source: sourceReferenceFromDto(dto.source),
    quantity: Quantity.fromDecimal(dto.quantity),
    cost: Money.fromJSON(dto.cost),
    originMethod: dto.originMethod,
    destinationMethod: dto.destinationMethod,
    consumedLayers,
    occurredAt: dto.occurredAt,
    recordedAt: dto.recordedAt,
  });
}

export function costOfSaleRecordFromDto(value: unknown): CostOfSaleRecord {
  const dto = value as CostOfSaleRecordDto;
  return CostOfSaleRecord.create({
    id: CostOfSaleRecordId.from(dto.id),
    articleId: ArticleId.from(dto.articleId),
    warehouseId: WarehouseId.from(dto.warehouseId),
    source: sourceReferenceFromDto(dto.source),
    quantity: Quantity.fromDecimal(dto.quantity),
    cost: Money.fromJSON(dto.cost),
    method: dto.method,
    consumedLayers: dto.consumedLayers.map((layer) => ({
      layerId: CostLayerId.from(layer.layerId),
      quantity: Quantity.fromDecimal(layer.quantity),
      cost: Money.fromJSON(layer.cost),
    })),
    occurredAt: dto.occurredAt,
    recordedAt: dto.recordedAt,
  });
}

export function costAdjustmentToDto(adjustment: CostAdjustment): CostAdjustmentDto {
  return Object.freeze({
    id: adjustment.id.value,
    articleId: adjustment.articleId.value,
    warehouseId: adjustment.warehouseId.value,
    source: sourceReferenceToDto(adjustment.source),
    targetEntryId: adjustment.targetEntryId === undefined ? null : adjustment.targetEntryId.value,
    amount: freezeMoneyDto(adjustment.amount.toJSON()),
    reason: adjustment.reason,
    occurredAt: adjustment.occurredAt.toISOString(),
    recordedAt: adjustment.recordedAt.toISOString(),
  });
}

export function costAdjustmentFromDto(value: unknown): CostAdjustment {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw CostAdjustmentError.invalidAdjustment();
  }
  const dto = value as Partial<CostAdjustmentDto>;
  return CostAdjustment.create({
    id: CostAdjustmentId.from(dto.id),
    articleId: ArticleId.from(dto.articleId),
    warehouseId: WarehouseId.from(dto.warehouseId),
    source: sourceReferenceFromDto(dto.source),
    ...(dto.targetEntryId === null || dto.targetEntryId === undefined
      ? {}
      : { targetEntryId: CostEntryId.from(dto.targetEntryId) }),
    amount: Money.fromJSON(dto.amount),
    reason: dto.reason,
    occurredAt: dto.occurredAt,
    recordedAt: dto.recordedAt,
  });
}

export function costLayerToDto(layer: CostLayer): CostLayerDto {
  return Object.freeze({
    id: layer.id.value,
    entryId: layer.entryId.value,
    articleId: layer.articleId.value,
    warehouseId: layer.warehouseId.value,
    source: sourceReferenceToDto(layer.source),
    quantity: layer.quantity.toDecimal(),
    remainingQuantity: layer.remainingQuantity.toDecimal(),
    remainingCost: freezeMoneyDto(layer.remainingCost.toJSON()),
    sequence: layer.sequence,
    occurredAt: layer.occurredAt.toISOString(),
    recordedAt: layer.recordedAt.toISOString(),
  });
}
