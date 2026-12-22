import test from "node:test";
import assert from "node:assert/strict";

import { FulfillmentCommands, OutboxError } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import {
  createFakeStock,
  draftStockSale,
  fulfillmentContext,
  runWithStock,
} from "./support/fulfillment.mjs";
import { dec } from "./support/sales.mjs";

const OCCURRED_AT = new Date("2026-01-15T00:00:00.000Z");

test("counter sale postgres: confirms, delivers, consumes and replays idempotently", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const stock = createFakeStock();
    stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("3") });
    const draft = await draftStockSale(db, a, { id: "counter-1", quantity: dec("2") });
    const context = fulfillmentContext(db, stock);
    const first = await runWithStock(db, stock, a, () =>
      FulfillmentCommands.confirmCounterSale(context, {
        saleId: draft.id,
        expectedRevision: draft.revision,
        idempotencyKey: "counter-key-1",
        occurredAt: OCCURRED_AT,
      }),
    );
    assert.equal(first.sale.status, "confirmed");
    assert.equal(first.delivery.id, "counter-1#counter");
    assert.equal(stock.physical("art-1", "wh-1").toDecimal(), "1");
    assert.equal(stock.reservationsFor("counter-1")[0].status, "consumed");

    const replay = await db.unitOfWork.run(a, () =>
      FulfillmentCommands.confirmCounterSale(context, {
        saleId: draft.id,
        expectedRevision: draft.revision,
        idempotencyKey: "counter-key-1",
        occurredAt: OCCURRED_AT,
      }),
    );
    assert.equal(replay.sale.status, "confirmed");
    assert.equal(replay.delivery.id, first.delivery.id);
    assert.equal(stock.physical("art-1", "wh-1").toDecimal(), "1");

    const counts = await admin.query(
      `select
         (select count(*)::int from billing.deliveries) as deliveries,
         (select count(*)::int from billing.delivery_lines) as lines,
         (select count(*)::int from billing.outbox_message) as outbox,
         (select count(*)::int from billing.idempotency_keys
           where operation = 'confirm-counter-sale' and status = 'completed') as keys`,
    );
    assert.deepEqual(counts.rows[0], { deliveries: 1, lines: 1, outbox: 1, keys: 1 });
  });
});

test("counter sale postgres: failure after delivery rolls back sale, reservation, outbox and stock", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const stock = createFakeStock();
    stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("3") });
    const draft = await draftStockSale(db, a, { id: "counter-rb", quantity: dec("2") });
    await db.unitOfWork.run(a, () =>
      db.outbox.enqueue({
        id: "delivery-completed:counter-rb#counter",
        topic: "billing.delivery-completed",
        aggregateId: "counter-rb#counter",
        idempotencyKey: "delivery:counter-rb#counter:completed",
        payload: { payloadVersion: 1, blocker: true },
      }),
    );
    await assert.rejects(
      () =>
        runWithStock(db, stock, a, () =>
          FulfillmentCommands.confirmCounterSale(fulfillmentContext(db, stock), {
            saleId: draft.id,
            expectedRevision: draft.revision,
            idempotencyKey: "counter-key-rb",
            occurredAt: OCCURRED_AT,
          }),
        ),
      (error) => error instanceof OutboxError && error.code === "OUTBOX_DUPLICATE_MESSAGE",
    );
    const sale = await admin.query(
      `select status, revision from billing.sales where company_id = 'company-a' and id = 'counter-rb'`,
    );
    assert.deepEqual(sale.rows[0], { status: "draft", revision: 1 });
    const counts = await admin.query(
      `select
         (select count(*)::int from billing.deliveries) as deliveries,
         (select count(*)::int from billing.delivery_lines) as lines,
         (select count(*)::int from billing.sale_line_delivery_totals) as totals,
         (select count(*)::int from billing.outbox_message) as outbox,
         (select count(*)::int from billing.idempotency_keys) as keys`,
    );
    assert.deepEqual(counts.rows[0], {
      deliveries: 0,
      lines: 0,
      totals: 0,
      outbox: 1,
      keys: 0,
    });
    assert.equal(stock.reservationsFor("counter-rb").length, 0);
    assert.equal(stock.physical("art-1", "wh-1").toDecimal(), "3");
  });
});
