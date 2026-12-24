import test from "node:test";
import assert from "node:assert/strict";

import { FulfillmentCommands, FulfillmentQueries } from "@pazos-dev/billing-core";

import { appRole, withDatabase } from "./support/database.mjs";
import { databaseFor, scope } from "./support/configuration.mjs";
import {
  confirmedReceiptPurchase,
  goodsReceiptContext,
  receiptInput,
  receiptLine,
  runWithReceiptStock,
} from "./support/goods-receipts.mjs";
import { createFakeStock } from "../../core/tests/support/stock-fake.mjs";
import { dec } from "./support/purchases.mjs";

const NEW_TABLES = ["goods_receipts", "goods_receipt_lines", "purchase_line_receipt_totals"];

test("goods receipts RLS: isolates companies, denies empty scope and rejects cross-tenant FKs", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const db = databaseFor(app);
      const a = scope("company-a");
      const b = scope("company-b");
      const stock = createFakeStock();
      await confirmedReceiptPurchase(db, a, {
        id: "purchase-a",
        lines: [receiptLine("10.00", { quantity: dec("2") })],
      });
      await confirmedReceiptPurchase(db, b, {
        id: "purchase-b",
        lines: [receiptLine("10.00", { quantity: dec("2") })],
      });
      await runWithReceiptStock(db, stock, a, () =>
        FulfillmentCommands.registerGoodsReceipt(
          goodsReceiptContext(db, stock),
          "purchase-a",
          receiptInput({ id: "gr-a", quantity: dec("1") }),
        ),
      );
      await runWithReceiptStock(db, stock, b, () =>
        FulfillmentCommands.registerGoodsReceipt(
          goodsReceiptContext(db, stock),
          "purchase-b",
          receiptInput({ id: "gr-b", quantity: dec("1") }),
        ),
      );

      const listA = await db.unitOfWork.run(a, () =>
        FulfillmentQueries.listGoodsReceipts(db.goodsReceiptReader, { limit: 10 }),
      );
      assert.deepEqual(
        listA.items.map((entry) => entry.id),
        ["gr-a"],
      );
      const listB = await db.unitOfWork.run(b, () =>
        FulfillmentQueries.listGoodsReceipts(db.goodsReceiptReader, { limit: 10 }),
      );
      assert.deepEqual(
        listB.items.map((entry) => entry.id),
        ["gr-b"],
      );
      assert.equal(await db.unitOfWork.run(a, () => db.goodsReceiptReader.findById("gr-b")), null);
      assert.deepEqual(
        await db.unitOfWork.run(a, () => db.goodsReceiptReader.receivedQuantities("purchase-b")),
        [],
      );
      assert.equal(
        await db.unitOfWork.run(a, () =>
          FulfillmentQueries.getPurchaseFulfillmentProgress(
            db.purchaseReader,
            db.goodsReceiptReader,
            "purchase-b",
          ),
        ),
        null,
      );
      const progressA = await db.unitOfWork.run(a, () =>
        FulfillmentQueries.getPurchaseFulfillmentProgress(
          db.purchaseReader,
          db.goodsReceiptReader,
          "purchase-a",
        ),
      );
      assert.equal(progressA.status, "partial");
      assert.equal(progressA.receivedQuantity.toDecimal(), "1");

      const probe = await app.connect();
      try {
        for (const table of NEW_TABLES) {
          const counted = await probe.query(`select count(*)::int as count from billing.${table}`);
          assert.equal(counted.rows[0].count, 0, `${table} without context`);
        }
        await assert.rejects(
          probe.query(
            `insert into billing.goods_receipts (company_id, id, purchase_id)
             values ('company-a', 'no-scope', 'purchase-a')`,
          ),
          (error) => error.code === "42501",
        );
      } finally {
        probe.release();
      }

      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.goods_receipts (company_id, id, purchase_id)
               values ('company-b', 'cross-company', 'purchase-b')`,
            ),
          ),
        (error) => error.code === "42501",
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.goods_receipts (company_id, id, purchase_id)
               values ('company-a', 'cross-purchase', 'purchase-b')`,
            ),
          ),
        (error) => error.code === "23503",
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.goods_receipt_lines
                 (company_id, receipt_id, purchase_id, purchase_line_id, position, quantity,
                  warehouse_id)
               values ('company-a', 'gr-a', 'purchase-a', 'missing-line', 9, 1, 'wh-1')`,
            ),
          ),
        (error) => error.code === "23503",
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.purchase_line_receipt_totals
                 (company_id, purchase_id, purchase_line_id, received_quantity)
               values ('company-a', 'purchase-b', 'l1', 1)`,
            ),
          ),
        (error) => error.code === "23503",
      );

      const role = await admin.query(
        "select rolsuper, rolbypassrls from pg_roles where rolname = $1",
        [appRole],
      );
      assert.equal(role.rows[0].rolsuper, false);
      assert.equal(role.rows[0].rolbypassrls, false);
      for (const table of NEW_TABLES) {
        const owner = await admin.query(
          "select tableowner from pg_tables where schemaname = 'billing' and tablename = $1",
          [table],
        );
        assert.notEqual(owner.rows[0].tableowner, appRole);
      }
    },
    { appOptions: { max: 1 } },
  );
});
