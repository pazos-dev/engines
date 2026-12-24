import { Decimal } from "@pazos-dev/money";

import {
  FulfillmentError,
  Return,
  ReturnLine,
  type DeliveryLot,
  type ReturnDirection,
} from "../../domain/fulfillment/index.js";
import { Purchase, PurchaseError } from "../../domain/purchases/index.js";
import { SaleError, type Sale } from "../../domain/sales/index.js";
import { sameReturnContent, toReturnDto } from "./mappers.js";
import type { RegisterReturnInputDto, ReturnDto } from "./dto.js";
import type {
  ResolvedReturnLine,
  ReturnContext,
  StockLotSelection,
  StockReturnItem,
  StockReturnRequest,
} from "./ports.js";
import { buildReturnOutboxMessage, buildSupplierReturnCostOutboxMessage } from "./return-outbox.js";
import { buildWarrantyGrantMessages, resolveLineUnits } from "./warranty-grant.js";

const ZERO = Decimal.fromDecimal("0");

/** Registra una devolucion fisica con movimiento de existencias, acumulado y outbox en la UoW. */
export async function registerReturn(
  context: ReturnContext,
  input: RegisterReturnInputDto,
): Promise<ReturnDto> {
  const entry = buildReturn(input);
  const existing = await context.returns.findById(entry.id);
  if (existing !== null) {
    if (!sameReturnContent(existing, entry)) {
      throw FulfillmentError.returnConflict(entry.id);
    }
    return toReturnDto(existing);
  }
  const sourceId = entry.sourceId();
  const source = await loadSource(context, entry.direction, sourceId);
  const resolved = resolveLines(entry, source);
  const returnedBefore = await assertRemaining(context, entry, resolved);
  await moveStock(context, entry, resolved);
  const insertion = await context.returnWriter.insert(entry);
  if (insertion.status === "idTaken") {
    if (!sameReturnContent(insertion.return, entry)) {
      throw FulfillmentError.returnConflict(entry.id);
    }
    return toReturnDto(insertion.return);
  }
  if (insertion.status === "overReturn") {
    throw FulfillmentError.overReturn(
      entry.direction,
      sourceId,
      insertion.sourceLineId,
      insertion.remaining.toDecimal(),
      insertion.requested.toDecimal(),
    );
  }
  if (insertion.status === "saleNotFound") {
    throw SaleError.notFound(sourceId);
  }
  if (insertion.status === "purchaseNotFound") {
    throw PurchaseError.notFound(sourceId);
  }
  if (insertion.status === "saleNotConfirmed") {
    throw FulfillmentError.saleNotConfirmed(sourceId, insertion.saleStatus);
  }
  if (insertion.status === "purchaseNotConfirmed") {
    throw FulfillmentError.purchaseNotConfirmed(sourceId, insertion.purchaseStatus);
  }
  if (insertion.status === "sourceLineNotFound") {
    throw FulfillmentError.returnSourceLineNotFound(
      entry.direction,
      sourceId,
      insertion.sourceLineId,
    );
  }
  await context.outbox.enqueue(buildReturnOutboxMessage(entry, resolved));
  for (const line of resolved) {
    if (line.warrantyPolicy === null) continue;
    for (const message of buildWarrantyGrantMessages({
      eventKind: entry.direction === "customer" ? "customer-return" : "supplier-return",
      factId: entry.id,
      factKey: "returnId",
      sourceDocumentId: sourceId,
      sourceLineId: line.sourceLineId,
      partyId: line.partyId,
      sellableId: line.sellableId,
      quantity: line.quantity,
      unitIds: line.unitIds,
      warrantyPolicy: line.warrantyPolicy,
      occurredAt: entry.occurredAt,
    })) {
      await context.outbox.enqueue(message);
    }
  }
  if (entry.direction === "supplier" && source instanceof Purchase) {
    await context.outbox.enqueue(
      buildSupplierReturnCostOutboxMessage(entry, source, resolved, returnedBefore),
    );
  }
  return toReturnDto(entry);
}

function buildReturn(input: RegisterReturnInputDto): Return {
  if (typeof input !== "object" || input === null) {
    throw FulfillmentError.invalidReturnId();
  }
  if (!Array.isArray(input.lines)) {
    throw FulfillmentError.invalidReturnLine("lines must be an array");
  }
  return new Return({
    id: input.id,
    direction: input.direction,
    saleId: input.saleId ?? null,
    purchaseId: input.purchaseId ?? null,
    reason: input.reason,
    actorId: input.actorId,
    occurredAt: input.occurredAt ?? null,
    lines: input.lines.map(
      (line) =>
        new ReturnLine({
          sourceLineId: line.sourceLineId,
          quantity: line.quantity,
          warehouseId: line.warehouseId,
          ...(line.lots === undefined ? {} : { lots: line.lots }),
          destination: line.destination,
          ...(line.unitIds === undefined ? {} : { unitIds: line.unitIds }),
        }),
    ),
  });
}

async function loadSource(
  context: ReturnContext,
  direction: ReturnDirection,
  sourceId: string,
): Promise<Sale | Purchase> {
  if (direction === "customer") {
    const sale = await context.sales.findById(sourceId);
    if (sale === null) {
      throw SaleError.notFound(sourceId);
    }
    if (sale.status !== "confirmed") {
      throw FulfillmentError.saleNotConfirmed(sourceId, sale.status);
    }
    return sale;
  }
  const purchase = await context.purchases.findById(sourceId);
  if (purchase === null) {
    throw PurchaseError.notFound(sourceId);
  }
  if (purchase.status !== "confirmed") {
    throw FulfillmentError.purchaseNotConfirmed(sourceId, purchase.status);
  }
  return purchase;
}

function resolveLines(entry: Return, source: Sale | Purchase): readonly ResolvedReturnLine[] {
  return Object.freeze(
    entry.lines.map((line) => {
      const sourceLine = source.lines.find((candidate) => candidate.lineId === line.sourceLineId);
      if (sourceLine === undefined) {
        throw FulfillmentError.returnSourceLineNotFound(
          entry.direction,
          entry.sourceId(),
          line.sourceLineId,
        );
      }
      if (sourceLine.kind !== "product" || sourceLine.stockEffect === null) {
        throw FulfillmentError.invalidReturnLineForSource(
          `source line ${line.sourceLineId} does not affect stock`,
        );
      }
      if (line.warehouseId !== sourceLine.stockEffect.warehouseId) {
        throw FulfillmentError.returnWarehouseMismatch(
          entry.sourceId(),
          line.sourceLineId,
          sourceLine.stockEffect.warehouseId,
          line.warehouseId,
        );
      }
      let lots: readonly DeliveryLot[] | null = line.lots;
      if (lots === null) {
        const declared = sourceLine.stockEffect.lotIds;
        if (declared !== undefined && declared.length === 1) {
          const lotId = declared[0];
          if (lotId !== undefined) {
            lots = Object.freeze([Object.freeze({ lotId, quantity: line.quantity })]);
          }
        }
      }
      const unitIds = resolveLineUnits({
        sourceId: source.id,
        sourceLineId: line.sourceLineId,
        quantity: line.quantity,
        unitIds: line.unitIds,
        warrantyPolicy: sourceLine.warrantyPolicy,
      });
      return Object.freeze({
        sourceLineId: line.sourceLineId,
        sellableId: sourceLine.sellableId,
        partyId: source.counterparty.partyId,
        articleId: sourceLine.stockEffect.articleId,
        warehouseId: line.warehouseId,
        quantity: line.quantity,
        lots,
        destination: line.destination,
        unitIds,
        warrantyPolicy: sourceLine.warrantyPolicy,
      });
    }),
  );
}

async function assertRemaining(
  context: ReturnContext,
  entry: Return,
  lines: readonly ResolvedReturnLine[],
): Promise<Map<string, Decimal>> {
  const sourceId = entry.sourceId();
  const base =
    entry.direction === "customer"
      ? await context.deliveries.deliveredQuantities(sourceId)
      : await context.goodsReceipts.receivedQuantities(sourceId);
  const availableBase = new Map<string, Decimal>();
  for (const item of base) {
    if ("saleLineId" in item) {
      availableBase.set(item.saleLineId, item.quantity);
    } else {
      availableBase.set(item.purchaseLineId, item.quantity);
    }
  }
  const returned = await context.returns.returnedQuantities(entry.direction, sourceId);
  const returnedByLine = new Map(returned.map((item) => [item.sourceLineId, item.quantity]));
  for (const line of lines) {
    const delivered = availableBase.get(line.sourceLineId) ?? ZERO;
    const already = returnedByLine.get(line.sourceLineId) ?? ZERO;
    const remaining = delivered.subtract(already);
    if (line.quantity.compare(remaining) > 0) {
      throw FulfillmentError.overReturn(
        entry.direction,
        sourceId,
        line.sourceLineId,
        remaining.toDecimal(),
        line.quantity.toDecimal(),
      );
    }
  }
  return returnedByLine;
}

async function moveStock(
  context: ReturnContext,
  entry: Return,
  lines: readonly ResolvedReturnLine[],
): Promise<void> {
  const request = buildStockReturnRequest(entry, lines);
  if (entry.direction === "customer") {
    await context.stock.returnCustomer(request);
  } else {
    await context.stock.returnSupplier(request);
  }
}

function buildStockReturnRequest(
  entry: Return,
  lines: readonly ResolvedReturnLine[],
): StockReturnRequest {
  const ordered = [...lines].toSorted((left, right) => {
    const leftKey = `${left.articleId}\u0000${left.warehouseId}\u0000${left.sourceLineId}`;
    const rightKey = `${right.articleId}\u0000${right.warehouseId}\u0000${right.sourceLineId}`;
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });
  const items: StockReturnItem[] = ordered.map((line) => ({
    articleId: line.articleId,
    warehouseId: line.warehouseId,
    quantity: line.quantity,
    lineId: line.sourceLineId,
    destination: line.destination,
  }));
  const lots: StockLotSelection[] = ordered.flatMap((line) =>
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
    reference: entry.id,
    reason: entry.reason,
    items: Object.freeze(items),
    ...(sortedLots.length === 0 ? {} : { lots: Object.freeze(sortedLots) }),
  };
}
