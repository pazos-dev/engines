import type { Decimal } from "@pazos-dev/money";

import type {
  Delivery,
  DeliveryLineKind,
  DeliveryLot,
  GoodsReceipt,
  GoodsReceiptLot,
  Return,
  ReturnDirection,
} from "../../domain/fulfillment/index.js";
import type { WarrantyPolicySnapshot } from "../../domain/shared/index.js";
import type { PurchaseStatus } from "../../domain/purchases/index.js";
import type { PurchaseReader } from "../purchases/index.js";
import type { Sale, SaleStatus } from "../../domain/sales/index.js";
import type { RoundingPolicyStore } from "../invoicing/index.js";
import type { SaleReader, SaleWriter } from "../sales/index.js";
import type { IdempotencyStore } from "../shared/idempotency/index.js";
import type { OutboxStore } from "../shared/outbox/index.js";

/** Cantidad de un par articulo + almacen usada por los contratos de existencias. */
export interface StockItem {
  readonly articleId: string;
  readonly warehouseId: string;
  readonly quantity: Decimal;
}

export interface StockReserveRequest {
  readonly reference: string;
  readonly items: readonly StockItem[];
  readonly expiresAt?: Date | undefined;
}

export interface StockReferenceRequest {
  readonly reference: string;
}

export interface StockLotSelection {
  readonly articleId: string;
  readonly warehouseId: string;
  readonly lotId: string;
  readonly quantity: Decimal;
}

export interface StockConsumeItem extends StockItem {
  readonly lineId?: string | undefined;
}

export interface StockConsumeRequest {
  readonly reference: string;
  readonly items: readonly StockConsumeItem[];
  readonly lots?: readonly StockLotSelection[] | undefined;
  readonly reservationReference?: string | undefined;
}

export interface StockReceiveItem extends StockItem {
  readonly lineId?: string | undefined;
  readonly lotId?: string | null | undefined;
}

export interface StockReceiveRequest {
  readonly reference: string;
  readonly items: readonly StockReceiveItem[];
}

export interface StockReturnItem extends StockItem {
  readonly lineId?: string | undefined;
  readonly destination: string;
}

export interface StockReturnRequest {
  readonly reference: string;
  readonly reason: string;
  readonly items: readonly StockReturnItem[];
  readonly lots?: readonly StockLotSelection[] | undefined;
}

/**
 * Puerto de existencias que implementa el host sobre Inventory en la misma sesion/UoW.
 *
 * `reserve`, `confirm` y `release` operan por la referencia opaca de la demanda; `consume` registra
 * la salida con una referencia estable de movimiento y consume la reserva abierta del par cuando
 * existe. Las cantidades son enteras positivas y los lotes explicitos nunca se sustituyen por FIFO.
 */
export interface StockPort {
  reserve(request: StockReserveRequest): Promise<void>;
  confirm(request: StockReferenceRequest): Promise<void>;
  release(request: StockReferenceRequest): Promise<void>;
  consume(request: StockConsumeRequest): Promise<void>;
  receive(request: StockReceiveRequest): Promise<void>;
  returnCustomer(request: StockReturnRequest): Promise<void>;
  returnSupplier(request: StockReturnRequest): Promise<void>;
}

export interface DeliveryFilter {
  readonly saleId?: string | undefined;
}

export interface GoodsReceiptFilter {
  readonly purchaseId?: string | undefined;
}

export interface ReceivedLineQuantity {
  readonly purchaseLineId: string;
  readonly quantity: Decimal;
}

export interface DeliveredLineQuantity {
  readonly saleLineId: string;
  readonly quantity: Decimal;
}

export type DeliveryInsertion =
  | { readonly status: "inserted" }
  | { readonly status: "idTaken"; readonly delivery: Delivery }
  | {
      readonly status: "overDelivery";
      readonly saleLineId: string;
      readonly remaining: Decimal;
      readonly requested: Decimal;
    }
  | { readonly status: "saleNotConfirmed"; readonly saleStatus: SaleStatus }
  | { readonly status: "saleNotFound" }
  | { readonly status: "saleLineNotFound"; readonly saleLineId: string };

/** Lectura de entregas y de lo efectivamente entregado por linea de venta. */
export interface DeliveryReader {
  findById(id: string): Promise<Delivery | null>;
  list(filter: DeliveryFilter, after: string | null, limit: number): Promise<readonly Delivery[]>;
  deliveredQuantities(saleId: string): Promise<readonly DeliveredLineQuantity[]>;
}

/** Persistencia atomica de una entrega con control acumulado por linea de venta. */
export interface DeliveryWriter {
  insert(delivery: Delivery): Promise<DeliveryInsertion>;
}

export type GoodsReceiptInsertion =
  | {
      readonly status: "inserted";
      readonly previousReceived: readonly ReceivedLineQuantity[];
    }
  | { readonly status: "idTaken"; readonly receipt: GoodsReceipt }
  | {
      readonly status: "overReceipt";
      readonly purchaseLineId: string;
      readonly remaining: Decimal;
      readonly requested: Decimal;
    }
  | { readonly status: "purchaseNotConfirmed"; readonly purchaseStatus: PurchaseStatus }
  | { readonly status: "purchaseNotFound" }
  | { readonly status: "purchaseLineNotFound"; readonly purchaseLineId: string };

/** Lectura de recepciones y de lo efectivamente recibido por linea de compra. */
export interface GoodsReceiptReader {
  findById(id: string): Promise<GoodsReceipt | null>;
  list(
    filter: GoodsReceiptFilter,
    after: string | null,
    limit: number,
  ): Promise<readonly GoodsReceipt[]>;
  receivedQuantities(purchaseId: string): Promise<readonly ReceivedLineQuantity[]>;
}

/** Persistencia atomica de una recepcion con control acumulado por linea de compra. */
export interface GoodsReceiptWriter {
  insert(receipt: GoodsReceipt): Promise<GoodsReceiptInsertion>;
}

/** Puertos de cumplimiento para recepciones de compra y su progreso. */
export interface GoodsReceiptContext {
  readonly purchases: PurchaseReader;
  readonly goodsReceipts: GoodsReceiptReader;
  readonly goodsReceiptWriter: GoodsReceiptWriter;
  readonly stock: StockPort;
  readonly outbox: OutboxStore;
}

export interface ReturnedLineQuantity {
  readonly sourceLineId: string;
  readonly quantity: Decimal;
}

export interface ReturnFilter {
  readonly direction?: ReturnDirection | undefined;
  readonly saleId?: string | undefined;
  readonly purchaseId?: string | undefined;
}

export type ReturnInsertion =
  | { readonly status: "inserted" }
  | { readonly status: "idTaken"; readonly return: Return }
  | {
      readonly status: "overReturn";
      readonly sourceLineId: string;
      readonly remaining: Decimal;
      readonly requested: Decimal;
    }
  | { readonly status: "saleNotFound" }
  | { readonly status: "saleNotConfirmed"; readonly saleStatus: SaleStatus }
  | { readonly status: "purchaseNotFound" }
  | { readonly status: "purchaseNotConfirmed"; readonly purchaseStatus: PurchaseStatus }
  | { readonly status: "sourceLineNotFound"; readonly sourceLineId: string };

export interface ReturnReader {
  findById(id: string): Promise<Return | null>;
  list(filter: ReturnFilter, after: string | null, limit: number): Promise<readonly Return[]>;
  returnedQuantities(
    direction: ReturnDirection,
    sourceId: string,
  ): Promise<readonly ReturnedLineQuantity[]>;
}

export interface ReturnWriter {
  insert(entry: Return): Promise<ReturnInsertion>;
}

export interface ReturnContext {
  readonly sales: SaleReader;
  readonly purchases: PurchaseReader;
  readonly deliveries: DeliveryReader;
  readonly goodsReceipts: GoodsReceiptReader;
  readonly returns: ReturnReader;
  readonly returnWriter: ReturnWriter;
  readonly stock: StockPort;
  readonly outbox: OutboxStore;
}

/** Puertos necesarios para confirmar una venta con su politica de stock. */
export interface SaleConfirmationContext {
  readonly sales: SaleReader;
  readonly saleWriter: SaleWriter;
  readonly roundingPolicies: RoundingPolicyStore | null;
  readonly stock: StockPort | null;
}

/** Puertos de cumplimiento para entregas, consultas y venta de mostrador coordinada. */
export interface FulfillmentContext {
  readonly sales: SaleReader;
  readonly saleWriter: SaleWriter;
  readonly roundingPolicies: RoundingPolicyStore | null;
  readonly deliveries: DeliveryReader;
  readonly deliveryWriter: DeliveryWriter;
  readonly stock: StockPort;
  readonly outbox: OutboxStore;
  readonly idempotency: IdempotencyStore;
}

export interface SaleStockLine {
  readonly lineId: string;
  readonly articleId: string;
  readonly warehouseId: string;
  readonly quantity: Decimal;
  readonly lotIds: readonly string[] | null;
}

export interface ResolvedGoodsReceiptLine {
  readonly purchaseLineId: string;
  readonly sellableId: string | null;
  readonly partyId: string;
  readonly articleId: string;
  readonly warehouseId: string;
  readonly quantity: Decimal;
  readonly lots: readonly GoodsReceiptLot[] | null;
  readonly unitIds: readonly string[] | null;
  readonly warrantyPolicy: WarrantyPolicySnapshot | null;
}

export interface ResolvedDeliveryLine {
  readonly saleLineId: string;
  readonly kind: DeliveryLineKind;
  readonly sellableId: string | null;
  readonly partyId: string;
  readonly articleId: string | null;
  readonly warehouseId: string | null;
  readonly quantity: Decimal;
  readonly lots: readonly DeliveryLot[] | null;
  readonly unitIds: readonly string[] | null;
  readonly warrantyPolicy: WarrantyPolicySnapshot | null;
}

export interface ResolvedReturnLine {
  readonly sourceLineId: string;
  readonly sellableId: string | null;
  readonly partyId: string;
  readonly articleId: string;
  readonly warehouseId: string;
  readonly quantity: Decimal;
  readonly lots: readonly DeliveryLot[] | null;
  readonly destination: string;
  readonly unitIds: readonly string[] | null;
  readonly warrantyPolicy: WarrantyPolicySnapshot | null;
}

export type { Sale };
