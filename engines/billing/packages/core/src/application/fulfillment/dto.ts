import type { Decimal } from "@pazos-dev/money";

import type {
  DeliveryLineKind,
  DeliveryLot,
  ReturnDirection,
  StockPolicy,
} from "../../domain/fulfillment/index.js";
import type { SaleDto } from "../sales/index.js";
import type { StockPort } from "./ports.js";

export interface ConfirmSaleDto {
  readonly saleId: string;
  readonly expectedRevision: number;
  readonly stockPolicy?: StockPolicy | undefined;
  readonly expiresAt?: Date | undefined;
}

export interface SaleConfirmationOptions {
  readonly stock?: StockPort | null | undefined;
  readonly stockPolicy?: StockPolicy | undefined;
  readonly expiresAt?: Date | undefined;
}

export interface DeliveryLotDto {
  readonly lotId: string;
  readonly quantity: Decimal;
}

export interface DeliveryLineSnapshotDto {
  readonly saleLineId: string;
  readonly kind: DeliveryLineKind;
  readonly quantity: Decimal;
  readonly warehouseId: string | null;
  readonly lots: readonly DeliveryLotDto[] | null;
  readonly unitIds: readonly string[] | null;
}

export interface DeliveryDto {
  readonly id: string;
  readonly saleId: string;
  readonly occurredAt: Date | null;
  readonly lines: readonly DeliveryLineSnapshotDto[];
}

export interface DeliveryLineInputDto {
  readonly saleLineId: string;
  readonly quantity: Decimal;
  readonly warehouseId?: string | null | undefined;
  readonly lots?: readonly DeliveryLotDto[] | undefined;
  readonly unitIds?: readonly string[] | undefined;
}

export interface RegisterDeliveryInputDto {
  readonly id: string;
  readonly occurredAt?: Date | undefined;
  readonly lines: readonly DeliveryLineInputDto[];
}

export interface GoodsReceiptLotDto {
  readonly lotId: string;
  readonly quantity: Decimal;
}

export interface GoodsReceiptLineSnapshotDto {
  readonly purchaseLineId: string;
  readonly quantity: Decimal;
  readonly warehouseId: string;
  readonly lots: readonly GoodsReceiptLotDto[] | null;
  readonly unitIds: readonly string[] | null;
}

export interface GoodsReceiptDto {
  readonly id: string;
  readonly purchaseId: string;
  readonly invoiceId: string | null;
  readonly occurredAt: Date | null;
  readonly lines: readonly GoodsReceiptLineSnapshotDto[];
}

export interface GoodsReceiptLineInputDto {
  readonly purchaseLineId: string;
  readonly quantity: Decimal;
  readonly warehouseId: string;
  readonly lots?: readonly GoodsReceiptLotDto[] | undefined;
  readonly unitIds?: readonly string[] | undefined;
}

export interface RegisterGoodsReceiptInputDto {
  readonly id: string;
  readonly invoiceId?: string | null | undefined;
  readonly occurredAt?: Date | undefined;
  readonly lines: readonly GoodsReceiptLineInputDto[];
}

export interface ListGoodsReceiptsQuery {
  readonly limit: number;
  readonly after?: string | null | undefined;
  readonly purchaseId?: string | undefined;
}

export interface PurchaseFulfillmentLineProgressDto {
  readonly purchaseLineId: string;
  readonly articleId: string;
  readonly warehouseId: string;
  readonly orderedQuantity: Decimal;
  readonly receivedQuantity: Decimal;
  readonly pendingQuantity: Decimal;
  readonly status: "pending" | "partial" | "complete";
}

export interface PurchaseFulfillmentProgressDto {
  readonly purchaseId: string;
  readonly status: "pending" | "partial" | "complete";
  readonly lines: readonly PurchaseFulfillmentLineProgressDto[];
  readonly orderedQuantity: Decimal;
  readonly receivedQuantity: Decimal;
  readonly pendingQuantity: Decimal;
}

export interface ListDeliveriesQuery {
  readonly limit: number;
  readonly after?: string | null | undefined;
  readonly saleId?: string | undefined;
}

export interface FulfillmentLineProgressDto {
  readonly saleLineId: string;
  readonly articleId: string | null;
  readonly warehouseId: string | null;
  readonly orderedQuantity: Decimal;
  readonly deliveredQuantity: Decimal;
  readonly pendingQuantity: Decimal;
  readonly status: "pending" | "partial" | "complete";
}

export interface FulfillmentProgressDto {
  readonly saleId: string;
  readonly status: "pending" | "partial" | "complete";
  readonly lines: readonly FulfillmentLineProgressDto[];
  readonly orderedQuantity: Decimal;
  readonly deliveredQuantity: Decimal;
  readonly pendingQuantity: Decimal;
}

export interface ConfirmCounterSaleDto {
  readonly saleId: string;
  readonly expectedRevision: number;
  readonly idempotencyKey: string;
  readonly deliveryId?: string | undefined;
  readonly stockPolicy?: StockPolicy | undefined;
  readonly expiresAt?: Date | undefined;
  readonly occurredAt?: Date | undefined;
}

export interface CounterSaleDto {
  readonly sale: SaleDto;
  readonly delivery: DeliveryDto | null;
}

export interface ReturnLotDto {
  readonly lotId: string;
  readonly quantity: Decimal;
}

export interface ReturnLineInputDto {
  readonly sourceLineId: string;
  readonly quantity: Decimal;
  readonly warehouseId: string;
  readonly lots?: readonly ReturnLotDto[] | undefined;
  readonly destination: string;
  readonly unitIds?: readonly string[] | undefined;
}

export interface ReturnLineSnapshotDto {
  readonly sourceLineId: string;
  readonly quantity: Decimal;
  readonly warehouseId: string;
  readonly lots: readonly ReturnLotDto[] | null;
  readonly destination: string;
  readonly unitIds: readonly string[] | null;
}

export interface ReturnDto {
  readonly id: string;
  readonly direction: ReturnDirection;
  readonly saleId: string | null;
  readonly purchaseId: string | null;
  readonly reason: string;
  readonly actorId: string;
  readonly occurredAt: Date | null;
  readonly lines: readonly ReturnLineSnapshotDto[];
}

export interface RegisterReturnInputDto {
  readonly id: string;
  readonly direction: ReturnDirection;
  readonly saleId?: string | null | undefined;
  readonly purchaseId?: string | null | undefined;
  readonly reason: string;
  readonly actorId: string;
  readonly occurredAt?: Date | undefined;
  readonly lines: readonly ReturnLineInputDto[];
}

export interface ListReturnsQuery {
  readonly limit: number;
  readonly after?: string | null | undefined;
  readonly direction?: ReturnDirection | undefined;
  readonly saleId?: string | undefined;
  readonly purchaseId?: string | undefined;
}

export type { DeliveryLot, SaleDto };
