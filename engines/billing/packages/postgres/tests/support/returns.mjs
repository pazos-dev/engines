import { FulfillmentCommands } from "@pazos-dev/billing-core";

import { createFakeStock } from "../../../core/tests/support/stock-fake.mjs";
import { confirmedStockSale, deliveryInput, fulfillmentContext } from "./fulfillment.mjs";
import {
  confirmedReceiptPurchase,
  goodsReceiptContext,
  receiptInput,
  receiptLine,
} from "./goods-receipts.mjs";
import { dec, money } from "./sales.mjs";

export { createFakeStock, dec, money };

export function returnContext(db, stock) {
  return {
    sales: db.saleReader,
    purchases: db.purchaseReader,
    deliveries: db.deliveryReader,
    goodsReceipts: db.goodsReceiptReader,
    returns: db.returnReader,
    returnWriter: db.returnWriter,
    stock,
    outbox: db.outbox,
  };
}

export async function deliveredStockSale(db, scope, stock, overrides = {}) {
  stock.seedStock({
    articleId: overrides.articleId ?? "art-1",
    warehouseId: overrides.warehouseId ?? "wh-1",
    quantity: overrides.stock ?? dec("5"),
  });
  const sale = await confirmedStockSale(db, scope, stock, overrides);
  const deliveryId = overrides.deliveryId ?? "del-1";
  await db.unitOfWork.run(scope, () =>
    FulfillmentCommands.registerDelivery(
      fulfillmentContext(db, stock),
      sale.id,
      deliveryInput({
        id: deliveryId,
        saleLineId: overrides.saleLineId ?? "l1",
        quantity: overrides.delivered ?? overrides.quantity ?? dec("3"),
        ...(overrides.lots === undefined ? {} : { lots: overrides.lots }),
      }),
    ),
  );
  return sale;
}

export async function receivedPurchase(db, scope, stock, overrides = {}) {
  const purchase = await confirmedReceiptPurchase(db, scope, {
    ...overrides,
    lines: overrides.lines ?? [
      receiptLine(overrides.price ?? "10.00", {
        lineId: overrides.sourceLineId ?? "l1",
        quantity: overrides.quantity ?? dec("3"),
      }),
    ],
  });
  await db.unitOfWork.run(scope, () =>
    FulfillmentCommands.registerGoodsReceipt(
      goodsReceiptContext(db, stock),
      purchase.id,
      receiptInput({
        id: overrides.receiptId ?? "gr-1",
        purchaseLineId: overrides.purchaseLineId ?? "l1",
        quantity: overrides.received ?? overrides.quantity ?? dec("3"),
        ...(overrides.lots === undefined ? {} : { lots: overrides.lots }),
      }),
    ),
  );
  return purchase;
}

export function returnInput(overrides = {}) {
  const direction = overrides.direction ?? "customer";
  return {
    id: overrides.id ?? "ret-1",
    direction,
    ...(direction === "customer"
      ? { saleId: overrides.saleId ?? "sale-1" }
      : { purchaseId: overrides.purchaseId ?? "purchase-1" }),
    reason: overrides.reason ?? "damaged",
    actorId: overrides.actorId ?? "actor-1",
    ...(overrides.occurredAt === undefined ? {} : { occurredAt: overrides.occurredAt }),
    lines: overrides.lines ?? [
      {
        sourceLineId: overrides.sourceLineId ?? "l1",
        quantity: overrides.quantity ?? dec("1"),
        warehouseId: overrides.warehouseId ?? "wh-1",
        destination: overrides.destination ?? "quarantine",
        ...(overrides.lots === undefined ? {} : { lots: overrides.lots }),
      },
    ],
  };
}
