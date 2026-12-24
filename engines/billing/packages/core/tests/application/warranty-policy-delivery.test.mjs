import test from "node:test";
import assert from "node:assert/strict";

import {
  FulfillmentCommands,
  FulfillmentError,
  PurchaseCommands,
  SaleCommands,
  SaleError,
} from "../../dist/index.js";
import { assertDomainError, UYU } from "../support/fixtures.mjs";
import { createFulfillmentEnvironment } from "../support/fulfillment-fakes.mjs";
import {
  confirmedStockSale,
  dec,
  productLine,
  saleDto,
  serviceLine,
} from "../support/fulfillment-fixtures.mjs";
import { purchaseLine, purchaseDto } from "../support/purchase-app-fixtures.mjs";

const POLICY = {
  policyId: "pol-1",
  tracking: "quantity",
  term: { months: 90 },
  conditions: ["no-water"],
};

function warrantyMessages(env) {
  return env.outbox.messages.filter(
    (message) => message.topic === "billing.warranty-grant-requested",
  );
}

function withPolicy(line, warrantyPolicy) {
  return { ...line, warrantyPolicy };
}

test("warranty policy: sale and purchase lines keep a frozen opaque snapshot and reject bad envelope", async () => {
  const env = createFulfillmentEnvironment();
  const sale = await SaleCommands.create(
    env.sales.saleWriter,
    saleDto({
      id: "sale-pol",
      currency: UYU,
      lines: [withPolicy(serviceLine({ lineId: "l1" }), POLICY)],
    }),
  );
  assert.deepEqual(sale.lines[0].warrantyPolicy, POLICY);
  assert.equal(Object.isFrozen(sale.lines[0].warrantyPolicy), true);
  assert.equal(Object.isFrozen(sale.lines[0].warrantyPolicy.term), true);
  assert.equal(Object.isFrozen(sale.lines[0].warrantyPolicy.conditions), true);

  const purchases = new Map();
  const purchaseWriter = {
    async insert(purchase) {
      if (purchases.has(purchase.id)) return { status: "idTaken" };
      purchases.set(purchase.id, purchase);
      return { status: "inserted" };
    },
    async update() {
      return "notFound";
    },
  };
  const purchase = await PurchaseCommands.create(
    purchaseWriter,
    purchaseDto({
      id: "purchase-pol",
      lines: [
        withPolicy(purchaseLine("10.00", { lineId: "l1" }), {
          policyId: "pol-unit",
          tracking: "unit",
          start: "delivery",
        }),
      ],
    }),
  );
  assert.equal(purchase.lines[0].warrantyPolicy.policyId, "pol-unit");
  assert.equal(purchase.lines[0].warrantyPolicy.tracking, "unit");
  assert.equal(purchase.lines[0].warrantyPolicy.start, "delivery");

  await assert.rejects(
    () =>
      SaleCommands.create(
        env.sales.saleWriter,
        saleDto({
          id: "sale-bad",
          lines: [withPolicy(serviceLine({ lineId: "l1" }), { tracking: "serial" })],
        }),
      ),
    (error) => assertDomainError(error, "InvalidWarrantyPolicyError", SaleError),
  );
  await assert.rejects(
    () =>
      SaleCommands.create(
        env.sales.saleWriter,
        saleDto({
          id: "sale-bad-id",
          lines: [withPolicy(serviceLine({ lineId: "l1" }), { policyId: " ", tracking: "unit" })],
        }),
      ),
    (error) => assertDomainError(error, "InvalidWarrantyPolicyError", SaleError),
  );
});

test("product delivery: emits quantity grant requests partially, replays cleanly and skips no policy", async () => {
  const env = createFulfillmentEnvironment();
  const sale = await confirmedStockSale(env, {
    id: "sale-qty",
    lines: [
      withPolicy(productLine({ lineId: "l1", quantity: dec("3") }), POLICY),
      productLine({
        lineId: "l2",
        quantity: dec("1"),
        stockEffect: { articleId: "art-2", warehouseId: "wh-1" },
      }),
    ],
    stocks: [
      { articleId: "art-1", warehouseId: "wh-1", quantity: dec("5") },
      { articleId: "art-2", warehouseId: "wh-1", quantity: dec("2") },
    ],
  });
  const occurredAt = new Date("2026-04-01T10:00:00.000Z");
  const first = await env.transaction(() =>
    FulfillmentCommands.registerDelivery(env.context, sale.id, {
      id: "del-1",
      occurredAt,
      lines: [
        { saleLineId: "l1", quantity: dec("1"), warehouseId: "wh-1" },
        { saleLineId: "l2", quantity: dec("1"), warehouseId: "wh-1" },
      ],
    }),
  );
  assert.equal(first.id, "del-1");
  const firstEvents = warrantyMessages(env);
  assert.equal(firstEvents.length, 1);
  const message = firstEvents[0];
  assert.equal(message.aggregateId, "del-1");
  assert.equal(message.idempotencyKey, "warranty:product-delivery:del-1:l1");
  assert.deepEqual(message.payload, {
    payloadVersion: 1,
    eventKind: "product-delivery",
    sourceDocumentId: "sale-qty",
    sourceLineId: "l1",
    partyId: "party-1",
    sellableId: "prod-1",
    quantity: "1",
    warrantyPolicy: POLICY,
    occurredAt: occurredAt.toISOString(),
    deliveryId: "del-1",
  });

  const replay = await env.transaction(() =>
    FulfillmentCommands.registerDelivery(env.context, sale.id, {
      id: "del-1",
      occurredAt,
      lines: [
        { saleLineId: "l1", quantity: dec("1"), warehouseId: "wh-1" },
        { saleLineId: "l2", quantity: dec("1"), warehouseId: "wh-1" },
      ],
    }),
  );
  assert.equal(replay.id, "del-1");
  assert.equal(warrantyMessages(env).length, 1);

  await env.transaction(() =>
    FulfillmentCommands.registerDelivery(env.context, sale.id, {
      id: "del-2",
      lines: [{ saleLineId: "l1", quantity: dec("2"), warehouseId: "wh-1" }],
    }),
  );
  const events = warrantyMessages(env);
  assert.equal(events.length, 2);
  assert.equal(events[1].idempotencyKey, "warranty:product-delivery:del-2:l1");
  assert.equal(events[1].payload.quantity, "2");
  assert.equal(events[1].payload.occurredAt, null);
  const total = events.reduce((sum, entry) => sum + Number(entry.payload.quantity), 0);
  assert.equal(total, 3);
});

test("unit tracked delivery: emits one stable event per unit and validates unitIds", async () => {
  const env = createFulfillmentEnvironment();
  const policy = { policyId: "pol-unit", tracking: "unit", start: "delivery" };
  const sale = await confirmedStockSale(env, {
    id: "sale-unit",
    quantity: dec("3"),
    lines: [withPolicy(productLine({ lineId: "l1", quantity: dec("3") }), policy)],
  });
  await env.transaction(() =>
    FulfillmentCommands.registerDelivery(env.context, sale.id, {
      id: "del-u1",
      lines: [
        {
          saleLineId: "l1",
          quantity: dec("1"),
          warehouseId: "wh-1",
          unitIds: ["u1"],
        },
      ],
    }),
  );
  await env.transaction(() =>
    FulfillmentCommands.registerDelivery(env.context, sale.id, {
      id: "del-u2",
      lines: [
        {
          saleLineId: "l1",
          quantity: dec("2"),
          warehouseId: "wh-1",
          unitIds: ["u2", "u3"],
        },
      ],
    }),
  );
  const events = warrantyMessages(env);
  assert.deepEqual(
    events.map((entry) => entry.idempotencyKey),
    [
      "warranty:product-delivery:del-u1:l1:u1",
      "warranty:product-delivery:del-u2:l1:u2",
      "warranty:product-delivery:del-u2:l1:u3",
    ],
  );
  assert.deepEqual(events[2].payload, {
    payloadVersion: 1,
    eventKind: "product-delivery",
    sourceDocumentId: "sale-unit",
    sourceLineId: "l1",
    partyId: "party-1",
    sellableId: "prod-1",
    quantity: "1",
    unitIds: ["u3"],
    warrantyPolicy: policy,
    occurredAt: null,
    deliveryId: "del-u2",
  });

  const missing = await confirmedStockSale(env, {
    id: "sale-unit-missing",
    quantity: dec("1"),
    lines: [withPolicy(productLine({ lineId: "l1", quantity: dec("1") }), policy)],
  });
  await assert.rejects(
    () =>
      FulfillmentCommands.registerDelivery(env.context, missing.id, {
        id: "del-missing",
        lines: [{ saleLineId: "l1", quantity: dec("1"), warehouseId: "wh-1" }],
      }),
    (error) => assertDomainError(error, "UnitIdsRequiredError", FulfillmentError),
  );
  await assert.rejects(
    () =>
      FulfillmentCommands.registerDelivery(env.context, missing.id, {
        id: "del-short",
        lines: [
          {
            saleLineId: "l1",
            quantity: dec("1"),
            warehouseId: "wh-1",
            unitIds: ["u1", "u2"],
          },
        ],
      }),
    (error) => assertDomainError(error, "UnitIdsQuantityMismatchError", FulfillmentError),
  );
  await assert.rejects(
    () =>
      FulfillmentCommands.registerDelivery(env.context, missing.id, {
        id: "del-dup",
        lines: [
          {
            saleLineId: "l1",
            quantity: dec("2"),
            warehouseId: "wh-1",
            unitIds: ["u1", "u1"],
          },
        ],
      }),
    (error) => assertDomainError(error, "InvalidUnitIdsError", FulfillmentError),
  );

  const qtySale = await confirmedStockSale(env, {
    id: "sale-qty-forbid",
    quantity: dec("1"),
    lines: [withPolicy(productLine({ lineId: "l1", quantity: dec("1") }), POLICY)],
  });
  await assert.rejects(
    () =>
      FulfillmentCommands.registerDelivery(env.context, qtySale.id, {
        id: "del-forbid",
        lines: [
          {
            saleLineId: "l1",
            quantity: dec("1"),
            warehouseId: "wh-1",
            unitIds: ["u1"],
          },
        ],
      }),
    (error) => assertDomainError(error, "UnitIdsNotAllowedError", FulfillmentError),
  );
});
