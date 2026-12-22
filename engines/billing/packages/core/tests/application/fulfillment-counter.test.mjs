import test from "node:test";
import assert from "node:assert/strict";

import {
  FulfillmentCommands,
  FulfillmentError,
  FulfillmentQueries,
  IdempotencyError,
  OutboxError,
  SaleCommands,
  SaleQueries,
  StockError,
} from "../../dist/index.js";
import { assertDomainError } from "../support/fixtures.mjs";
import { createFulfillmentEnvironment } from "../support/fulfillment-fakes.mjs";
import { NOW, dec, productLine, saleDto, serviceLine } from "../support/fulfillment-fixtures.mjs";

async function draftSale(env, lines) {
  return SaleCommands.create(env.sales.saleWriter, saleDto({ id: "counter-sale", lines }));
}

test("counter sale: confirms, reserves, delivers and consumes atomically with idempotent replay", async () => {
  const env = createFulfillmentEnvironment();
  env.stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("3") });
  const created = await draftSale(env, [productLine({ quantity: dec("2") })]);

  const first = await env.transaction(() =>
    FulfillmentCommands.confirmCounterSale(env.context, {
      saleId: created.id,
      expectedRevision: created.revision,
      idempotencyKey: "counter-key-1",
      occurredAt: NOW,
    }),
  );
  assert.equal(first.sale.status, "confirmed");
  assert.equal(first.delivery.id, "counter-sale#counter");
  assert.equal(first.delivery.lines[0].quantity.toDecimal(), "2");
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "1");
  const reservations = env.stock.reservationsFor(created.id);
  assert.equal(reservations.length, 1);
  assert.equal(reservations[0].status, "consumed");
  assert.equal(reservations[0].remaining.toDecimal(), "0");
  assert.equal(env.outbox.messages.length, 1);
  assert.equal(env.outbox.messages[0].topic, "billing.delivery-completed");
  assert.equal(env.outbox.messages[0].payload.saleId, created.id);
  const progress = await FulfillmentQueries.getFulfillmentProgress(
    env.sales.saleReader,
    env.fulfillment.deliveryReader,
    created.id,
  );
  assert.equal(progress.status, "complete");

  const replay = await FulfillmentCommands.confirmCounterSale(env.context, {
    saleId: created.id,
    expectedRevision: created.revision,
    idempotencyKey: "counter-key-1",
    occurredAt: NOW,
  });
  assert.equal(replay.sale.status, "confirmed");
  assert.equal(replay.delivery.id, first.delivery.id);
  assert.equal(env.outbox.messages.length, 1);
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "1");

  await assert.rejects(
    () =>
      FulfillmentCommands.confirmCounterSale(env.context, {
        saleId: created.id,
        expectedRevision: created.revision,
        idempotencyKey: "counter-key-1",
        stockPolicy: "backorder",
      }),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
  );
});

test("counter sale: insufficient stock rolls back sale, reservation, delivery and outbox", async () => {
  const env = createFulfillmentEnvironment();
  env.stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("1") });
  const created = await draftSale(env, [productLine({ quantity: dec("2") })]);
  await assert.rejects(
    () =>
      env.transaction(() =>
        FulfillmentCommands.confirmCounterSale(env.context, {
          saleId: created.id,
          expectedRevision: created.revision,
          idempotencyKey: "counter-key-fail",
          occurredAt: NOW,
        }),
      ),
    (error) => assertDomainError(error, "InsufficientAvailableStockError", StockError),
  );
  assert.equal((await SaleQueries.get(env.sales.saleReader, created.id)).status, "draft");
  assert.equal(env.stock.reservationsFor(created.id).length, 0);
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "1");
  assert.equal(await env.fulfillment.deliveryReader.findById("counter-sale#counter"), null);
  assert.equal(env.outbox.messages.length, 0);

  env.stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("1") });
  const retried = await env.transaction(() =>
    FulfillmentCommands.confirmCounterSale(env.context, {
      saleId: created.id,
      expectedRevision: created.revision,
      idempotencyKey: "counter-key-fail",
      occurredAt: NOW,
    }),
  );
  assert.equal(retried.sale.status, "confirmed");
  assert.equal(env.outbox.messages.length, 1);
});

test("counter sale: failure after delivery rolls back confirmed sale and stock consumption", async () => {
  const env = createFulfillmentEnvironment();
  env.stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("3") });
  const created = await draftSale(env, [productLine({ quantity: dec("2") })]);
  await env.outbox.outbox.enqueue({
    id: "delivery-completed:counter-sale#counter",
    topic: "billing.delivery-completed",
    aggregateId: "counter-sale#counter",
    idempotencyKey: "delivery:counter-sale#counter:completed",
    payload: { payloadVersion: 1, blocker: true },
  });
  const before = env.snapshot();
  await assert.rejects(
    () =>
      env.transaction(() =>
        FulfillmentCommands.confirmCounterSale(env.context, {
          saleId: created.id,
          expectedRevision: created.revision,
          idempotencyKey: "counter-key-rollback",
          occurredAt: NOW,
        }),
      ),
    (error) => error instanceof OutboxError && error.code === "OUTBOX_DUPLICATE_MESSAGE",
  );
  assert.equal((await SaleQueries.get(env.sales.saleReader, created.id)).status, "draft");
  assert.equal(env.stock.reservationsFor(created.id).length, 0);
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "3");
  assert.equal(await env.fulfillment.deliveryReader.findById("counter-sale#counter"), null);
  assert.equal(env.outbox.messages.length, before.outbox.messages.length);

  const replay = await FulfillmentCommands.confirmCounterSale(env.context, {
    saleId: created.id,
    expectedRevision: created.revision,
    idempotencyKey: "counter-key-rollback",
    occurredAt: NOW,
    deliveryId: "another-delivery",
  });
  assert.equal(replay.sale.status, "confirmed");
});

test("counter sale: service-only sale confirms without physical delivery", async () => {
  const env = createFulfillmentEnvironment();
  const created = await draftSale(env, [serviceLine({ lineId: "s1" })]);
  const result = await env.transaction(() =>
    FulfillmentCommands.confirmCounterSale(env.context, {
      saleId: created.id,
      expectedRevision: created.revision,
      idempotencyKey: "counter-service",
      occurredAt: NOW,
    }),
  );
  assert.equal(result.sale.status, "confirmed");
  assert.equal(result.delivery, null);
  assert.equal(env.outbox.messages.length, 0);
  const replay = await FulfillmentCommands.confirmCounterSale(env.context, {
    saleId: created.id,
    expectedRevision: created.revision,
    idempotencyKey: "counter-service",
    occurredAt: NOW,
  });
  assert.equal(replay.delivery, null);
});

test("deliveries: queries reject invalid filters and progress returns null for unknown sale", async () => {
  const env = createFulfillmentEnvironment();
  assert.equal(
    await FulfillmentQueries.getFulfillmentProgress(
      env.sales.saleReader,
      env.fulfillment.deliveryReader,
      "missing",
    ),
    null,
  );
  await assert.rejects(
    () =>
      FulfillmentQueries.listDeliveries(env.fulfillment.deliveryReader, {
        limit: 10,
        saleId: " ",
      }),
    (error) => assertDomainError(error, "InvalidDeliveryFilterError", FulfillmentError),
  );
});
