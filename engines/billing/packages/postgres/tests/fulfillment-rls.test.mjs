import test from "node:test";
import assert from "node:assert/strict";

import { FulfillmentCommands, FulfillmentQueries } from "@pazos-dev/billing-core";

import { appRole, withDatabase } from "./support/database.mjs";
import { databaseFor, scope } from "./support/configuration.mjs";
import {
  confirmedStockSale,
  createFakeStock,
  deliveryInput,
  fulfillmentContext,
  runWithStock,
} from "./support/fulfillment.mjs";
import { dec } from "./support/sales.mjs";

const NEW_TABLES = ["deliveries", "delivery_lines", "sale_line_delivery_totals"];

test("fulfillment RLS: isolates companies, denies empty scope and rejects cross-tenant FKs", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const db = databaseFor(app);
      const a = scope("company-a");
      const b = scope("company-b");
      const stock = createFakeStock();
      stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("10") });

      await confirmedStockSale(db, a, stock, { id: "sale-a", quantity: dec("2") });
      await confirmedStockSale(db, b, stock, { id: "sale-b", quantity: dec("2") });
      await runWithStock(db, stock, a, () =>
        FulfillmentCommands.registerDelivery(
          fulfillmentContext(db, stock),
          "sale-a",
          deliveryInput({ id: "del-a", quantity: dec("1") }),
        ),
      );
      await runWithStock(db, stock, b, () =>
        FulfillmentCommands.registerDelivery(
          fulfillmentContext(db, stock),
          "sale-b",
          deliveryInput({ id: "del-b", quantity: dec("1") }),
        ),
      );

      const deliveryA = await db.unitOfWork.run(a, () =>
        FulfillmentQueries.listDeliveries(db.deliveryReader, { limit: 10 }),
      );
      assert.deepEqual(
        deliveryA.items.map((entry) => entry.id),
        ["del-a"],
      );
      const deliveryB = await db.unitOfWork.run(b, () =>
        FulfillmentQueries.listDeliveries(db.deliveryReader, { limit: 10 }),
      );
      assert.deepEqual(
        deliveryB.items.map((entry) => entry.id),
        ["del-b"],
      );
      assert.equal(await db.unitOfWork.run(a, () => db.deliveryReader.findById("del-b")), null);
      assert.equal(
        await db.unitOfWork.run(a, () =>
          FulfillmentQueries.getFulfillmentProgress(db.saleReader, db.deliveryReader, "sale-b"),
        ),
        null,
      );
      const progressA = await db.unitOfWork.run(a, () =>
        FulfillmentQueries.getFulfillmentProgress(db.saleReader, db.deliveryReader, "sale-a"),
      );
      assert.equal(progressA.status, "partial");
      assert.equal(progressA.deliveredQuantity.toDecimal(), "1");

      const probe = await app.connect();
      try {
        for (const table of NEW_TABLES) {
          const counted = await probe.query(`select count(*)::int as count from billing.${table}`);
          assert.equal(counted.rows[0].count, 0, `${table} without context`);
        }
        await assert.rejects(
          probe.query(
            `insert into billing.deliveries (company_id, id, sale_id)
             values ('company-a', 'no-scope', 'sale-a')`,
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
              `insert into billing.deliveries (company_id, id, sale_id)
               values ('company-b', 'cross-company', 'sale-b')`,
            ),
          ),
        (error) => error.code === "42501",
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.deliveries (company_id, id, sale_id)
               values ('company-a', 'cross-sale', 'sale-b')`,
            ),
          ),
        (error) => error.code === "23503",
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.delivery_lines
                 (company_id, delivery_id, sale_id, sale_line_id, position, quantity, warehouse_id)
               values ('company-a', 'del-a', 'sale-a', 'missing-line', 9, 1, 'wh-1')`,
            ),
          ),
        (error) => error.code === "23503",
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.sale_line_delivery_totals
                 (company_id, sale_id, sale_line_id, delivered_quantity)
               values ('company-a', 'sale-b', 'l1', 1)`,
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
