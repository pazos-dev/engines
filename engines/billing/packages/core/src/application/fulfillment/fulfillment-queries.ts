import { Decimal } from "@pazos-dev/money";

import { FulfillmentError } from "../../domain/fulfillment/index.js";
import type { SaleReader } from "../sales/index.js";
import { PaginationRules } from "../shared/pagination/rules.js";
import type { KeysetPage } from "../shared/pagination/page.js";
import type {
  DeliveryDto,
  FulfillmentLineProgressDto,
  FulfillmentProgressDto,
  ListDeliveriesQuery,
} from "./dto.js";
import { toDeliveryDto } from "./mappers.js";
import type { DeliveryFilter, DeliveryReader } from "./ports.js";
import { requireSaleId, stockLinesOf } from "./sale-stock.js";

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
    const lines: FulfillmentLineProgressDto[] = stockLinesOf(sale).map((line) => {
      const delivered = deliveredByLine.get(line.lineId) ?? ZERO;
      const pending = line.quantity.subtract(delivered);
      orderedTotal = orderedTotal.add(line.quantity);
      deliveredTotal = deliveredTotal.add(delivered);
      pendingTotal = pendingTotal.add(pending);
      return Object.freeze({
        saleLineId: line.lineId,
        articleId: line.articleId,
        warehouseId: line.warehouseId,
        orderedQuantity: line.quantity,
        deliveredQuantity: delivered,
        pendingQuantity: pending,
        status: progressStatus(line.quantity, delivered, pending),
      });
    });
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

function deliveryFilter(query: ListDeliveriesQuery): DeliveryFilter {
  if (query.saleId === undefined || query.saleId === null) return {};
  if (typeof query.saleId !== "string" || query.saleId.trim() === "") {
    throw FulfillmentError.invalidFilter("saleId must be a non-empty string when present");
  }
  return { saleId: query.saleId.trim() };
}
