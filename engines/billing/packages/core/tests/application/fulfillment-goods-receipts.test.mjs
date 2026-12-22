import test from "node:test";
import assert from "node:assert/strict";

import { FulfillmentCommands, FulfillmentError, FulfillmentQueries } from "../../dist/index.js";
import { assertDomainError } from "../support/fixtures.mjs";
import { createGoodsReceiptEnvironment } from "../support/goods-receipt-fakes.mjs";
import {
  confirmedReceiptPurchase,
  dec,
  goodsReceiptInput,
  receiptPurchaseLine,
} from "../support/goods-receipt-fixtures.mjs";

test("goods receipts: partial receipts move stock, emit outbox and derive purchase progress", async () => {
  const env = createGoodsReceiptEnvironment();
  const purchase = await confirmedReceiptPurchase(env, {
    id: "purchase-1",
    lines: [
      receiptPurchaseLine("10.00", { lineId: "l1", quantity: dec("3") }),
      receiptPurchaseLine("5.00", {
        lineId: "l2",
        quantity: dec("1"),
        articleId: "art-2",
      }),
    ],
  });
  assert.equal(purchase.status, "confirmed");
  const first = await env.transaction(() =>
    FulfillmentCommands.registerGoodsReceipt(env.context, purchase.id, {
      id: "gr-1",
      invoiceId: "invoice-1",
      occurredAt: new Date("2026-01-15T00:00:00.000Z"),
      lines: [
        { purchaseLineId: "l1", quantity: dec("1"), warehouseId: "wh-1" },
        { purchaseLineId: "l2", quantity: dec("1"), warehouseId: "wh-1" },
      ],
    }),
  );
  assert.equal(first.id, "gr-1");
  assert.equal(first.purchaseId, "purchase-1");
  assert.equal(first.invoiceId, "invoice-1");
  assert.equal(first.lines.length, 2);
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "1");
  assert.equal(env.stock.physical("art-2", "wh-1").toDecimal(), "1");
  assert.equal(env.outbox.messages.length, 2);
  const received = env.outbox.messages.find(
    (message) => message.topic === "billing.goods-received",
  );
  const cost = env.outbox.messages.find((message) => message.topic === "billing.cost-recorded");
  assert.ok(received);
  assert.ok(cost);
  assert.equal(received.aggregateId, "gr-1");
  assert.equal(received.idempotencyKey, "goods-receipt:gr-1:received");
  assert.equal(received.payload.payloadVersion, 1);
  assert.equal(received.payload.receiptId, "gr-1");
  assert.equal(received.payload.purchaseId, "purchase-1");
  assert.equal(received.payload.invoiceId, "invoice-1");
  assert.equal(received.payload.occurredAt, "2026-01-15T00:00:00.000Z");
  assert.deepEqual(
    received.payload.lines.map((line) => [line.purchaseLineId, line.quantity]),
    [
      ["l1", "1"],
      ["l2", "1"],
    ],
  );
  assert.equal(cost.aggregateId, "gr-1");
  assert.equal(cost.idempotencyKey, "goods-receipt:gr-1:cost-recorded");
  assert.equal(cost.payload.payloadVersion, 1);
  assert.equal(cost.payload.purchaseId, "purchase-1");
  assert.equal(cost.payload.receiptId, "gr-1");
  assert.equal(cost.payload.invoiceId, "invoice-1");
  assert.equal(cost.payload.quoteId, null);
  assert.equal(cost.payload.lines.length, 2);
  assert.equal(cost.payload.lines[0].purchaseLineId, "l1");

  const partial = await FulfillmentQueries.getPurchaseFulfillmentProgress(
    env.purchases.purchaseReader,
    env.goodsReceipts.goodsReceiptReader,
    purchase.id,
  );
  assert.equal(partial.status, "partial");
  assert.deepEqual(
    partial.lines.map((line) => [
      line.purchaseLineId,
      line.orderedQuantity.toDecimal(),
      line.receivedQuantity.toDecimal(),
      line.pendingQuantity.toDecimal(),
      line.status,
    ]),
    [
      ["l1", "3", "1", "2", "partial"],
      ["l2", "1", "1", "0", "complete"],
    ],
  );

  const second = await env.transaction(() =>
    FulfillmentCommands.registerGoodsReceipt(
      env.context,
      purchase.id,
      goodsReceiptInput({ id: "gr-2", purchaseLineId: "l1", quantity: dec("2") }),
    ),
  );
  assert.equal(second.lines[0].quantity.toDecimal(), "2");
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "3");
  assert.equal(env.outbox.messages.length, 4);
  const complete = await FulfillmentQueries.getPurchaseFulfillmentProgress(
    env.purchases.purchaseReader,
    env.goodsReceipts.goodsReceiptReader,
    purchase.id,
  );
  assert.equal(complete.status, "complete");
  assert.equal(complete.pendingQuantity.toDecimal(), "0");

  const page1 = await FulfillmentQueries.listGoodsReceipts(env.goodsReceipts.goodsReceiptReader, {
    limit: 1,
  });
  assert.deepEqual(
    page1.items.map((entry) => entry.id),
    ["gr-1"],
  );
  assert.equal(page1.nextCursor, "gr-1");
  const page2 = await FulfillmentQueries.listGoodsReceipts(env.goodsReceipts.goodsReceiptReader, {
    limit: 1,
    after: page1.nextCursor,
  });
  assert.deepEqual(
    page2.items.map((entry) => entry.id),
    ["gr-2"],
  );
  assert.equal(page2.nextCursor, null);
  const filtered = await FulfillmentQueries.listGoodsReceipts(
    env.goodsReceipts.goodsReceiptReader,
    { limit: 10, purchaseId: purchase.id },
  );
  assert.equal(filtered.items.length, 2);
  await assert.rejects(
    () =>
      FulfillmentQueries.listGoodsReceipts(env.goodsReceipts.goodsReceiptReader, {
        limit: 10,
        purchaseId: " ",
      }),
    (error) => assertDomainError(error, "InvalidGoodsReceiptFilterError", FulfillmentError),
  );
  assert.equal(
    await FulfillmentQueries.getPurchaseFulfillmentProgress(
      env.purchases.purchaseReader,
      env.goodsReceipts.goodsReceiptReader,
      "missing",
    ),
    null,
  );
});

test("goods receipts: explicit lots persist to stock and omitted lots stay inventory-controlled", async () => {
  const env = createGoodsReceiptEnvironment();
  const purchase = await confirmedReceiptPurchase(env, {
    id: "purchase-lots",
    lines: [
      receiptPurchaseLine("10.00", { lineId: "l1", quantity: dec("2") }),
      receiptPurchaseLine("10.00", {
        lineId: "l2",
        quantity: dec("1"),
        articleId: "art-2",
      }),
    ],
  });
  const receipt = await env.transaction(() =>
    FulfillmentCommands.registerGoodsReceipt(env.context, purchase.id, {
      id: "gr-lots",
      lines: [
        {
          purchaseLineId: "l1",
          quantity: dec("2"),
          warehouseId: "wh-1",
          lots: [
            { lotId: "lot-a", quantity: dec("1") },
            { lotId: "lot-b", quantity: dec("1") },
          ],
        },
        { purchaseLineId: "l2", quantity: dec("1"), warehouseId: "wh-1" },
      ],
    }),
  );
  assert.equal(receipt.lines[0].lots.length, 2);
  assert.deepEqual(
    env.stock.lots("art-1", "wh-1").map((lot) => [lot.lotId, lot.quantity.toDecimal()]),
    [
      ["lot-a", "1"],
      ["lot-b", "1"],
    ],
  );
  assert.deepEqual(
    env.stock.lots("art-2", "wh-1").map((lot) => [lot.lotId, lot.quantity.toDecimal()]),
    [[null, "1"]],
  );
  const received = env.outbox.messages.find(
    (message) => message.topic === "billing.goods-received",
  );
  assert.deepEqual(
    received.payload.lines[0].lots.map((lot) => [lot.lotId, lot.quantity]),
    [
      ["lot-a", "1"],
      ["lot-b", "1"],
    ],
  );
  assert.equal(received.payload.lines[1].lots, null);
});
