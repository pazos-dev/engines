import { Decimal } from "@pazos-dev/money";

import {
  Delivery,
  DeliveryLine,
  FulfillmentError,
  type DeliveryLot,
} from "../../domain/fulfillment/index.js";
import { SaleError, type Sale } from "../../domain/sales/index.js";
import { buildDeliveryOutboxMessage } from "./delivery-outbox.js";
import { sameDeliveryContent, toDeliveryDto } from "./mappers.js";
import type { DeliveryDto, RegisterDeliveryInputDto } from "./dto.js";
import type {
  FulfillmentContext,
  ResolvedDeliveryLine,
  StockConsumeItem,
  StockLotSelection,
} from "./ports.js";
import { requireSaleId } from "./sale-stock.js";

const ZERO = Decimal.fromDecimal("0");

/** Registra una entrega parcial o total consumiendo existencias por referencia estable. */
export async function registerDelivery(
  context: FulfillmentContext,
  rawSaleId: string,
  input: RegisterDeliveryInputDto,
): Promise<DeliveryDto> {
  const saleId = requireSaleId(rawSaleId);
  const delivery = buildDelivery(saleId, input);
  const existing = await context.deliveries.findById(delivery.id);
  if (existing !== null) {
    if (!sameDeliveryContent(existing, delivery)) {
      throw FulfillmentError.deliveryConflict(delivery.id);
    }
    return toDeliveryDto(existing);
  }
  const sale = await context.sales.findById(saleId);
  if (sale === null) {
    throw SaleError.notFound(saleId);
  }
  if (sale.status !== "confirmed") {
    throw FulfillmentError.saleNotConfirmed(saleId, sale.status);
  }
  const resolved = resolveLines(sale, delivery);
  await assertRemaining(context, sale, resolved);
  await context.stock.consume(buildConsumeRequest(delivery, saleId, resolved));
  const insertion = await context.deliveryWriter.insert(delivery);
  if (insertion.status === "idTaken") {
    if (!sameDeliveryContent(insertion.delivery, delivery)) {
      throw FulfillmentError.deliveryConflict(delivery.id);
    }
    return toDeliveryDto(insertion.delivery);
  }
  if (insertion.status === "overDelivery") {
    throw FulfillmentError.overDelivery(
      saleId,
      insertion.saleLineId,
      insertion.remaining.toDecimal(),
      insertion.requested.toDecimal(),
    );
  }
  if (insertion.status === "saleNotConfirmed") {
    throw FulfillmentError.saleNotConfirmed(saleId, insertion.saleStatus);
  }
  if (insertion.status === "saleNotFound") {
    throw SaleError.notFound(saleId);
  }
  if (insertion.status === "saleLineNotFound") {
    throw FulfillmentError.saleLineNotFound(saleId, insertion.saleLineId);
  }
  await context.outbox.enqueue(buildDeliveryOutboxMessage(delivery, resolved));
  return toDeliveryDto(delivery);
}

function buildDelivery(saleId: string, input: RegisterDeliveryInputDto): Delivery {
  if (typeof input !== "object" || input === null) {
    throw FulfillmentError.invalidDeliveryId();
  }
  if (!Array.isArray(input.lines)) {
    throw FulfillmentError.invalidLine("lines must be an array");
  }
  return new Delivery({
    id: input.id,
    saleId,
    occurredAt: input.occurredAt ?? null,
    lines: input.lines.map(
      (line) =>
        new DeliveryLine({
          saleLineId: line.saleLineId,
          quantity: line.quantity,
          warehouseId: line.warehouseId,
          ...(line.lots === undefined ? {} : { lots: line.lots }),
        }),
    ),
  });
}

function resolveLines(sale: Sale, delivery: Delivery): readonly ResolvedDeliveryLine[] {
  return Object.freeze(
    delivery.lines.map((line) => {
      const saleLine = sale.lines.find((entry) => entry.lineId === line.saleLineId);
      if (saleLine === undefined) {
        throw FulfillmentError.saleLineNotFound(sale.id, line.saleLineId);
      }
      if (saleLine.kind !== "product" || saleLine.stockEffect === null) {
        throw FulfillmentError.lineNotStockAffecting(sale.id, line.saleLineId);
      }
      if (line.warehouseId !== saleLine.stockEffect.warehouseId) {
        throw FulfillmentError.warehouseMismatch(
          sale.id,
          line.saleLineId,
          saleLine.stockEffect.warehouseId,
          line.warehouseId,
        );
      }
      let lots: readonly DeliveryLot[] | null = line.lots;
      if (lots === null) {
        const declared = saleLine.stockEffect.lotIds;
        if (declared !== undefined && declared.length === 1) {
          const lotId = declared[0];
          if (lotId !== undefined) {
            lots = Object.freeze([Object.freeze({ lotId, quantity: line.quantity })]);
          }
        }
      }
      return Object.freeze({
        saleLineId: line.saleLineId,
        articleId: saleLine.stockEffect.articleId,
        warehouseId: line.warehouseId,
        quantity: line.quantity,
        lots,
      });
    }),
  );
}

async function assertRemaining(
  context: FulfillmentContext,
  sale: Sale,
  lines: readonly ResolvedDeliveryLine[],
): Promise<void> {
  const totals = await context.deliveries.deliveredQuantities(sale.id);
  const delivered = new Map(totals.map((entry) => [entry.saleLineId, entry.quantity]));
  for (const line of lines) {
    const saleLine = sale.lines.find((entry) => entry.lineId === line.saleLineId);
    if (saleLine === undefined) {
      throw FulfillmentError.saleLineNotFound(sale.id, line.saleLineId);
    }
    const remaining = saleLine.quantity.subtract(delivered.get(line.saleLineId) ?? ZERO);
    if (line.quantity.compare(remaining) > 0) {
      throw FulfillmentError.overDelivery(
        sale.id,
        line.saleLineId,
        remaining.toDecimal(),
        line.quantity.toDecimal(),
      );
    }
  }
}

function buildConsumeRequest(
  delivery: Delivery,
  saleId: string,
  lines: readonly ResolvedDeliveryLine[],
): {
  readonly reference: string;
  readonly items: readonly StockConsumeItem[];
  readonly lots?: readonly StockLotSelection[];
  readonly reservationReference: string;
} {
  const ordered = [...lines].toSorted((left, right) => {
    const leftKey = `${left.articleId}\u0000${left.warehouseId}\u0000${left.saleLineId}`;
    const rightKey = `${right.articleId}\u0000${right.warehouseId}\u0000${right.saleLineId}`;
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });
  const items = ordered.map((line) => ({
    articleId: line.articleId,
    warehouseId: line.warehouseId,
    quantity: line.quantity,
    lineId: line.saleLineId,
  }));
  const lots = ordered.flatMap((line) =>
    (line.lots ?? []).map((lot) => ({
      articleId: line.articleId,
      warehouseId: line.warehouseId,
      lotId: lot.lotId,
      quantity: lot.quantity,
    })),
  );
  const sortedLots = lots.toSorted((left, right) => {
    const leftKey = `${left.articleId}\u0000${left.warehouseId}\u0000${left.lotId}`;
    const rightKey = `${right.articleId}\u0000${right.warehouseId}\u0000${right.lotId}`;
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });
  return {
    reference: delivery.id,
    items,
    ...(sortedLots.length === 0 ? {} : { lots: sortedLots }),
    reservationReference: saleId,
  };
}
