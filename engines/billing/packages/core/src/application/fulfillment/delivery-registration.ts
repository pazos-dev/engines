import { Decimal } from "@pazos-dev/money";

import {
  Delivery,
  DeliveryLine,
  FulfillmentError,
  type DeliveryLot,
  type DeliveryLineKind,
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
import { buildDeliveryWarrantyMessages, resolveLineUnits } from "./warranty-grant.js";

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
  const finalDelivery = materializeDelivery(delivery, resolved);
  await assertRemaining(context, sale, resolved);
  const stockLines = resolved.filter((line) => line.kind === "product");
  if (stockLines.length > 0) {
    await context.stock.consume(buildConsumeRequest(finalDelivery, saleId, stockLines));
  }
  const insertion = await context.deliveryWriter.insert(finalDelivery);
  if (insertion.status === "idTaken") {
    if (!sameDeliveryContent(insertion.delivery, finalDelivery)) {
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
  await context.outbox.enqueue(buildDeliveryOutboxMessage(finalDelivery, resolved));
  for (const message of buildDeliveryWarrantyMessages(
    sale.id,
    finalDelivery.id,
    finalDelivery.occurredAt,
    resolved,
  )) {
    await context.outbox.enqueue(message);
  }
  return toDeliveryDto(finalDelivery);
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
          ...(line.warehouseId === undefined ? {} : { warehouseId: line.warehouseId }),
          ...(line.lots === undefined ? {} : { lots: line.lots }),
          ...(line.unitIds === undefined ? {} : { unitIds: line.unitIds }),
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
      if (saleLine.kind === "charge") {
        throw FulfillmentError.lineNotStockAffecting(sale.id, line.saleLineId);
      }
      const unitIds = resolveLineUnits({
        sourceId: sale.id,
        sourceLineId: line.saleLineId,
        quantity: line.quantity,
        unitIds: line.unitIds,
        warrantyPolicy: saleLine.warrantyPolicy,
      });
      const base = {
        saleLineId: line.saleLineId,
        sellableId: saleLine.sellableId,
        partyId: sale.counterparty.partyId,
        quantity: line.quantity,
        unitIds,
        warrantyPolicy: saleLine.warrantyPolicy,
      };
      if (saleLine.kind === "product") {
        const stockEffect = saleLine.stockEffect;
        if (stockEffect === null) {
          throw FulfillmentError.lineNotStockAffecting(sale.id, line.saleLineId);
        }
        return resolveProductLine(sale, stockEffect, line, base);
      }
      if (line.warehouseId !== null || line.lots !== null) {
        throw FulfillmentError.invalidLine(
          `service delivery line ${line.saleLineId} cannot carry warehouseId or lots`,
        );
      }
      return Object.freeze({
        ...base,
        kind: saleLine.kind,
        articleId: null,
        warehouseId: null,
        lots: null,
      });
    }),
  );
}

function resolveProductLine(
  sale: Sale,
  stockEffect: NonNullable<Sale["lines"][number]["stockEffect"]>,
  line: Delivery["lines"][number],
  base: Omit<ResolvedDeliveryLine, "kind" | "articleId" | "warehouseId" | "lots">,
): ResolvedDeliveryLine {
  if (line.warehouseId !== stockEffect.warehouseId) {
    throw FulfillmentError.warehouseMismatch(
      sale.id,
      line.saleLineId,
      stockEffect.warehouseId,
      line.warehouseId ?? "",
    );
  }
  let lots: readonly DeliveryLot[] | null = line.lots;
  if (lots === null) {
    const declared = stockEffect.lotIds;
    if (declared !== undefined && declared.length === 1) {
      const lotId = declared[0];
      if (lotId !== undefined) {
        lots = Object.freeze([Object.freeze({ lotId, quantity: line.quantity })]);
      }
    }
  }
  const kind: DeliveryLineKind = "product";
  return Object.freeze({
    ...base,
    kind,
    articleId: stockEffect.articleId,
    warehouseId: line.warehouseId,
    lots,
  });
}

function materializeDelivery(
  delivery: Delivery,
  resolved: readonly ResolvedDeliveryLine[],
): Delivery {
  return new Delivery({
    id: delivery.id,
    saleId: delivery.saleId,
    occurredAt: delivery.occurredAt,
    lines: delivery.lines.map((line, index) => {
      const resolvedLine = resolved[index];
      if (resolvedLine === undefined) {
        throw new Error("invariant: delivery resolution is missing a line");
      }
      return new DeliveryLine({
        saleLineId: line.saleLineId,
        quantity: line.quantity,
        kind: resolvedLine.kind,
        ...(line.warehouseId === null ? {} : { warehouseId: line.warehouseId }),
        ...(line.lots === null ? {} : { lots: line.lots }),
        ...(line.unitIds === null ? {} : { unitIds: line.unitIds }),
      });
    }),
  });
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

function requireStockTarget(line: ResolvedDeliveryLine): {
  readonly articleId: string;
  readonly warehouseId: string;
} {
  if (line.articleId === null || line.warehouseId === null) {
    throw new Error("invariant: product delivery line is missing its stock target");
  }
  return { articleId: line.articleId, warehouseId: line.warehouseId };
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
    const leftKey = `${left.articleId ?? ""}\u0000${left.warehouseId ?? ""}\u0000${left.saleLineId}`;
    const rightKey = `${right.articleId ?? ""}\u0000${right.warehouseId ?? ""}\u0000${right.saleLineId}`;
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });
  const items = ordered.map((line) => {
    const target = requireStockTarget(line);
    return {
      articleId: target.articleId,
      warehouseId: target.warehouseId,
      quantity: line.quantity,
      lineId: line.saleLineId,
    };
  });
  const lots = ordered.flatMap((line) => {
    if (line.lots === null) return [];
    const target = requireStockTarget(line);
    return line.lots.map((lot) => ({
      articleId: target.articleId,
      warehouseId: target.warehouseId,
      lotId: lot.lotId,
      quantity: lot.quantity,
    }));
  });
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
