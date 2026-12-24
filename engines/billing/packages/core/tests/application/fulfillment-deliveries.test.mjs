import test from "node:test";
import assert from "node:assert/strict";

import {
  FulfillmentCommands,
  FulfillmentError,
  FulfillmentQueries,
  SaleCommands,
} from "../../dist/index.js";
import { assertDomainError } from "../support/fixtures.mjs";
import { createFulfillmentEnvironment } from "../support/fulfillment-fakes.mjs";
import {
  confirmedStockSale,
  dec,
  deliveryInput,
  productLine,
  saleDto,
  serviceLine,
} from "../support/fulfillment-fixtures.mjs";

test("deliveries: partial deliveries consume reservation, emit outbox and derive progress", async () => {
  const env = createFulfillmentEnvironment();
  const sale = await confirmedStockSale(env, {
    quantity: dec("3"),
    stocks: [
      { articleId: "art-1", warehouseId: "wh-1", quantity: dec("5") },
      { articleId: "art-2", warehouseId: "wh-1", quantity: dec("1") },
    ],
    lines: [
      productLine({ lineId: "l1", quantity: dec("3") }),
      productLine({
        lineId: "l2",
        quantity: dec("1"),
        stockEffect: { articleId: "art-2", warehouseId: "wh-1" },
      }),
    ],
  });
  const first = await env.transaction(() =>
    FulfillmentCommands.registerDelivery(env.context, sale.id, {
      id: "del-1",
      occurredAt: new Date("2026-01-15T00:00:00.000Z"),
      lines: [
        { saleLineId: "l1", quantity: dec("1"), warehouseId: "wh-1" },
        { saleLineId: "l2", quantity: dec("1"), warehouseId: "wh-1" },
      ],
    }),
  );
  assert.equal(first.saleId, sale.id);
  assert.equal(first.lines.length, 2);
  assert.equal(env.outbox.messages.length, 1);
  const message = env.outbox.messages[0];
  assert.equal(message.topic, "billing.delivery-completed");
  assert.equal(message.aggregateId, "del-1");
  assert.equal(message.idempotencyKey, "delivery:del-1:completed");
  assert.equal(message.payload.payloadVersion, 1);
  assert.equal(message.payload.deliveryId, "del-1");
  assert.equal(message.payload.saleId, sale.id);
  assert.equal(message.payload.occurredAt, "2026-01-15T00:00:00.000Z");
  assert.deepEqual(
    message.payload.lines.map((line) => [line.saleLineId, line.quantity]),
    [
      ["l1", "1"],
      ["l2", "1"],
    ],
  );
  assert.equal(env.stock.reservationsFor(sale.id)[0].remaining.toDecimal(), "2");
  const partial = await FulfillmentQueries.getFulfillmentProgress(
    env.sales.saleReader,
    env.fulfillment.deliveryReader,
    sale.id,
  );
  assert.equal(partial.status, "partial");
  assert.deepEqual(
    partial.lines.map((line) => [
      line.saleLineId,
      line.orderedQuantity.toDecimal(),
      line.deliveredQuantity.toDecimal(),
      line.pendingQuantity.toDecimal(),
      line.status,
    ]),
    [
      ["l1", "3", "1", "2", "partial"],
      ["l2", "1", "1", "0", "complete"],
    ],
  );

  const second = await env.transaction(() =>
    FulfillmentCommands.registerDelivery(
      env.context,
      sale.id,
      deliveryInput({
        id: "del-2",
        saleLineId: "l1",
        quantity: dec("2"),
      }),
    ),
  );
  assert.equal(second.lines[0].quantity.toDecimal(), "2");
  assert.equal(env.stock.reservationsFor(sale.id)[0].remaining.toDecimal(), "0");
  assert.equal(env.stock.reservationsFor(sale.id)[0].status, "consumed");
  const complete = await FulfillmentQueries.getFulfillmentProgress(
    env.sales.saleReader,
    env.fulfillment.deliveryReader,
    sale.id,
  );
  assert.equal(complete.status, "complete");
  assert.equal(complete.pendingQuantity.toDecimal(), "0");

  const page1 = await FulfillmentQueries.listDeliveries(env.fulfillment.deliveryReader, {
    limit: 1,
  });
  assert.deepEqual(
    page1.items.map((entry) => entry.id),
    ["del-1"],
  );
  assert.equal(page1.nextCursor, "del-1");
  const page2 = await FulfillmentQueries.listDeliveries(env.fulfillment.deliveryReader, {
    limit: 1,
    after: page1.nextCursor,
  });
  assert.deepEqual(
    page2.items.map((entry) => entry.id),
    ["del-2"],
  );
  assert.equal(page2.nextCursor, null);
  const filtered = await FulfillmentQueries.listDeliveries(env.fulfillment.deliveryReader, {
    limit: 10,
    saleId: sale.id,
  });
  assert.equal(filtered.items.length, 2);
});

test("deliveries: over-delivery is rejected before consuming stock and replay is idempotent", async () => {
  const env = createFulfillmentEnvironment();
  const sale = await confirmedStockSale(env, { quantity: dec("2"), stock: dec("4") });
  const first = await env.transaction(() =>
    FulfillmentCommands.registerDelivery(
      env.context,
      sale.id,
      deliveryInput({ id: "del-1", quantity: dec("2") }),
    ),
  );
  const replay = await FulfillmentCommands.registerDelivery(
    env.context,
    sale.id,
    deliveryInput({ id: "del-1", quantity: dec("2") }),
  );
  assert.equal(replay.id, first.id);
  assert.equal(env.outbox.messages.length, 1);
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "2");

  await assert.rejects(
    () =>
      env.transaction(() =>
        FulfillmentCommands.registerDelivery(
          env.context,
          sale.id,
          deliveryInput({ id: "del-2", quantity: dec("1") }),
        ),
      ),
    (error) => assertDomainError(error, "OverDeliveryError", FulfillmentError),
  );
  assert.equal(await env.fulfillment.deliveryReader.findById("del-2"), null);
  assert.equal(env.outbox.messages.length, 1);
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "2");

  await assert.rejects(
    () =>
      FulfillmentCommands.registerDelivery(
        env.context,
        sale.id,
        deliveryInput({ id: "del-1", quantity: dec("1") }),
      ),
    (error) => assertDomainError(error, "DeliveryConflictError", FulfillmentError),
  );
});

test("deliveries: draft or cancelled sale and invalid delivery lines are rejected", async () => {
  const env = createFulfillmentEnvironment();
  env.stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("5") });
  const draft = await SaleCommands.create(
    env.sales.saleWriter,
    saleDto({ id: "draft-1", lines: [productLine()] }),
  );
  await assert.rejects(
    () => FulfillmentCommands.registerDelivery(env.context, draft.id, deliveryInput({ id: "d1" })),
    (error) => assertDomainError(error, "SaleNotConfirmedError", FulfillmentError),
  );

  const sale = await confirmedStockSale(env, { id: "sale-2", quantity: dec("1") });
  await env.transaction(() =>
    SaleCommands.cancel(env.sales.saleReader, env.sales.saleWriter, {
      saleId: sale.id,
      expectedRevision: 2,
    }),
  );
  await assert.rejects(
    () => FulfillmentCommands.registerDelivery(env.context, sale.id, deliveryInput({ id: "d2" })),
    (error) => assertDomainError(error, "SaleNotConfirmedError", FulfillmentError),
  );

  const serviceSale = await SaleCommands.create(
    env.sales.saleWriter,
    saleDto({ id: "service-sale", lines: [serviceLine({ lineId: "s1" })] }),
  );
  await env.transaction(() =>
    FulfillmentCommands.confirmSale(env.context, {
      saleId: serviceSale.id,
      expectedRevision: 1,
    }),
  );
  await assert.rejects(
    () =>
      FulfillmentCommands.registerDelivery(
        env.context,
        serviceSale.id,
        deliveryInput({ id: "d3", saleLineId: "s1" }),
      ),
    (error) => assertDomainError(error, "DeliveryLineNotStockAffectingError", FulfillmentError),
  );
  const stockSale = await confirmedStockSale(env, { id: "sale-3", quantity: dec("1") });
  await assert.rejects(
    () =>
      FulfillmentCommands.registerDelivery(
        env.context,
        stockSale.id,
        deliveryInput({ id: "d4", saleLineId: "missing" }),
      ),
    (error) => assertDomainError(error, "DeliverySaleLineNotFoundError", FulfillmentError),
  );
  await assert.rejects(
    () =>
      FulfillmentCommands.registerDelivery(
        env.context,
        stockSale.id,
        deliveryInput({ id: "d5", warehouseId: "other-wh" }),
      ),
    (error) => assertDomainError(error, "DeliveryWarehouseMismatchError", FulfillmentError),
  );
});
