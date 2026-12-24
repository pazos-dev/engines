import type { Decimal } from "@pazos-dev/money";

import type { Delivery, DeliveryLot } from "../../domain/fulfillment/index.js";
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
}

export interface DeliveryFilter {
  readonly saleId?: string | undefined;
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

export interface ResolvedDeliveryLine {
  readonly saleLineId: string;
  readonly articleId: string;
  readonly warehouseId: string;
  readonly quantity: Decimal;
  readonly lots: readonly DeliveryLot[] | null;
}

export type { Sale };
