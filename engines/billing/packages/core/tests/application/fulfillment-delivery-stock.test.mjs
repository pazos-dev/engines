import test from "node:test";
import assert from "node:assert/strict";

import {
  FulfillmentCommands,
  FulfillmentQueries,
  OutboxError,
  SaleCommands,
  StockError,
} from "../../dist/index.js";
import { assertDomainError } from "../support/fixtures.mjs";
import { createFulfillmentEnvironment } from "../support/fulfillment-fakes.mjs";
import {
  confirmedStockSale,
  dec,
  deliveryInput,
  productLine,
  saleDto,
} from "../support/fulfillment-fixtures.mjs";

test("deliveries: FIFO assigns oldest lots and explicit lots never substitute silently", async () => {
  const env = createFulfillmentEnvironment();
  env.stock.seedStock({
    articleId: "art-1",
    warehouseId: "wh-1",
    quantity: dec("2"),
    lotId: "lot-old",
    arrivalOrder: 1,
  });
  env.stock.seedStock({
    articleId: "art-1",
    warehouseId: "wh-1",
    quantity: dec("2"),
    lotId: "lot-new",
    arrivalOrder: 2,
  });
  const sale = await SaleCommands.create(
    env.sales.saleWriter,
    saleDto({ id: "sale-fifo", lines: [productLine({ quantity: dec("3") })] }),
  );
  await env.transaction(() =>
    FulfillmentCommands.confirmSale(env.context, {
      saleId: sale.id,
      expectedRevision: 1,
    }),
  );
  await env.transaction(() =>
    FulfillmentCommands.registerDelivery(env.context, sale.id, {
      id: "del-fifo",
      lines: [{ saleLineId: "l1", quantity: dec("3"), warehouseId: "wh-1" }],
    }),
  );
  assert.deepEqual(
    env.stock.lots("art-1", "wh-1").map((lot) => [lot.lotId, lot.quantity.toDecimal()]),
    [
      ["lot-old", "0"],
      ["lot-new", "1"],
    ],
  );

  const envExplicit = createFulfillmentEnvironment();
  envExplicit.stock.seedStock({
    articleId: "art-1",
    warehouseId: "wh-1",
    quantity: dec("1"),
    lotId: "lot-a",
    arrivalOrder: 1,
  });
  envExplicit.stock.seedStock({
    articleId: "art-1",
    warehouseId: "wh-1",
    quantity: dec("5"),
    lotId: "lot-b",
    arrivalOrder: 2,
  });
  const explicitSale = await SaleCommands.create(
    envExplicit.sales.saleWriter,
    saleDto({ id: "sale-lots", lines: [productLine({ quantity: dec("2") })] }),
  );
  await envExplicit.transaction(() =>
    FulfillmentCommands.confirmSale(envExplicit.context, {
      saleId: explicitSale.id,
      expectedRevision: 1,
    }),
  );
  await assert.rejects(
    () =>
      envExplicit.transaction(() =>
        FulfillmentCommands.registerDelivery(envExplicit.context, explicitSale.id, {
          id: "del-explicit-bad",
          lines: [
            {
              saleLineId: "l1",
              quantity: dec("2"),
              warehouseId: "wh-1",
              lots: [{ lotId: "lot-a", quantity: dec("2") }],
            },
          ],
        }),
      ),
    (error) => assertDomainError(error, "InsufficientStockError", StockError),
  );
  assert.equal(await envExplicit.fulfillment.deliveryReader.findById("del-explicit-bad"), null);
  assert.deepEqual(
    envExplicit.stock.lots("art-1", "wh-1").map((lot) => [lot.lotId, lot.quantity.toDecimal()]),
    [
      ["lot-a", "1"],
      ["lot-b", "5"],
    ],
  );
  const good = await envExplicit.transaction(() =>
    FulfillmentCommands.registerDelivery(envExplicit.context, explicitSale.id, {
      id: "del-explicit",
      lines: [
        {
          saleLineId: "l1",
          quantity: dec("2"),
          warehouseId: "wh-1",
          lots: [{ lotId: "lot-b", quantity: dec("2") }],
        },
      ],
    }),
  );
  assert.equal(good.lines[0].lots[0].lotId, "lot-b");
  assert.deepEqual(
    envExplicit.stock.lots("art-1", "wh-1").map((lot) => [lot.lotId, lot.quantity.toDecimal()]),
    [
      ["lot-a", "1"],
      ["lot-b", "3"],
    ],
  );
});

test("deliveries: externally consumed demand is not consumed again and stable movement retries replay", async () => {
  const env = createFulfillmentEnvironment();
  const sale = await SaleCommands.create(
    env.sales.saleWriter,
    saleDto({ id: "sale-external", lines: [productLine({ quantity: dec("3") })] }),
  );
  env.stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("3") });
  await env.transaction(() =>
    FulfillmentCommands.confirmSale(env.context, {
      saleId: sale.id,
      expectedRevision: 1,
    }),
  );
  await env.stock.consumeExternally({
    reference: sale.id,
    articleId: "art-1",
    warehouseId: "wh-1",
    quantity: dec("1"),
  });
  assert.equal(env.stock.reservationsFor(sale.id)[0].remaining.toDecimal(), "2");
  await assert.rejects(
    () =>
      env.transaction(() =>
        FulfillmentCommands.registerDelivery(
          env.context,
          sale.id,
          deliveryInput({
            id: "del-too-much",
            quantity: dec("3"),
          }),
        ),
      ),
    (error) => assertDomainError(error, "InsufficientAvailableStockError", StockError),
  );
  assert.equal(await env.fulfillment.deliveryReader.findById("del-too-much"), null);
  const delivered = await env.transaction(() =>
    FulfillmentCommands.registerDelivery(
      env.context,
      sale.id,
      deliveryInput({
        id: "del-remainder",
        quantity: dec("2"),
      }),
    ),
  );
  assert.equal(delivered.lines[0].quantity.toDecimal(), "2");
  const progress = await FulfillmentQueries.getFulfillmentProgress(
    env.sales.saleReader,
    env.fulfillment.deliveryReader,
    sale.id,
  );
  assert.equal(progress.deliveredQuantity.toDecimal(), "2");
  assert.equal(progress.pendingQuantity.toDecimal(), "1");

  const envRetry = createFulfillmentEnvironment();
  const retrySale = await SaleCommands.create(
    envRetry.sales.saleWriter,
    saleDto({ id: "sale-retry", lines: [productLine({ quantity: dec("2") })] }),
  );
  envRetry.stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("2") });
  await envRetry.transaction(() =>
    FulfillmentCommands.confirmSale(envRetry.context, {
      saleId: retrySale.id,
      expectedRevision: 1,
    }),
  );
  await envRetry.stock.consume({
    reference: "del-retry",
    reservationReference: retrySale.id,
    items: [{ articleId: "art-1", warehouseId: "wh-1", quantity: dec("2"), lineId: "l1" }],
  });
  const retried = await envRetry.transaction(() =>
    FulfillmentCommands.registerDelivery(
      envRetry.context,
      retrySale.id,
      deliveryInput({ id: "del-retry", quantity: dec("2") }),
    ),
  );
  assert.equal(retried.id, "del-retry");
  assert.equal(envRetry.stock.physical("art-1", "wh-1").toDecimal(), "0");
  assert.equal(envRetry.stock.reservationsFor(retrySale.id)[0].status, "consumed");
  assert.equal(envRetry.outbox.messages.length, 1);
});

test("deliveries: outbox failure rolls back the whole delivery and keeps consumed reservation", async () => {
  const env = createFulfillmentEnvironment();
  const sale = await confirmedStockSale(env, { id: "sale-rollback", quantity: dec("2") });
  await env.outbox.outbox.enqueue({
    id: "delivery-completed:del-blocked",
    topic: "billing.delivery-completed",
    aggregateId: "del-blocked",
    idempotencyKey: "delivery:del-blocked:completed",
    payload: { payloadVersion: 1, blocker: true },
  });
  const before = env.snapshot();
  await assert.rejects(
    () =>
      env.transaction(() =>
        FulfillmentCommands.registerDelivery(
          env.context,
          sale.id,
          deliveryInput({ id: "del-blocked", quantity: dec("2") }),
        ),
      ),
    (error) => error instanceof OutboxError && error.code === "OUTBOX_DUPLICATE_MESSAGE",
  );
  assert.equal(await env.fulfillment.deliveryReader.findById("del-blocked"), null);
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "5");
  assert.equal(env.stock.reservationsFor(sale.id)[0].remaining.toDecimal(), "2");
  assert.equal(env.stock.reservationsFor(sale.id)[0].status, "confirmed");
  assert.equal(env.outbox.messages.length, before.outbox.messages.length);
});
