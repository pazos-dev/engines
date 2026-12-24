import test from "node:test";
import assert from "node:assert/strict";

import { FulfillmentCommands, FulfillmentError, SaleCommands } from "../../dist/index.js";
import { amount, assertDomainError } from "../support/fixtures.mjs";
import { createFulfillmentEnvironment } from "../support/fulfillment-fakes.mjs";
import { dec, saleDto, serviceLine } from "../support/fulfillment-fixtures.mjs";

function warrantyMessages(env) {
  return env.outbox.messages.filter(
    (message) => message.topic === "billing.warranty-grant-requested",
  );
}

function withPolicy(line, warrantyPolicy) {
  return { ...line, warrantyPolicy };
}

test("service delivery: records provision fact without stock movement and emits service grant request", async () => {
  const env = createFulfillmentEnvironment();
  const policy = { policyId: "pol-svc", tracking: "quantity", start: "delivery" };
  const sale = await SaleCommands.create(
    env.sales.saleWriter,
    saleDto({
      id: "sale-svc",
      lines: [
        withPolicy(serviceLine({ lineId: "s1", quantity: dec("2") }), policy),
        serviceLine({ lineId: "s2", kind: "manual-service", description: "install" }),
      ],
    }),
  );
  await env.transaction(() =>
    FulfillmentCommands.confirmSale(env.context, {
      saleId: sale.id,
      expectedRevision: sale.revision,
    }),
  );
  const occurredAt = new Date("2026-05-02T12:00:00.000Z");
  const delivery = await env.transaction(() =>
    FulfillmentCommands.registerDelivery(env.context, sale.id, {
      id: "del-svc",
      occurredAt,
      lines: [
        { saleLineId: "s1", quantity: dec("2") },
        { saleLineId: "s2", quantity: dec("1") },
      ],
    }),
  );
  assert.equal(delivery.occurredAt.toISOString(), occurredAt.toISOString());
  assert.deepEqual(
    delivery.lines.map((line) => [line.saleLineId, line.kind, line.warehouseId]),
    [
      ["s1", "service", null],
      ["s2", "manual-service", null],
    ],
  );
  assert.equal(env.stock.movements().length, 0);
  assert.equal(env.stock.reservationsFor(sale.id).length, 0);
  const completed = env.outbox.messages.filter(
    (message) => message.topic === "billing.delivery-completed",
  );
  assert.equal(completed.length, 1);
  const events = warrantyMessages(env);
  assert.equal(events.length, 1);
  assert.equal(events[0].idempotencyKey, "warranty:service-delivery:del-svc:s1");
  assert.deepEqual(events[0].payload, {
    payloadVersion: 1,
    eventKind: "service-delivery",
    sourceDocumentId: "sale-svc",
    sourceLineId: "s1",
    partyId: "party-1",
    sellableId: "svc-1",
    quantity: "2",
    warrantyPolicy: policy,
    occurredAt: occurredAt.toISOString(),
    deliveryId: "del-svc",
  });
});

test("service delivery: unit tracked service requires unitIds and charge lines are rejected", async () => {
  const env = createFulfillmentEnvironment();
  const policy = { policyId: "pol-svc-unit", tracking: "unit" };
  const sale = await SaleCommands.create(
    env.sales.saleWriter,
    saleDto({
      id: "sale-svc-unit",
      lines: [withPolicy(serviceLine({ lineId: "s1", quantity: dec("1") }), policy)],
    }),
  );
  await env.transaction(() =>
    FulfillmentCommands.confirmSale(env.context, {
      saleId: sale.id,
      expectedRevision: sale.revision,
    }),
  );
  await assert.rejects(
    () =>
      FulfillmentCommands.registerDelivery(env.context, sale.id, {
        id: "del-svc-missing",
        lines: [{ saleLineId: "s1", quantity: dec("1") }],
      }),
    (error) => assertDomainError(error, "UnitIdsRequiredError", FulfillmentError),
  );
  const created = await env.transaction(() =>
    FulfillmentCommands.registerDelivery(env.context, sale.id, {
      id: "del-svc-unit",
      lines: [{ saleLineId: "s1", quantity: dec("1"), unitIds: ["su1"] }],
    }),
  );
  assert.equal(created.lines[0].unitIds[0], "su1");
  const events = warrantyMessages(env);
  assert.equal(events.length, 1);
  assert.equal(events[0].idempotencyKey, "warranty:service-delivery:del-svc-unit:s1:su1");
  assert.equal(events[0].payload.quantity, "1");
  assert.deepEqual(events[0].payload.unitIds, ["su1"]);

  const chargeSale = await SaleCommands.create(
    env.sales.saleWriter,
    saleDto({
      id: "sale-charge",
      lines: [
        {
          lineId: "c1",
          kind: "charge",
          description: "handling",
          quantity: dec("1"),
          unitPrice: { kind: "reference", source: "list", referencePrice: amount("5.00") },
        },
      ],
    }),
  );
  await env.transaction(() =>
    FulfillmentCommands.confirmSale(env.context, {
      saleId: chargeSale.id,
      expectedRevision: chargeSale.revision,
    }),
  );
  await assert.rejects(
    () =>
      FulfillmentCommands.registerDelivery(env.context, chargeSale.id, {
        id: "del-charge",
        lines: [{ saleLineId: "c1", quantity: dec("1") }],
      }),
    (error) => assertDomainError(error, "DeliveryLineNotStockAffectingError", FulfillmentError),
  );
});
