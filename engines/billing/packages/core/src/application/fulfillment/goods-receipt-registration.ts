import { Decimal } from "@pazos-dev/money";

import {
  FulfillmentError,
  GoodsReceipt,
  GoodsReceiptLine,
  type DeliveryLot,
} from "../../domain/fulfillment/index.js";
import { PurchaseError, type Purchase } from "../../domain/purchases/index.js";
import { allocateReceiptCosts } from "./goods-receipt-cost.js";
import { buildWarrantyGrantMessages, resolveLineUnits } from "./warranty-grant.js";
import {
  buildCostRecordedOutboxMessage,
  buildGoodsReceivedOutboxMessage,
} from "./goods-receipt-outbox.js";
import { sameGoodsReceiptContent, toGoodsReceiptDto } from "./mappers.js";
import type { GoodsReceiptDto, RegisterGoodsReceiptInputDto } from "./dto.js";
import type {
  GoodsReceiptContext,
  ResolvedGoodsReceiptLine,
  StockReceiveItem,
  StockReceiveRequest,
} from "./ports.js";

const ZERO = Decimal.fromDecimal("0");

/** Registra una recepcion parcial o total con entrada efectiva, costo y outbox en la UoW activa. */
export async function registerGoodsReceipt(
  context: GoodsReceiptContext,
  rawPurchaseId: string,
  input: RegisterGoodsReceiptInputDto,
): Promise<GoodsReceiptDto> {
  const purchaseId = requirePurchaseId(rawPurchaseId);
  const receipt = buildGoodsReceipt(purchaseId, input);
  const existing = await context.goodsReceipts.findById(receipt.id);
  if (existing !== null) {
    if (!sameGoodsReceiptContent(existing, receipt)) {
      throw FulfillmentError.goodsReceiptConflict(receipt.id);
    }
    return toGoodsReceiptDto(existing);
  }
  const purchase = await context.purchases.findById(purchaseId);
  if (purchase === null) {
    throw PurchaseError.notFound(purchaseId);
  }
  if (purchase.status !== "confirmed") {
    throw FulfillmentError.purchaseNotConfirmed(purchaseId, purchase.status);
  }
  const resolved = resolveLines(purchase, receipt);
  await assertRemaining(context, purchase, resolved);
  await context.stock.receive(buildReceiveRequest(receipt, resolved));
  const insertion = await context.goodsReceiptWriter.insert(receipt);
  if (insertion.status === "idTaken") {
    if (!sameGoodsReceiptContent(insertion.receipt, receipt)) {
      throw FulfillmentError.goodsReceiptConflict(receipt.id);
    }
    return toGoodsReceiptDto(insertion.receipt);
  }
  if (insertion.status === "overReceipt") {
    throw FulfillmentError.overReceipt(
      purchaseId,
      insertion.purchaseLineId,
      insertion.remaining.toDecimal(),
      insertion.requested.toDecimal(),
    );
  }
  if (insertion.status === "purchaseNotConfirmed") {
    throw FulfillmentError.purchaseNotConfirmed(purchaseId, insertion.purchaseStatus);
  }
  if (insertion.status === "purchaseNotFound") {
    throw PurchaseError.notFound(purchaseId);
  }
  if (insertion.status === "purchaseLineNotFound") {
    throw FulfillmentError.goodsReceiptPurchaseLineNotFound(purchaseId, insertion.purchaseLineId);
  }
  const costs = allocateReceiptCosts(purchase, receipt, insertion.previousReceived);
  await context.outbox.enqueue(buildGoodsReceivedOutboxMessage(receipt, purchase, resolved));
  await context.outbox.enqueue(
    buildCostRecordedOutboxMessage(receipt, purchase, resolved, costs, insertion.previousReceived),
  );
  for (const line of resolved) {
    if (line.warrantyPolicy === null) continue;
    for (const message of buildWarrantyGrantMessages({
      eventKind: "goods-receipt",
      factId: receipt.id,
      factKey: "receiptId",
      sourceDocumentId: purchase.id,
      sourceLineId: line.purchaseLineId,
      partyId: line.partyId,
      sellableId: line.sellableId,
      quantity: line.quantity,
      unitIds: line.unitIds,
      warrantyPolicy: line.warrantyPolicy,
      occurredAt: receipt.occurredAt,
    })) {
      await context.outbox.enqueue(message);
    }
  }
  return toGoodsReceiptDto(receipt);
}

function requirePurchaseId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw PurchaseError.invalidId();
  }
  return value.trim();
}

function buildGoodsReceipt(purchaseId: string, input: RegisterGoodsReceiptInputDto): GoodsReceipt {
  if (typeof input !== "object" || input === null) {
    throw FulfillmentError.invalidGoodsReceiptId();
  }
  if (!Array.isArray(input.lines)) {
    throw FulfillmentError.invalidGoodsReceiptLine("lines must be an array");
  }
  return new GoodsReceipt({
    id: input.id,
    purchaseId,
    invoiceId: input.invoiceId ?? null,
    occurredAt: input.occurredAt ?? null,
    lines: input.lines.map(
      (line) =>
        new GoodsReceiptLine({
          purchaseLineId: line.purchaseLineId,
          quantity: line.quantity,
          warehouseId: line.warehouseId,
          ...(line.lots === undefined ? {} : { lots: line.lots }),
          ...(line.unitIds === undefined ? {} : { unitIds: line.unitIds }),
        }),
    ),
  });
}

function resolveLines(
  purchase: Purchase,
  receipt: GoodsReceipt,
): readonly ResolvedGoodsReceiptLine[] {
  return Object.freeze(
    receipt.lines.map((line) => {
      const purchaseLine = purchase.lines.find((entry) => entry.lineId === line.purchaseLineId);
      if (purchaseLine === undefined) {
        throw FulfillmentError.goodsReceiptPurchaseLineNotFound(purchase.id, line.purchaseLineId);
      }
      if (purchaseLine.kind !== "product" || purchaseLine.stockEffect === null) {
        throw FulfillmentError.goodsReceiptLineNotStockAffecting(purchase.id, line.purchaseLineId);
      }
      if (line.warehouseId !== purchaseLine.stockEffect.warehouseId) {
        throw FulfillmentError.goodsReceiptWarehouseMismatch(
          purchase.id,
          line.purchaseLineId,
          purchaseLine.stockEffect.warehouseId,
          line.warehouseId,
        );
      }
      let lots: readonly DeliveryLot[] | null = line.lots;
      if (lots === null) {
        const declared = purchaseLine.stockEffect.lotIds;
        if (declared !== undefined && declared.length === 1) {
          const lotId = declared[0];
          if (lotId !== undefined) {
            lots = Object.freeze([Object.freeze({ lotId, quantity: line.quantity })]);
          }
        }
      }
      const unitIds = resolveLineUnits({
        sourceId: purchase.id,
        sourceLineId: line.purchaseLineId,
        quantity: line.quantity,
        unitIds: line.unitIds,
        warrantyPolicy: purchaseLine.warrantyPolicy,
      });
      return Object.freeze({
        purchaseLineId: line.purchaseLineId,
        sellableId: purchaseLine.sellableId,
        partyId: purchase.counterparty.partyId,
        articleId: purchaseLine.stockEffect.articleId,
        warehouseId: line.warehouseId,
        quantity: line.quantity,
        lots,
        unitIds,
        warrantyPolicy: purchaseLine.warrantyPolicy,
      });
    }),
  );
}

async function assertRemaining(
  context: GoodsReceiptContext,
  purchase: Purchase,
  lines: readonly ResolvedGoodsReceiptLine[],
): Promise<void> {
  const totals = await context.goodsReceipts.receivedQuantities(purchase.id);
  const receivedByLine = new Map(totals.map((entry) => [entry.purchaseLineId, entry.quantity]));
  for (const line of lines) {
    const purchaseLine = purchase.lines.find((entry) => entry.lineId === line.purchaseLineId);
    if (purchaseLine === undefined) {
      throw FulfillmentError.goodsReceiptPurchaseLineNotFound(purchase.id, line.purchaseLineId);
    }
    const received = receivedByLine.get(line.purchaseLineId) ?? ZERO;
    const remaining = purchaseLine.quantity.subtract(received);
    if (line.quantity.compare(remaining) > 0) {
      throw FulfillmentError.overReceipt(
        purchase.id,
        line.purchaseLineId,
        remaining.toDecimal(),
        line.quantity.toDecimal(),
      );
    }
  }
}

function buildReceiveRequest(
  receipt: GoodsReceipt,
  lines: readonly ResolvedGoodsReceiptLine[],
): StockReceiveRequest {
  const ordered = [...lines].toSorted((left, right) => {
    const leftKey = `${left.articleId}\u0000${left.warehouseId}\u0000${left.purchaseLineId}`;
    const rightKey = `${right.articleId}\u0000${right.warehouseId}\u0000${right.purchaseLineId}`;
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });
  const items: StockReceiveItem[] = [];
  for (const line of ordered) {
    if (line.lots === null) {
      items.push({
        articleId: line.articleId,
        warehouseId: line.warehouseId,
        quantity: line.quantity,
        lineId: line.purchaseLineId,
        lotId: null,
      });
      continue;
    }
    for (const lot of line.lots) {
      items.push({
        articleId: line.articleId,
        warehouseId: line.warehouseId,
        quantity: lot.quantity,
        lineId: line.purchaseLineId,
        lotId: lot.lotId,
      });
    }
  }
  return { reference: receipt.id, items: Object.freeze(items) };
}
