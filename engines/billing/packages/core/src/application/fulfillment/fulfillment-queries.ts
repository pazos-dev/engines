import { Decimal } from "@pazos-dev/money";

import { FulfillmentError } from "../../domain/fulfillment/index.js";
import { PurchaseError } from "../../domain/purchases/index.js";
import type { PurchaseReader } from "../purchases/index.js";
import type { SaleReader } from "../sales/index.js";
import { PaginationRules } from "../shared/pagination/rules.js";
import type { KeysetPage } from "../shared/pagination/page.js";
import type {
  DeliveryDto,
  FulfillmentLineProgressDto,
  FulfillmentProgressDto,
  GoodsReceiptDto,
  ListDeliveriesQuery,
  ListGoodsReceiptsQuery,
  ListReturnsQuery,
  PurchaseFulfillmentLineProgressDto,
  PurchaseFulfillmentProgressDto,
  ReturnDto,
} from "./dto.js";
import { toDeliveryDto, toGoodsReceiptDto, toReturnDto } from "./mappers.js";
import type {
  DeliveryFilter,
  DeliveryReader,
  GoodsReceiptFilter,
  GoodsReceiptReader,
  ReturnFilter,
  ReturnReader,
} from "./ports.js";
import { requireSaleId } from "./sale-stock.js";

const ZERO = Decimal.fromDecimal("0");

/** Consultas CQRS de entregas y del progreso derivado por venta y linea. */
export class FulfillmentQueries {
  private constructor() {}

  static async listDeliveries(
    reader: DeliveryReader,
    query: ListDeliveriesQuery,
  ): Promise<KeysetPage<DeliveryDto>> {
    const limit = PaginationRules.limit(query.limit);
    const after = PaginationRules.cursor(query.after);
    const filter = deliveryFilter(query);
    const found = await reader.list(filter, after, limit + 1);
    const hasMore = found.length > limit;
    const visible = hasMore ? found.slice(0, limit) : found;
    const last = visible[visible.length - 1];
    return Object.freeze({
      items: Object.freeze(visible.map(toDeliveryDto)),
      nextCursor: hasMore && last !== undefined ? last.id : null,
    });
  }

  static async listGoodsReceipts(
    reader: GoodsReceiptReader,
    query: ListGoodsReceiptsQuery,
  ): Promise<KeysetPage<GoodsReceiptDto>> {
    const limit = PaginationRules.limit(query.limit);
    const after = PaginationRules.cursor(query.after);
    const filter = goodsReceiptFilter(query);
    const found = await reader.list(filter, after, limit + 1);
    const hasMore = found.length > limit;
    const visible = hasMore ? found.slice(0, limit) : found;
    const last = visible[visible.length - 1];
    return Object.freeze({
      items: Object.freeze(visible.map(toGoodsReceiptDto)),
      nextCursor: hasMore && last !== undefined ? last.id : null,
    });
  }

  static async listReturns(
    reader: ReturnReader,
    query: ListReturnsQuery,
  ): Promise<KeysetPage<ReturnDto>> {
    const limit = PaginationRules.limit(query.limit);
    const after = PaginationRules.cursor(query.after);
    const filter = returnFilter(query);
    const found = await reader.list(filter, after, limit + 1);
    const hasMore = found.length > limit;
    const visible = hasMore ? found.slice(0, limit) : found;
    const last = visible[visible.length - 1];
    return Object.freeze({
      items: Object.freeze(visible.map(toReturnDto)),
      nextCursor: hasMore && last !== undefined ? last.id : null,
    });
  }

  static async getPurchaseFulfillmentProgress(
    purchases: PurchaseReader,
    receipts: GoodsReceiptReader,
    rawPurchaseId: string,
  ): Promise<PurchaseFulfillmentProgressDto | null> {
    if (typeof rawPurchaseId !== "string" || rawPurchaseId.trim() === "") {
      throw PurchaseError.invalidId();
    }
    const purchaseId = rawPurchaseId.trim();
    const purchase = await purchases.findById(purchaseId);
    if (purchase === null) return null;
    const totals = await receipts.receivedQuantities(purchaseId);
    const receivedByLine = new Map(totals.map((entry) => [entry.purchaseLineId, entry.quantity]));
    let orderedTotal = ZERO;
    let receivedTotal = ZERO;
    let pendingTotal = ZERO;
    const lines: PurchaseFulfillmentLineProgressDto[] = [];
    for (const line of purchase.lines) {
      if (line.kind !== "product" || line.stockEffect === null) continue;
      const received = receivedByLine.get(line.lineId) ?? ZERO;
      const ordered = line.quantity;
      const pending = ordered.subtract(received);
      orderedTotal = orderedTotal.add(ordered);
      receivedTotal = receivedTotal.add(received);
      pendingTotal = pendingTotal.add(pending);
      lines.push(
        Object.freeze({
          purchaseLineId: line.lineId,
          articleId: line.stockEffect.articleId,
          warehouseId: line.stockEffect.warehouseId,
          orderedQuantity: ordered,
          receivedQuantity: received,
          pendingQuantity: pending,
          status: progressStatus(ordered, received, pending),
        }),
      );
    }
    const status =
      lines.length === 0 ? "complete" : progressStatus(orderedTotal, receivedTotal, pendingTotal);
    return Object.freeze({
      purchaseId: purchase.id,
      status,
      lines: Object.freeze(lines),
      orderedQuantity: orderedTotal,
      receivedQuantity: receivedTotal,
      pendingQuantity: pendingTotal,
    });
  }

  static async getFulfillmentProgress(
    sales: SaleReader,
    deliveries: DeliveryReader,
    rawSaleId: string,
  ): Promise<FulfillmentProgressDto | null> {
    const saleId = requireSaleId(rawSaleId);
    const sale = await sales.findById(saleId);
    if (sale === null) return null;
    const totals = await deliveries.deliveredQuantities(saleId);
    const deliveredByLine = new Map(totals.map((entry) => [entry.saleLineId, entry.quantity]));
    let orderedTotal = ZERO;
    let deliveredTotal = ZERO;
    let pendingTotal = ZERO;
    const lines: FulfillmentLineProgressDto[] = [];
    for (const line of sale.lines) {
      let articleId: string | null = null;
      let warehouseId: string | null = null;
      if (line.kind === "product") {
        if (line.stockEffect === null) continue;
        articleId = line.stockEffect.articleId;
        warehouseId = line.stockEffect.warehouseId;
      } else if (line.kind !== "service" && line.kind !== "manual-service") {
        continue;
      }
      const delivered = deliveredByLine.get(line.lineId) ?? ZERO;
      const pending = line.quantity.subtract(delivered);
      orderedTotal = orderedTotal.add(line.quantity);
      deliveredTotal = deliveredTotal.add(delivered);
      pendingTotal = pendingTotal.add(pending);
      lines.push(
        Object.freeze({
          saleLineId: line.lineId,
          articleId,
          warehouseId,
          orderedQuantity: line.quantity,
          deliveredQuantity: delivered,
          pendingQuantity: pending,
          status: progressStatus(line.quantity, delivered, pending),
        }),
      );
    }
    const status =
      lines.length === 0 ? "complete" : progressStatus(orderedTotal, deliveredTotal, pendingTotal);
    return Object.freeze({
      saleId: sale.id,
      status,
      lines: Object.freeze(lines),
      orderedQuantity: orderedTotal,
      deliveredQuantity: deliveredTotal,
      pendingQuantity: pendingTotal,
    });
  }
}

function progressStatus(
  ordered: Decimal,
  delivered: Decimal,
  pending: Decimal,
): "pending" | "partial" | "complete" {
  if (delivered.compare(ZERO) === 0 && ordered.compare(ZERO) > 0) return "pending";
  if (pending.compare(ZERO) <= 0) return "complete";
  return "partial";
}

function returnFilter(query: ListReturnsQuery): ReturnFilter {
  if (
    query.direction !== undefined &&
    query.direction !== "customer" &&
    query.direction !== "supplier"
  ) {
    throw FulfillmentError.invalidReturnFilter("direction must be customer or supplier");
  }
  const saleId = optionalFilterText(query.saleId, "saleId");
  const purchaseId = optionalFilterText(query.purchaseId, "purchaseId");
  return {
    ...(query.direction === undefined ? {} : { direction: query.direction }),
    ...(saleId === null ? {} : { saleId }),
    ...(purchaseId === null ? {} : { purchaseId }),
  };
}

function optionalFilterText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim() === "") {
    throw FulfillmentError.invalidReturnFilter(`${field} must be a non-empty string when present`);
  }
  return value.trim();
}

function deliveryFilter(query: ListDeliveriesQuery): DeliveryFilter {
  if (query.saleId === undefined || query.saleId === null) return {};
  if (typeof query.saleId !== "string" || query.saleId.trim() === "") {
    throw FulfillmentError.invalidFilter("saleId must be a non-empty string when present");
  }
  return { saleId: query.saleId.trim() };
}

function goodsReceiptFilter(query: ListGoodsReceiptsQuery): GoodsReceiptFilter {
  if (query.purchaseId === undefined || query.purchaseId === null) return {};
  if (typeof query.purchaseId !== "string" || query.purchaseId.trim() === "") {
    throw FulfillmentError.invalidGoodsReceiptFilter(
      "purchaseId must be a non-empty string when present",
    );
  }
  return { purchaseId: query.purchaseId.trim() };
}
