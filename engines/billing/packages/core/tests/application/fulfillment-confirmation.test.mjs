import test from "node:test";
import assert from "node:assert/strict";

import {
  FulfillmentCommands,
  FulfillmentError,
  SaleCommands,
  SaleError,
  SaleQueries,
  StockError,
} from "../../dist/index.js";
import { assertDomainError } from "../support/fixtures.mjs";
import { createFulfillmentEnvironment } from "../support/fulfillment-fakes.mjs";
import { dec, productLine, saleDto, serviceLine } from "../support/fulfillment-fixtures.mjs";

async function draftSale(env, overrides = {}) {
  return SaleCommands.create(env.sales.saleWriter, saleDto(overrides));
}

test("confirmation: reserve default reserves and confirms stock before freezing the sale", async () => {
  const env = createFulfillmentEnvironment();
  env.stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("5") });
  const created = await draftSale(env, {
    lines: [productLine({ quantity: dec("3") })],
  });
  const confirmed = await env.transaction(() =>
    FulfillmentCommands.confirmSale(env.context, {
      saleId: created.id,
      expectedRevision: created.revision,
    }),
  );
  assert.equal(confirmed.status, "confirmed");
  const reservations = env.stock.reservationsFor(created.id);
  assert.equal(reservations.length, 1);
  assert.equal(reservations[0].status, "confirmed");
  assert.equal(reservations[0].remaining.toDecimal(), "3");
  assert.equal(env.stock.available("art-1", "wh-1").toDecimal(), "2");
  assert.equal(env.outbox.messages.length, 0);
});

test("confirmation: insufficient stock fails with named error and leaves the sale draft", async () => {
  const env = createFulfillmentEnvironment();
  env.stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("2") });
  const created = await draftSale(env, {
    lines: [productLine({ quantity: dec("3") })],
  });
  await assert.rejects(
    () =>
      env.transaction(() =>
        FulfillmentCommands.confirmSale(env.context, {
          saleId: created.id,
          expectedRevision: created.revision,
        }),
      ),
    (error) => assertDomainError(error, "InsufficientAvailableStockError", StockError),
  );
  const stored = await SaleQueries.get(env.sales.saleReader, created.id);
  assert.equal(stored.status, "draft");
  assert.equal(env.stock.reservationsFor(created.id).length, 0);
  assert.equal(env.stock.available("art-1", "wh-1").toDecimal(), "2");
});

test("confirmation: backorder skips reservation and later delivery consumes existing stock", async () => {
  const env = createFulfillmentEnvironment();
  const created = await draftSale(env, {
    lines: [productLine({ quantity: dec("2") })],
  });
  const confirmed = await env.transaction(() =>
    FulfillmentCommands.confirmSale(env.context, {
      saleId: created.id,
      expectedRevision: created.revision,
      stockPolicy: "backorder",
    }),
  );
  assert.equal(confirmed.status, "confirmed");
  assert.equal(env.stock.reservationsFor(created.id).length, 0);

  await assert.rejects(
    () =>
      env.transaction(() =>
        FulfillmentCommands.registerDelivery(env.context, created.id, {
          id: "del-1",
          lines: [{ saleLineId: "l1", quantity: dec("2"), warehouseId: "wh-1" }],
        }),
      ),
    (error) => assertDomainError(error, "InsufficientAvailableStockError", StockError),
  );
  env.stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("3") });
  const delivery = await env.transaction(() =>
    FulfillmentCommands.registerDelivery(env.context, created.id, {
      id: "del-1",
      lines: [{ saleLineId: "l1", quantity: dec("2"), warehouseId: "wh-1" }],
    }),
  );
  assert.equal(delivery.lines[0].quantity.toDecimal(), "2");
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "1");
  assert.equal(env.stock.reservationsFor(created.id).length, 0);
  assert.equal(env.outbox.messages.length, 1);
});

test("confirmation: services, charges and manual lines never reserve stock", async () => {
  const env = createFulfillmentEnvironment();
  const created = await draftSale(env, {
    lines: [serviceLine({ lineId: "s1" }), serviceLine({ lineId: "m1", kind: "manual-service" })],
  });
  const confirmed = await env.transaction(() =>
    FulfillmentCommands.confirmSale(env.context, {
      saleId: created.id,
      expectedRevision: created.revision,
    }),
  );
  assert.equal(confirmed.status, "confirmed");
  assert.equal(env.stock.reservationsFor(created.id).length, 0);
});

test("confirmation: releaseSaleStock releases open reservations idempotently", async () => {
  const env = createFulfillmentEnvironment();
  env.stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("4") });
  const created = await draftSale(env, {
    lines: [productLine({ quantity: dec("3") })],
  });
  await env.transaction(() =>
    FulfillmentCommands.confirmSale(env.context, {
      saleId: created.id,
      expectedRevision: created.revision,
      expiresAt: new Date("2026-02-01T00:00:00.000Z"),
    }),
  );
  assert.equal(env.stock.available("art-1", "wh-1").toDecimal(), "1");

  await FulfillmentCommands.releaseSaleStock(env.stock, created.id);
  const released = env.stock.reservationsFor(created.id);
  assert.equal(released[0].status, "released");
  assert.equal(released[0].remaining.toDecimal(), "0");
  assert.equal(env.stock.available("art-1", "wh-1").toDecimal(), "4");

  await FulfillmentCommands.releaseSaleStock(env.stock, created.id);
  assert.equal(env.stock.reservationsFor(created.id)[0].status, "released");
});

test("confirmation: confirmed reservation no longer expires on inventory sweep", async () => {
  const env = createFulfillmentEnvironment();
  env.stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("2") });
  const created = await draftSale(env, { lines: [productLine({ quantity: dec("1") })] });
  await env.transaction(() =>
    FulfillmentCommands.confirmSale(env.context, {
      saleId: created.id,
      expectedRevision: created.revision,
      expiresAt: new Date("2026-01-01T00:00:00.000Z"),
    }),
  );
  const expired = await env.stock.sweepExpired(new Date("2026-02-01T00:00:00.000Z"));
  assert.deepEqual(expired, []);
  const reservations = env.stock.reservationsFor(created.id);
  assert.equal(reservations[0].status, "confirmed");
  assert.equal(reservations[0].remaining.toDecimal(), "1");
  assert.equal(env.stock.available("art-1", "wh-1").toDecimal(), "1");
});

test("confirmation: invalid policy, expiry and missing sale are rejected", async () => {
  const env = createFulfillmentEnvironment();
  const created = await draftSale(env);
  await assert.rejects(
    () =>
      FulfillmentCommands.confirmSale(env.context, {
        saleId: created.id,
        expectedRevision: created.revision,
        stockPolicy: "steal",
      }),
    (error) => assertDomainError(error, "InvalidStockPolicyError", FulfillmentError),
  );
  await assert.rejects(
    () =>
      FulfillmentCommands.confirmSale(env.context, {
        saleId: created.id,
        expectedRevision: created.revision,
        expiresAt: new Date("bad"),
      }),
    (error) => assertDomainError(error, "InvalidStockExpiresAtError", FulfillmentError),
  );
  await assert.rejects(
    () =>
      FulfillmentCommands.confirmSale(env.context, {
        saleId: "missing",
        expectedRevision: 1,
      }),
    (error) => assertDomainError(error, "SaleNotFoundError", SaleError),
  );
  await assert.rejects(
    () =>
      FulfillmentCommands.confirmSale(env.context, {
        saleId: created.id,
        expectedRevision: 99,
      }),
    (error) => assertDomainError(error, "SaleRevisionConflictError", SaleError),
  );
  assert.equal((await SaleQueries.get(env.sales.saleReader, created.id)).status, "draft");
});
