import test from "node:test";
import assert from "node:assert/strict";

import { FulfillmentCommands, FulfillmentQueries, OutboxError } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import {
  confirmedStockSale,
  createFakeStock,
  deliveryInput,
  fulfillmentContext,
  runWithStock,
} from "./support/fulfillment.mjs";
import { dec } from "./support/sales.mjs";

test("fulfillment postgres: partial deliveries round-trip, outbox in same tx and progress", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const stock = createFakeStock();
    stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("5") });
    await confirmedStockSale(db, a, stock, { id: "sale-1", quantity: dec("3") });
    const context = fulfillmentContext(db, stock);

    const first = await runWithStock(db, stock, a, () =>
      FulfillmentCommands.registerDelivery(
        context,
        "sale-1",
        deliveryInput({
          id: "del-1",
          quantity: dec("1"),
          occurredAt: new Date("2026-01-15T00:00:00.000Z"),
        }),
      ),
    );
    assert.equal(first.id, "del-1");
    const replay = await db.unitOfWork.run(a, () =>
      FulfillmentCommands.registerDelivery(
        context,
        "sale-1",
        deliveryInput({
          id: "del-1",
          quantity: dec("1"),
          occurredAt: new Date("2026-01-15T00:00:00.000Z"),
        }),
      ),
    );
    assert.equal(replay.id, "del-1");
    const second = await runWithStock(db, stock, a, () =>
      FulfillmentCommands.registerDelivery(
        context,
        "sale-1",
        deliveryInput({ id: "del-2", quantity: dec("2") }),
      ),
    );
    assert.equal(second.lines[0].quantity.toDecimal(), "2");

    const progress = await db.unitOfWork.run(a, () =>
      FulfillmentQueries.getFulfillmentProgress(db.saleReader, db.deliveryReader, "sale-1"),
    );
    assert.equal(progress.status, "complete");
    assert.equal(progress.deliveredQuantity.toDecimal(), "3");
    assert.equal(progress.pendingQuantity.toDecimal(), "0");
    const page1 = await db.unitOfWork.run(a, () =>
      FulfillmentQueries.listDeliveries(db.deliveryReader, { limit: 1 }),
    );
    assert.deepEqual(
      page1.items.map((entry) => entry.id),
      ["del-1"],
    );
    assert.equal(page1.nextCursor, "del-1");
    const page2 = await db.unitOfWork.run(a, () =>
      FulfillmentQueries.listDeliveries(db.deliveryReader, {
        limit: 1,
        after: page1.nextCursor,
      }),
    );
    assert.deepEqual(
      page2.items.map((entry) => entry.id),
      ["del-2"],
    );
    const filtered = await db.unitOfWork.run(a, () =>
      FulfillmentQueries.listDeliveries(db.deliveryReader, { limit: 10, saleId: "sale-1" }),
    );
    assert.equal(filtered.items.length, 2);

    const counts = await admin.query(
      `select
         (select count(*)::int from billing.deliveries where company_id = 'company-a') as deliveries,
         (select count(*)::int from billing.delivery_lines where company_id = 'company-a') as lines,
         (select count(*)::int from billing.sale_line_delivery_totals
           where company_id = 'company-a') as totals,
         (select count(*)::int from billing.outbox_message
           where company_id = 'company-a' and topic = 'billing.delivery-completed') as outbox`,
    );
    assert.deepEqual(counts.rows[0], { deliveries: 2, lines: 2, totals: 1, outbox: 2 });
    const total = await admin.query(
      `select delivered_quantity::text as delivered_quantity
         from billing.sale_line_delivery_totals
        where company_id = 'company-a' and sale_id = 'sale-1' and sale_line_id = 'l1'`,
    );
    assert.equal(total.rows[0].delivered_quantity, "3");
    const message = await admin.query(
      `select aggregate_id, idempotency_key, payload
         from billing.outbox_message
        where company_id = 'company-a' and id = 'delivery-completed:del-1'`,
    );
    assert.equal(message.rows[0].aggregate_id, "del-1");
    assert.equal(message.rows[0].idempotency_key, "delivery:del-1:completed");
    assert.equal(message.rows[0].payload.payloadVersion, 1);
    assert.equal(message.rows[0].payload.deliveryId, "del-1");
    assert.equal(message.rows[0].payload.saleId, "sale-1");
    assert.equal(message.rows[0].payload.lines[0].articleId, "art-1");
    assert.equal(message.rows[0].payload.lines[0].quantity, "1");
  });
});

test("fulfillment postgres: explicit lots persist as jsonb and survive read-back", async () => {
  await withDatabase(async ({ app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const stock = createFakeStock();
    stock.seedStock({
      articleId: "art-1",
      warehouseId: "wh-1",
      quantity: dec("1"),
      lotId: "lot-a",
      arrivalOrder: 1,
    });
    stock.seedStock({
      articleId: "art-1",
      warehouseId: "wh-1",
      quantity: dec("5"),
      lotId: "lot-b",
      arrivalOrder: 2,
    });
    await confirmedStockSale(db, a, stock, { id: "sale-lots", quantity: dec("2") });
    const delivery = await runWithStock(db, stock, a, () =>
      FulfillmentCommands.registerDelivery(
        fulfillmentContext(db, stock),
        "sale-lots",
        deliveryInput({
          id: "del-lots",
          quantity: dec("2"),
          lots: [{ lotId: "lot-b", quantity: dec("2") }],
        }),
      ),
    );
    assert.equal(delivery.lines[0].lots[0].lotId, "lot-b");
    const stored = await db.unitOfWork.run(a, () => db.deliveryReader.findById("del-lots"));
    assert.equal(stored.lines[0].lots[0].lotId, "lot-b");
    assert.equal(stored.lines[0].lots[0].quantity.toDecimal(), "2");
  });
});

test("fulfillment postgres: outbox failure rolls back delivery, totals and stock consumption", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const stock = createFakeStock();
    stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("5") });
    await confirmedStockSale(db, a, stock, { id: "sale-rb", quantity: dec("2") });
    await db.unitOfWork.run(a, () =>
      db.outbox.enqueue({
        id: "delivery-completed:del-blocked",
        topic: "billing.delivery-completed",
        aggregateId: "del-blocked",
        idempotencyKey: "delivery:del-blocked:completed",
        payload: { payloadVersion: 1, blocker: true },
      }),
    );
    await assert.rejects(
      () =>
        runWithStock(db, stock, a, () =>
          FulfillmentCommands.registerDelivery(
            fulfillmentContext(db, stock),
            "sale-rb",
            deliveryInput({ id: "del-blocked", quantity: dec("2") }),
          ),
        ),
      (error) => error instanceof OutboxError && error.code === "OUTBOX_DUPLICATE_MESSAGE",
    );
    const counts = await admin.query(
      `select
         (select count(*)::int from billing.deliveries) as deliveries,
         (select count(*)::int from billing.delivery_lines) as lines,
         (select count(*)::int from billing.sale_line_delivery_totals) as totals,
         (select count(*)::int from billing.outbox_message) as outbox`,
    );
    assert.deepEqual(counts.rows[0], { deliveries: 0, lines: 0, totals: 0, outbox: 1 });
    const reservation = stock.reservationsFor("sale-rb")[0];
    assert.equal(reservation.status, "confirmed");
    assert.equal(reservation.remaining.toDecimal(), "2");
    assert.equal(stock.physical("art-1", "wh-1").toDecimal(), "5");
  });
});
