import test from "node:test";
import assert from "node:assert/strict";

import { FulfillmentCommands, FulfillmentError } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { createFakeStock } from "./support/fulfillment.mjs";
import { dec, money } from "./support/sales.mjs";
import { confirmedServiceSale, stockContext } from "./support/warranty.mjs";

async function concurrentServiceDeliveries(app, a, policy, units) {
  const firstDb = databaseFor(app);
  const secondDb = databaseFor(app);
  await confirmedServiceSale(firstDb, a, {
    id: "sale-concurrent",
    lines: [
      {
        lineId: "s1",
        kind: "service",
        sellableId: "svc-1",
        quantity: dec("3"),
        unitPrice: {
          kind: "reference",
          source: "list",
          referencePrice: money("10.00"),
        },
        warrantyPolicy: policy,
      },
    ],
  });
  const makeInput = (id, ids) => ({
    id,
    lines: [
      {
        saleLineId: "s1",
        quantity: dec("2"),
        ...(ids === undefined ? {} : { unitIds: ids }),
      },
    ],
  });
  return Promise.allSettled([
    firstDb.unitOfWork.run(a, () =>
      FulfillmentCommands.registerDelivery(
        stockContext(firstDb, createFakeStock()),
        "sale-concurrent",
        makeInput("del-a", units?.[0]),
      ),
    ),
    secondDb.unitOfWork.run(a, () =>
      FulfillmentCommands.registerDelivery(
        stockContext(secondDb, createFakeStock()),
        "sale-concurrent",
        makeInput("del-b", units?.[1]),
      ),
    ),
  ]);
}

test("warranty concurrency: concurrent unit deliveries cannot over-deliver and emit one winner", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const a = scope("company-a");
      const results = await concurrentServiceDeliveries(
        app,
        a,
        { policyId: "pol-unit", tracking: "unit" },
        [
          ["u1", "u2"],
          ["u3", "u4"],
        ],
      );
      const fulfilled = results.filter((entry) => entry.status === "fulfilled");
      const rejected = results.filter((entry) => entry.status === "rejected");
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.ok(rejected[0].reason instanceof FulfillmentError);
      assert.equal(rejected[0].reason.name, "OverDeliveryError");
      const counts = await admin.query(
        `select
           (select count(*)::int from billing.deliveries) as deliveries,
           (select delivered_quantity::text from billing.sale_line_delivery_totals) as delivered,
           (select count(*)::int from billing.outbox_message
             where topic = 'billing.warranty-grant-requested') as warranty_events`,
      );
      assert.deepEqual(counts.rows[0], {
        deliveries: 1,
        delivered: "2",
        warranty_events: 2,
      });
    },
    { appOptions: { max: 4 } },
  );
});

test("warranty concurrency: concurrent quantity deliveries cannot over-deliver", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const a = scope("company-a");
      const results = await concurrentServiceDeliveries(
        app,
        a,
        { policyId: "pol-qty", tracking: "quantity" },
        undefined,
      );
      const fulfilled = results.filter((entry) => entry.status === "fulfilled");
      const rejected = results.filter((entry) => entry.status === "rejected");
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.equal(rejected[0].reason.name, "OverDeliveryError");
      const counts = await admin.query(
        `select
           (select count(*)::int from billing.deliveries) as deliveries,
           (select count(*)::int from billing.outbox_message
             where topic = 'billing.warranty-grant-requested') as warranty_events`,
      );
      assert.deepEqual(counts.rows[0], { deliveries: 1, warranty_events: 1 });
    },
    { appOptions: { max: 4 } },
  );
});
