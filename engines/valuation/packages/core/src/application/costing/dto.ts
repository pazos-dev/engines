import type { CurrencyJSON, ExchangeRateJSON, MoneyJSON } from "@pazos-dev/money";
import type { CostMethod, SourceReferenceKind } from "../../domain/index.js";

export interface SourceReferenceDto {
  readonly kind: SourceReferenceKind;
  readonly referenceId: string;
}

export interface SetMethodConfigDto {
  readonly method: CostMethod;
  readonly warehouseId?: string | null | undefined;
}

export interface CostMethodConfigDto {
  readonly id: string;
  readonly method: CostMethod;
  readonly warehouseId: string | null;
  readonly recordedAt: string;
}

export interface SetFunctionalCurrencyDto {
  readonly currency: CurrencyJSON;
}

export interface ClosePeriodDto {
  readonly startsAt: string;
  readonly endsAt: string;
}

export interface ClosedPeriodDto {
  readonly id: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly closedAt: string;
}

export interface CostEntryDto {
  readonly id: string;
  readonly articleId: string;
  readonly warehouseId: string;
  readonly source: SourceReferenceDto;
  readonly quantity: string;
  readonly documentMoney: MoneyJSON;
  readonly exchangeRate: ExchangeRateJSON | null;
  readonly functionalMoney: MoneyJSON;
  readonly unitCost: string;
  readonly occurredAt: string;
  readonly recordedAt: string;
}

export interface RecordCostEntryDto {
  readonly articleId: string;
  readonly warehouseId: string;
  readonly source: SourceReferenceDto;
  readonly quantity: string;
  readonly documentMoney: MoneyJSON;
  readonly exchangeRate?: ExchangeRateJSON | null | undefined;
  readonly occurredAt: string;
  readonly idempotencyKey?: string | undefined;
}

export type RecordCostEntryResult =
  | { readonly status: "created"; readonly entry: CostEntryDto }
  | { readonly status: "alreadyRecorded"; readonly entry: CostEntryDto };

export interface ConsumedCostLayerDto {
  readonly layerId: string;
  readonly quantity: string;
  readonly cost: MoneyJSON;
}

export interface CostOfSaleRecordDto {
  readonly id: string;
  readonly articleId: string;
  readonly warehouseId: string;
  readonly source: SourceReferenceDto;
  readonly quantity: string;
  readonly cost: MoneyJSON;
  readonly method: CostMethod;
  readonly consumedLayers: readonly ConsumedCostLayerDto[];
  readonly occurredAt: string;
  readonly recordedAt: string;
}

export interface RecordCostIssueDto {
  readonly articleId: string;
  readonly warehouseId: string;
  readonly source: SourceReferenceDto;
  readonly quantity: string;
  readonly occurredAt: string;
  readonly idempotencyKey?: string | undefined;
}

export type RecordCostIssueResult =
  | { readonly status: "created"; readonly record: CostOfSaleRecordDto }
  | { readonly status: "alreadyRecorded"; readonly record: CostOfSaleRecordDto };

export interface CostAdjustmentDto {
  readonly id: string;
  readonly articleId: string;
  readonly warehouseId: string;
  readonly source: SourceReferenceDto;
  readonly targetEntryId: string | null;
  readonly amount: MoneyJSON;
  readonly reason: string;
  readonly occurredAt: string;
  readonly recordedAt: string;
}

export interface RecordCostAdjustmentDto {
  readonly articleId: string;
  readonly warehouseId: string;
  readonly source: SourceReferenceDto;
  readonly targetEntryId?: string | null | undefined;
  readonly amount: MoneyJSON;
  readonly reason: string;
  readonly occurredAt: string;
  readonly idempotencyKey: string;
}

export type RecordCostAdjustmentResult =
  | { readonly status: "created"; readonly adjustment: CostAdjustmentDto }
  | { readonly status: "alreadyRecorded"; readonly adjustment: CostAdjustmentDto };

export interface CostStateQueryDto {
  readonly articleId: string;
  readonly warehouseId: string;
}

export interface InventoryValueQueryDto {
  readonly articleId?: string | undefined;
  readonly warehouseId?: string | undefined;
}

export interface CostOfSalesQueryDto {
  readonly from: string;
  readonly to: string;
}

export interface CostAdjustmentQueryDto {
  readonly articleId?: string | undefined;
  readonly warehouseId?: string | undefined;
}

export interface UnitCostDto {
  readonly articleId: string;
  readonly warehouseId: string;
  readonly method: CostMethod;
  readonly quantity: string;
  readonly value: MoneyJSON;
  readonly unitCost: string | null;
}

export interface InventoryValueDto {
  readonly items: readonly UnitCostDto[];
  readonly totalValue: MoneyJSON;
}

export interface CostOfSalesDto {
  readonly from: string;
  readonly to: string;
  readonly records: readonly CostOfSaleRecordDto[];
  readonly total: MoneyJSON;
}

export interface CostLayerDto {
  readonly id: string;
  readonly entryId: string;
  readonly articleId: string;
  readonly warehouseId: string;
  readonly source: SourceReferenceDto;
  readonly quantity: string;
  readonly remainingQuantity: string;
  readonly remainingCost: MoneyJSON;
  readonly sequence: number;
  readonly occurredAt: string;
  readonly recordedAt: string;
}
