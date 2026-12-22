import test from "node:test";
import assert from "node:assert/strict";

import {
  FulfillmentCommands,
  FulfillmentError,
  FulfillmentQueries,
  OutboxError,
} from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import {
  confirmedReceiptPurchase,
  costComponent,
  createFakeStock,
  goodsReceiptContext,
  receiptInput,
  receiptLine,
  runWithReceiptStock,
} from "./support/goods-receipts.mjs";
import { dec } from "./support/purchases.mjs";

test("goods receipts postgres: partial receipts round-trip, outbox in same tx and progress", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const stock = createFakeStock();
    const purchase = await confirmedReceiptPurchase(db, a, {
      id: "purchase-1",
      lines: [
        receiptLine("10.00", { lineId: "l1", quantity: dec("3") }),
        receiptLine("5.00", { lineId: "l2", quantity: dec("1"), articleId: "art-2" }),
      ],
    });
    const context = goodsReceiptContext(db, stock);
    const first = await runWithReceiptStock(db, stock, a, () =>
      FulfillmentCommands.registerGoodsReceipt(context, purchase.id, {
        id: "gr-1",
        occurredAt: new Date("2026-01-15T00:00:00.000Z"),
        lines: [
          {
            purchaseLineId: "l1",
            quantity: dec("1"),
            warehouseId: "wh-1",
            lots: [{ lotId: "lot-a", quantity: dec("1") }],
          },
          { purchaseLineId: "l2", quantity: dec("1"), warehouseId: "wh-1" },
        ],
      }),
    );
    assert.equal(first.id, "gr-1");
    const replay = await db.unitOfWork.run(a, () =>
      FulfillmentCommands.registerGoodsReceipt(context, purchase.id, {
        id: "gr-1",
        occurredAt: new Date("2026-01-15T00:00:00.000Z"),
        lines: [
          {
            purchaseLineId: "l1",
            quantity: dec("1"),
            warehouseId: "wh-1",
            lots: [{ lotId: "lot-a", quantity: dec("1") }],
          },
          { purchaseLineId: "l2", quantity: dec("1"), warehouseId: "wh-1" },
        ],
      }),
    );
    assert.equal(replay.id, "gr-1");
    const second = await runWithReceiptStock(db, stock, a, () =>
      FulfillmentCommands.registerGoodsReceipt(
        context,
        purchase.id,
        receiptInput({ id: "gr-2", purchaseLineId: "l1", quantity: dec("2") }),
      ),
    );
    assert.equal(second.lines[0].quantity.toDecimal(), "2");

    const stored = await db.unitOfWork.run(a, () => db.goodsReceiptReader.findById("gr-1"));
    assert.equal(stored.lines[0].lots[0].lotId, "lot-a");
    assert.equal(stored.lines[0].lots[0].quantity.toDecimal(), "1");
    const progress = await db.unitOfWork.run(a, () =>
      FulfillmentQueries.getPurchaseFulfillmentProgress(
        db.purchaseReader,
        db.goodsReceiptReader,
        purchase.id,
      ),
    );
    assert.equal(progress.status, "complete");
    assert.equal(progress.receivedQuantity.toDecimal(), "4");
    const page1 = await db.unitOfWork.run(a, () =>
      FulfillmentQueries.listGoodsReceipts(db.goodsReceiptReader, { limit: 1 }),
    );
    assert.deepEqual(
      page1.items.map((entry) => entry.id),
      ["gr-1"],
    );
    assert.equal(page1.nextCursor, "gr-1");
    const page2 = await db.unitOfWork.run(a, () =>
      FulfillmentQueries.listGoodsReceipts(db.goodsReceiptReader, {
        limit: 1,
        after: page1.nextCursor,
      }),
    );
    assert.deepEqual(
      page2.items.map((entry) => entry.id),
      ["gr-2"],
    );
    const filtered = await db.unitOfWork.run(a, () =>
      FulfillmentQueries.listGoodsReceipts(db.goodsReceiptReader, {
        limit: 10,
        purchaseId: purchase.id,
      }),
    );
    assert.equal(filtered.items.length, 2);

    const counts = await admin.query(
      `select
         (select count(*)::int from billing.goods_receipts where company_id = 'company-a') as receipts,
         (select count(*)::int from billing.goods_receipt_lines where company_id = 'company-a') as lines,
         (select count(*)::int from billing.purchase_line_receipt_totals
           where company_id = 'company-a') as totals,
         (select count(*)::int from billing.outbox_message
           where company_id = 'company-a' and topic = 'billing.goods-received') as received,
         (select count(*)::int from billing.outbox_message
           where company_id = 'company-a' and topic = 'billing.cost-recorded') as costs`,
    );
    assert.deepEqual(counts.rows[0], { receipts: 2, lines: 3, totals: 2, received: 2, costs: 2 });
    const total = await admin.query(
      `select received_quantity::text as received_quantity
         from billing.purchase_line_receipt_totals
        where company_id = 'company-a' and purchase_id = 'purchase-1' and purchase_line_id = 'l1'`,
    );
    assert.equal(total.rows[0].received_quantity, "3");
    const messages = await admin.query(
      `select topic, aggregate_id, idempotency_key, payload
         from billing.outbox_message
        where company_id = 'company-a' and id in
          ('goods-received:gr-1', 'cost-recorded:gr-1')
        order by topic asc`,
    );
    assert.equal(messages.rows.length, 2);
    const cost = messages.rows.find((row) => row.topic === "billing.cost-recorded");
    assert.equal(cost.aggregate_id, "gr-1");
    assert.equal(cost.idempotency_key, "goods-receipt:gr-1:cost-recorded");
    assert.equal(cost.payload.payloadVersion, 1);
    assert.equal(cost.payload.purchaseId, "purchase-1");
    assert.equal(cost.payload.receiptId, "gr-1");
    assert.equal(cost.payload.lines[0].articleId, "art-1");
    assert.equal(cost.payload.lines[0].lots[0].lotId, "lot-a");
  });
});

test("goods receipts postgres: outbox failure rolls back receipt, totals, lines and stock", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const stock = createFakeStock();
    const purchase = await confirmedReceiptPurchase(db, a, {
      id: "purchase-rb",
      lines: [receiptLine("10.00", { quantity: dec("2") })],
    });
    await db.unitOfWork.run(a, () =>
      db.outbox.enqueue({
        id: "cost-recorded:gr-blocked",
        topic: "billing.cost-recorded",
        aggregateId: "gr-blocked",
        idempotencyKey: "goods-receipt:gr-blocked:cost-recorded",
        payload: { payloadVersion: 1, blocker: true },
      }),
    );
    const before = await admin.query(
      `select
         (select count(*)::int from billing.goods_receipts) as receipts,
         (select count(*)::int from billing.goods_receipt_lines) as lines,
         (select count(*)::int from billing.purchase_line_receipt_totals) as totals,
         (select count(*)::int from billing.outbox_message) as outbox`,
    );
    await assert.rejects(
      () =>
        runWithReceiptStock(db, stock, a, () =>
          FulfillmentCommands.registerGoodsReceipt(
            goodsReceiptContext(db, stock),
            purchase.id,
            receiptInput({ id: "gr-blocked", quantity: dec("2") }),
          ),
        ),
      (error) => error instanceof OutboxError && error.code === "OUTBOX_DUPLICATE_MESSAGE",
    );
    const after = await admin.query(
      `select
         (select count(*)::int from billing.goods_receipts) as receipts,
         (select count(*)::int from billing.goods_receipt_lines) as lines,
         (select count(*)::int from billing.purchase_line_receipt_totals) as totals,
         (select count(*)::int from billing.outbox_message) as outbox`,
    );
    assert.deepEqual(after.rows[0], before.rows[0]);
    assert.equal(stock.physical("art-1", "wh-1").toDecimal(), "0");
    const progress = await db.unitOfWork.run(a, () =>
      FulfillmentQueries.getPurchaseFulfillmentProgress(
        db.purchaseReader,
        db.goodsReceiptReader,
        purchase.id,
      ),
    );
    assert.equal(progress.status, "pending");
    assert.equal(progress.pendingQuantity.toDecimal(), "2");
  });
});

test("goods receipts postgres: cost payload conserves minor units across receipts", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const stock = createFakeStock();
    const purchase = await confirmedReceiptPurchase(db, a, {
      id: "purchase-cost",
      lines: [receiptLine("10.00", { quantity: dec("3") })],
      costComponents: [costComponent("freight", "1.00", "l1")],
    });
    for (const id of ["gr-1", "gr-2", "gr-3"]) {
      await runWithReceiptStock(db, stock, a, () =>
        FulfillmentCommands.registerGoodsReceipt(
          goodsReceiptContext(db, stock),
          purchase.id,
          receiptInput({ id, quantity: dec("1") }),
        ),
      );
    }
    const rows = await admin.query(
      `select payload from billing.outbox_message
        where company_id = 'company-a' and topic = 'billing.cost-recorded'
        order by id asc`,
    );
    assert.equal(rows.rows.length, 3);
    const costs = rows.rows.map((row) => row.payload.lines[0].cost.minorUnits);
    assert.deepEqual(costs, ["1033", "1034", "1033"]);
    const total = rows.rows.reduce(
      (sum, row) => sum + BigInt(row.payload.lines[0].cost.minorUnits),
      0n,
    );
    assert.equal(total, 3100n);
    await assert.rejects(
      () =>
        runWithReceiptStock(db, stock, a, () =>
          FulfillmentCommands.registerGoodsReceipt(
            goodsReceiptContext(db, stock),
            purchase.id,
            receiptInput({ id: "gr-4", quantity: dec("1") }),
          ),
        ),
      (error) => error instanceof FulfillmentError && error.name === "OverReceiptError",
    );
  });
});
