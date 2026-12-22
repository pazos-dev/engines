import test from "node:test";
import assert from "node:assert/strict";

import { FulfillmentCommands, FulfillmentError, PurchaseCommands } from "../../dist/index.js";
import { assertDomainError } from "../support/fixtures.mjs";
import { dec } from "../support/fulfillment-fixtures.mjs";
import { createGoodsReceiptEnvironment } from "../support/goods-receipt-fakes.mjs";
import { receiptPurchaseDto, receiptPurchaseLine } from "../support/goods-receipt-fixtures.mjs";

const POLICY_QTY = { policyId: "pol-qty", tracking: "quantity", term: { days: 30 } };
const POLICY_UNIT = { policyId: "pol-unit", tracking: "unit", start: "delivery" };

function warrantyMessages(env) {
  return env.outbox.messages.filter(
    (message) => message.topic === "billing.warranty-grant-requested",
  );
}

function withPolicy(lineInput, warrantyPolicy) {
  return { ...lineInput, warrantyPolicy };
}

function receiptLineWithPolicy(policy, overrides = {}) {
  return withPolicy(
    receiptPurchaseLine("10.00", {
      lineId: overrides.lineId ?? "l1",
      quantity: overrides.quantity,
    }),
    policy,
  );
}

async function confirmedReceiptPurchase(env, id, lines) {
  const created = await PurchaseCommands.create(
    env.purchases.purchaseWriter,
    receiptPurchaseDto({ id, partyId: "supplier-1", lines }),
  );
  return env.transaction(() =>
    PurchaseCommands.confirm(env.purchases.purchaseReader, env.purchases.purchaseWriter, null, {
      purchaseId: created.id,
      expectedRevision: created.revision,
    }),
  );
}

test("goods receipts: partial quantity and unit grants emit stable warranty events and skip no policy", async () => {
  const env = createGoodsReceiptEnvironment();
  const purchase = await confirmedReceiptPurchase(env, "purchase-qty", [
    receiptLineWithPolicy(POLICY_QTY, { quantity: dec("2") }),
  ]);
  const occurredAt = new Date("2026-04-10T09:00:00.000Z");
  await env.transaction(() =>
    FulfillmentCommands.registerGoodsReceipt(env.context, purchase.id, {
      id: "gr-q1",
      occurredAt,
      lines: [{ purchaseLineId: "l1", quantity: dec("1"), warehouseId: "wh-1" }],
    }),
  );
  const replayInput = {
    id: "gr-q1",
    occurredAt,
    lines: [{ purchaseLineId: "l1", quantity: dec("1"), warehouseId: "wh-1" }],
  };
  await env.transaction(() =>
    FulfillmentCommands.registerGoodsReceipt(env.context, purchase.id, replayInput),
  );
  await env.transaction(() =>
    FulfillmentCommands.registerGoodsReceipt(env.context, purchase.id, {
      id: "gr-q2",
      lines: [{ purchaseLineId: "l1", quantity: dec("1"), warehouseId: "wh-1" }],
    }),
  );
  const quantityEvents = warrantyMessages(env);
  assert.equal(quantityEvents.length, 2);
  assert.equal(quantityEvents[0].idempotencyKey, "warranty:goods-receipt:gr-q1:l1");
  assert.deepEqual(quantityEvents[0].payload, {
    payloadVersion: 1,
    eventKind: "goods-receipt",
    sourceDocumentId: "purchase-qty",
    sourceLineId: "l1",
    partyId: "supplier-1",
    sellableId: "prod-1",
    quantity: "1",
    warrantyPolicy: POLICY_QTY,
    occurredAt: occurredAt.toISOString(),
    receiptId: "gr-q1",
  });
  assert.equal(
    quantityEvents.reduce((sum, entry) => sum + Number(entry.payload.quantity), 0),
    2,
  );

  const unitPurchase = await confirmedReceiptPurchase(env, "purchase-unit", [
    receiptLineWithPolicy(POLICY_UNIT, { quantity: dec("2") }),
  ]);
  await assert.rejects(
    () =>
      FulfillmentCommands.registerGoodsReceipt(env.context, unitPurchase.id, {
        id: "gr-unit-missing",
        lines: [{ purchaseLineId: "l1", quantity: dec("1"), warehouseId: "wh-1" }],
      }),
    (error) => assertDomainError(error, "UnitIdsRequiredError", FulfillmentError),
  );
  await env.transaction(() =>
    FulfillmentCommands.registerGoodsReceipt(env.context, unitPurchase.id, {
      id: "gr-u1",
      lines: [
        {
          purchaseLineId: "l1",
          quantity: dec("2"),
          warehouseId: "wh-1",
          unitIds: ["pu1", "pu2"],
        },
      ],
    }),
  );
  const unitEvents = warrantyMessages(env).filter((entry) => entry.aggregateId === "gr-u1");
  assert.deepEqual(
    unitEvents.map((entry) => entry.idempotencyKey),
    ["warranty:goods-receipt:gr-u1:l1:pu1", "warranty:goods-receipt:gr-u1:l1:pu2"],
  );
  assert.deepEqual(unitEvents[0].payload.unitIds, ["pu1"]);
  assert.equal(unitEvents[0].payload.quantity, "1");
});
