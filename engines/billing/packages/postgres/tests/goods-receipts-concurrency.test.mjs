import test from "node:test";
import assert from "node:assert/strict";

import { FulfillmentCommands } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import {
  confirmedReceiptPurchase,
  costComponent,
  goodsReceiptContext,
  receiptInput,
  receiptLine,
} from "./support/goods-receipts.mjs";
import { createFakeStock } from "../../core/tests/support/stock-fake.mjs";
import { dec } from "./support/purchases.mjs";

test("goods receipts concurrency: concurrent receipts cannot over-receive a purchase line", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const firstDb = databaseFor(app);
      const secondDb = databaseFor(app);
      const a = scope("company-a");
      const stock = createFakeStock();
      await confirmedReceiptPurchase(firstDb, a, {
        id: "purchase-concurrent",
        lines: [receiptLine("10.00", { quantity: dec("3") })],
      });
      const results = await Promise.allSettled([
        firstDb.unitOfWork.run(a, () =>
          FulfillmentCommands.registerGoodsReceipt(
            goodsReceiptContext(firstDb, stock),
            "purchase-concurrent",
            receiptInput({ id: "gr-a", quantity: dec("2") }),
          ),
        ),
        secondDb.unitOfWork.run(a, () =>
          FulfillmentCommands.registerGoodsReceipt(
            goodsReceiptContext(secondDb, stock),
            "purchase-concurrent",
            receiptInput({ id: "gr-b", quantity: dec("2") }),
          ),
        ),
      ]);
      const fulfilled = results.filter((entry) => entry.status === "fulfilled");
      const rejected = results.filter((entry) => entry.status === "rejected");
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.equal(rejected[0].reason.name, "OverReceiptError");
      const counts = await admin.query(
        `select
           (select count(*)::int from billing.goods_receipts) as receipts,
           (select count(*)::int from billing.goods_receipt_lines) as lines,
           (select received_quantity::text from billing.purchase_line_receipt_totals
             where purchase_id = 'purchase-concurrent') as received,
           (select count(*)::int from billing.outbox_message) as outbox`,
      );
      assert.deepEqual(counts.rows[0], { receipts: 1, lines: 1, received: "2", outbox: 2 });
    },
    { appOptions: { max: 4 } },
  );
});

test("goods receipts concurrency: concurrent retry records one receipt and one cost effect", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const firstDb = databaseFor(app);
      const secondDb = databaseFor(app);
      const a = scope("company-a");
      const stock = createFakeStock();
      await confirmedReceiptPurchase(firstDb, a, {
        id: "purchase-retry",
        lines: [receiptLine("10.00", { quantity: dec("2") })],
      });
      const results = await Promise.all([
        firstDb.unitOfWork.run(a, () =>
          FulfillmentCommands.registerGoodsReceipt(
            goodsReceiptContext(firstDb, stock),
            "purchase-retry",
            receiptInput({ id: "gr-same", quantity: dec("1") }),
          ),
        ),
        secondDb.unitOfWork.run(a, () =>
          FulfillmentCommands.registerGoodsReceipt(
            goodsReceiptContext(secondDb, stock),
            "purchase-retry",
            receiptInput({ id: "gr-same", quantity: dec("1") }),
          ),
        ),
      ]);
      assert.equal(results[0].id, "gr-same");
      assert.equal(results[1].id, "gr-same");
      const counts = await admin.query(
        `select
           (select count(*)::int from billing.goods_receipts) as receipts,
           (select count(*)::int from billing.goods_receipt_lines) as lines,
           (select received_quantity::text from billing.purchase_line_receipt_totals
             where purchase_id = 'purchase-retry') as received,
           (select count(*)::int from billing.outbox_message) as outbox`,
      );
      assert.deepEqual(counts.rows[0], { receipts: 1, lines: 1, received: "1", outbox: 2 });
      assert.equal(stock.physical("art-1", "wh-1").toDecimal(), "1");
    },
    { appOptions: { max: 4 } },
  );
});

test("goods receipts concurrency: full concurrent receipts conserve cost across whichever commits first", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const firstDb = databaseFor(app);
      const secondDb = databaseFor(app);
      const a = scope("company-a");
      const stock = createFakeStock();
      await confirmedReceiptPurchase(firstDb, a, {
        id: "purchase-cost-concurrent",
        lines: [receiptLine("10.00", { quantity: dec("3") })],
        costComponents: [costComponent("freight", "1.00", "l1")],
      });
      const results = await Promise.all([
        firstDb.unitOfWork.run(a, () =>
          FulfillmentCommands.registerGoodsReceipt(
            goodsReceiptContext(firstDb, stock),
            "purchase-cost-concurrent",
            receiptInput({ id: "gr-1", quantity: dec("1") }),
          ),
        ),
        secondDb.unitOfWork.run(a, () =>
          FulfillmentCommands.registerGoodsReceipt(
            goodsReceiptContext(secondDb, stock),
            "purchase-cost-concurrent",
            receiptInput({ id: "gr-2", quantity: dec("2") }),
          ),
        ),
      ]);
      assert.equal(results.length, 2);
      const rows = await admin.query(
        `select id, payload from billing.outbox_message
          where topic = 'billing.cost-recorded' order by id asc`,
      );
      assert.equal(rows.rows.length, 2);
      const total = rows.rows.reduce(
        (sum, row) => sum + BigInt(row.payload.lines[0].cost.minorUnits),
        0n,
      );
      assert.equal(total, 3100n);
      const cumulative = rows.rows
        .map((row) => row.payload.lines[0].cumulativeReceivedQuantity)
        .toSorted();
      const validOrders = [
        ["1", "3"],
        ["2", "3"],
      ];
      assert.ok(
        validOrders.some(
          (valid) =>
            cumulative.length === valid.length &&
            cumulative.every((value, index) => value === valid[index]),
        ),
        `unexpected cumulative received quantities: ${JSON.stringify(cumulative)}`,
      );
    },
    { appOptions: { max: 4 } },
  );
});
