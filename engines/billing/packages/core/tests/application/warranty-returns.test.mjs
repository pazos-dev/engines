import test from "node:test";
import assert from "node:assert/strict";

import {
  FulfillmentCommands,
  FulfillmentError,
  PurchaseCommands,
  SaleCommands,
} from "../../dist/index.js";
import { assertDomainError } from "../support/fixtures.mjs";
import { dec, productLine, saleDto } from "../support/fulfillment-fixtures.mjs";
import { receiptPurchaseDto, receiptPurchaseLine } from "../support/goods-receipt-fixtures.mjs";
import { createReturnEnvironment, returnInput } from "../support/returns-fixtures.mjs";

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

async function deliveredSaleWithPolicy(env, options) {
  env.stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("5") });
  const created = await SaleCommands.create(
    env.sales.saleWriter,
    saleDto({
      id: options.id,
      lines: [
        withPolicy(productLine({ lineId: "l1", quantity: options.quantity }), options.policy),
      ],
    }),
  );
  const deliveryContext = {
    sales: env.sales.saleReader,
    saleWriter: env.sales.saleWriter,
    roundingPolicies: env.sales.roundingPolicies,
    deliveries: env.fulfillment.deliveryReader,
    deliveryWriter: env.fulfillment.deliveryWriter,
    stock: env.stock,
    outbox: env.outbox.outbox,
    idempotency: env.sales.idempotency,
  };
  await env.transaction(() =>
    FulfillmentCommands.confirmSale(deliveryContext, {
      saleId: created.id,
      expectedRevision: created.revision,
    }),
  );
  await env.transaction(() =>
    FulfillmentCommands.registerDelivery(deliveryContext, created.id, {
      id: options.deliveryId,
      lines: [
        {
          saleLineId: "l1",
          quantity: options.quantity,
          warehouseId: "wh-1",
          ...(options.unitIds === undefined ? {} : { unitIds: options.unitIds }),
        },
      ],
    }),
  );
  return created;
}

test("customer returns: emit warranty event with returned quantity/units and source policy", async () => {
  const env = createReturnEnvironment();
  const sale = await deliveredSaleWithPolicy(env, {
    id: "sale-ret-qty",
    deliveryId: "del-ret-qty",
    quantity: dec("2"),
    policy: POLICY_QTY,
  });
  const input = returnInput({
    id: "ret-c1",
    direction: "customer",
    saleId: sale.id,
    quantity: dec("1"),
    destination: "quarantine",
  });
  await env.transaction(() => FulfillmentCommands.registerReturn(env.context, input));
  const events = warrantyMessages(env).filter(
    (message) => message.payload.eventKind === "customer-return",
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].idempotencyKey, "warranty:customer-return:ret-c1:l1");
  assert.deepEqual(events[0].payload, {
    payloadVersion: 1,
    eventKind: "customer-return",
    sourceDocumentId: "sale-ret-qty",
    sourceLineId: "l1",
    partyId: "party-1",
    sellableId: "prod-1",
    quantity: "1",
    warrantyPolicy: POLICY_QTY,
    occurredAt: null,
    returnId: "ret-c1",
  });
  await env.transaction(() =>
    FulfillmentCommands.registerReturn(env.context, {
      ...input,
      id: "ret-c2",
      lines: [{ ...input.lines[0], quantity: dec("1") }],
    }),
  );
  const customerEvents = warrantyMessages(env).filter(
    (message) => message.payload.eventKind === "customer-return",
  );
  assert.equal(customerEvents.length, 2);
  assert.equal(
    customerEvents.reduce((sum, entry) => sum + Number(entry.payload.quantity), 0),
    2,
  );
});

test("returns: unit tracked source requires and emits returned units", async () => {
  const env = createReturnEnvironment();
  const sale = await deliveredSaleWithPolicy(env, {
    id: "sale-ret-unit",
    deliveryId: "del-ret-unit",
    quantity: dec("2"),
    policy: POLICY_UNIT,
    unitIds: ["u1", "u2"],
  });
  const base = returnInput({
    id: "ret-u-bad",
    direction: "customer",
    saleId: sale.id,
    quantity: dec("1"),
    destination: "quarantine",
  });
  await assert.rejects(
    () => env.transaction(() => FulfillmentCommands.registerReturn(env.context, base)),
    (error) => assertDomainError(error, "UnitIdsRequiredError", FulfillmentError),
  );
  const withUnits = {
    ...base,
    id: "ret-u1",
    lines: [{ ...base.lines[0], unitIds: ["u2"] }],
  };
  await env.transaction(() => FulfillmentCommands.registerReturn(env.context, withUnits));
  const events = warrantyMessages(env).filter((entry) => entry.aggregateId === "ret-u1");
  assert.equal(events.length, 1);
  assert.equal(events[0].idempotencyKey, "warranty:customer-return:ret-u1:l1:u2");
  assert.deepEqual(events[0].payload.unitIds, ["u2"]);
  assert.equal(events[0].payload.quantity, "1");
});

test("supplier returns: emit supplier return event and reject forbidden unitIds without policy", async () => {
  const env = createReturnEnvironment();
  const purchase = await PurchaseCommands.create(
    env.purchases.purchaseWriter,
    receiptPurchaseDto({
      id: "purchase-ret",
      partyId: "supplier-1",
      lines: [receiptLineWithPolicy(POLICY_QTY, { quantity: dec("2") })],
    }),
  );
  await env.transaction(() =>
    PurchaseCommands.confirm(env.purchases.purchaseReader, env.purchases.purchaseWriter, null, {
      purchaseId: purchase.id,
      expectedRevision: purchase.revision,
    }),
  );
  const receiptContext = {
    purchases: env.purchases.purchaseReader,
    goodsReceipts: env.goodsReceipts.goodsReceiptReader,
    goodsReceiptWriter: env.goodsReceipts.goodsReceiptWriter,
    stock: env.stock,
    outbox: env.outbox.outbox,
  };
  await env.transaction(() =>
    FulfillmentCommands.registerGoodsReceipt(receiptContext, purchase.id, {
      id: "gr-ret",
      lines: [{ purchaseLineId: "l1", quantity: dec("2"), warehouseId: "wh-1" }],
    }),
  );
  const supplierReturn = returnInput({
    id: "ret-s1",
    direction: "supplier",
    purchaseId: purchase.id,
    quantity: dec("1"),
    destination: "supplier",
  });
  await env.transaction(() => FulfillmentCommands.registerReturn(env.context, supplierReturn));
  const event = warrantyMessages(env).find((entry) => entry.aggregateId === "ret-s1");
  assert.equal(event.idempotencyKey, "warranty:supplier-return:ret-s1:l1");
  assert.equal(event.payload.eventKind, "supplier-return");
  assert.equal(event.payload.sourceDocumentId, "purchase-ret");
  assert.equal(event.payload.partyId, "supplier-1");

  const noPolicy = await PurchaseCommands.create(
    env.purchases.purchaseWriter,
    receiptPurchaseDto({
      id: "purchase-no-policy",
      partyId: "supplier-1",
      lines: [receiptPurchaseLine("10.00", { lineId: "l1", quantity: dec("1") })],
    }),
  );
  await env.transaction(() =>
    PurchaseCommands.confirm(env.purchases.purchaseReader, env.purchases.purchaseWriter, null, {
      purchaseId: noPolicy.id,
      expectedRevision: noPolicy.revision,
    }),
  );
  await env.transaction(() =>
    FulfillmentCommands.registerGoodsReceipt(receiptContext, noPolicy.id, {
      id: "gr-no-policy",
      lines: [{ purchaseLineId: "l1", quantity: dec("1"), warehouseId: "wh-1" }],
    }),
  );
  const before = warrantyMessages(env).length;
  assert.equal(
    warrantyMessages(env).some((message) => message.payload.receiptId === "gr-no-policy"),
    false,
  );
  await assert.rejects(
    () =>
      env.transaction(() =>
        FulfillmentCommands.registerReturn(env.context, {
          ...supplierReturn,
          id: "ret-no-policy",
          purchaseId: noPolicy.id,
          lines: [{ ...supplierReturn.lines[0], unitIds: ["u1"] }],
        }),
      ),
    (error) => assertDomainError(error, "UnitIdsNotAllowedError", FulfillmentError),
  );
  assert.equal(warrantyMessages(env).length, before);
});
