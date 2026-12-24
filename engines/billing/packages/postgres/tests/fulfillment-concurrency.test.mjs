import test from "node:test";
import assert from "node:assert/strict";

import { FulfillmentCommands, FulfillmentError } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import {
  confirmedStockSale,
  createFakeStock,
  deliveryInput,
  fulfillmentContext,
} from "./support/fulfillment.mjs";
import { dec } from "./support/sales.mjs";

test("fulfillment concurrency: concurrent deliveries cannot over-deliver a sale line", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const firstDb = databaseFor(app);
      const secondDb = databaseFor(app);
      const a = scope("company-a");
      const stock = createFakeStock();
      stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("10") });
      await confirmedStockSale(firstDb, a, stock, {
        id: "sale-concurrent",
        quantity: dec("3"),
        stockPolicy: "backorder",
      });
      const results = await Promise.allSettled([
        firstDb.unitOfWork.run(a, () =>
          FulfillmentCommands.registerDelivery(
            fulfillmentContext(firstDb, stock),
            "sale-concurrent",
            deliveryInput({ id: "del-a", quantity: dec("2") }),
          ),
        ),
        secondDb.unitOfWork.run(a, () =>
          FulfillmentCommands.registerDelivery(
            fulfillmentContext(secondDb, stock),
            "sale-concurrent",
            deliveryInput({ id: "del-b", quantity: dec("2") }),
          ),
        ),
      ]);
      const fulfilled = results.filter((entry) => entry.status === "fulfilled");
      const rejected = results.filter((entry) => entry.status === "rejected");
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.ok(rejected[0].reason instanceof FulfillmentError);
      assert.equal(rejected[0].reason.name, "OverDeliveryError");
      const counts = await admin.query(
        `select
           (select count(*)::int from billing.deliveries) as deliveries,
           (select count(*)::int from billing.delivery_lines) as lines,
           (select delivered_quantity::text from billing.sale_line_delivery_totals
             where sale_id = 'sale-concurrent') as delivered,
           (select count(*)::int from billing.outbox_message) as outbox`,
      );
      assert.deepEqual(counts.rows[0], {
        deliveries: 1,
        lines: 1,
        delivered: "2",
        outbox: 1,
      });
    },
    { appOptions: { max: 4 } },
  );
});

test("fulfillment concurrency: concurrent retry of the same delivery records one effect", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const firstDb = databaseFor(app);
      const secondDb = databaseFor(app);
      const a = scope("company-a");
      const stock = createFakeStock();
      stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("5") });
      await confirmedStockSale(firstDb, a, stock, {
        id: "sale-retry",
        quantity: dec("2"),
        stockPolicy: "backorder",
      });
      const results = await Promise.all([
        firstDb.unitOfWork.run(a, () =>
          FulfillmentCommands.registerDelivery(
            fulfillmentContext(firstDb, stock),
            "sale-retry",
            deliveryInput({ id: "del-same", quantity: dec("1") }),
          ),
        ),
        secondDb.unitOfWork.run(a, () =>
          FulfillmentCommands.registerDelivery(
            fulfillmentContext(secondDb, stock),
            "sale-retry",
            deliveryInput({ id: "del-same", quantity: dec("1") }),
          ),
        ),
      ]);
      assert.equal(results[0].id, "del-same");
      assert.equal(results[1].id, "del-same");
      assert.equal(stock.physical("art-1", "wh-1").toDecimal(), "4");
      const counts = await admin.query(
        `select
           (select count(*)::int from billing.deliveries) as deliveries,
           (select count(*)::int from billing.delivery_lines) as lines,
           (select delivered_quantity::text from billing.sale_line_delivery_totals
             where sale_id = 'sale-retry') as delivered,
           (select count(*)::int from billing.outbox_message) as outbox`,
      );
      assert.deepEqual(counts.rows[0], {
        deliveries: 1,
        lines: 1,
        delivered: "1",
        outbox: 1,
      });
    },
    { appOptions: { max: 4 } },
  );
});
