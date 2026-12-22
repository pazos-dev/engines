import test from "node:test";
import assert from "node:assert/strict";

import { FulfillmentCommands } from "../../dist/index.js";
import { amount } from "../support/fixtures.mjs";
import { createGoodsReceiptEnvironment } from "../support/goods-receipt-fakes.mjs";
import {
  confirmedReceiptPurchase,
  costTax,
  creditTax,
  dec,
  goodsReceiptInput,
  receiptPurchaseLine,
} from "../support/goods-receipt-fixtures.mjs";

function costMessages(env) {
  return env.outbox.messages
    .filter((message) => message.topic === "billing.cost-recorded")
    .map((message) => message.payload);
}

test("goods receipts costing: partial receipts conserve cost minor units and exclude recoverable taxes", async () => {
  const env = createGoodsReceiptEnvironment();
  const purchase = await confirmedReceiptPurchase(env, {
    id: "purchase-cost",
    lines: [
      receiptPurchaseLine("10.00", {
        lineId: "l1",
        quantity: dec("3"),
        taxes: [costTax("0.02", "perception-2"), creditTax("0.21", "vat-21")],
      }),
    ],
    costComponents: [{ kind: "freight", amount: amount("1.00"), lineId: "l1" }],
  });
  for (const id of ["gr-1", "gr-2", "gr-3"]) {
    await env.transaction(() =>
      FulfillmentCommands.registerGoodsReceipt(
        env.context,
        purchase.id,
        goodsReceiptInput({ id, quantity: dec("1") }),
      ),
    );
  }
  const payloads = costMessages(env);
  assert.equal(payloads.length, 3);
  const costs = payloads.map((payload) => BigInt(payload.lines[0].cost.minorUnits));
  assert.deepEqual(costs, [1053n, 1054n, 1053n]);
  assert.deepEqual(
    payloads.map((payload) => BigInt(payload.lines[0].costComponents.minorUnits)),
    [33n, 34n, 33n],
  );
  assert.deepEqual(
    payloads.map((payload) => BigInt(payload.lines[0].recoverableTaxes.minorUnits)),
    [210n, 210n, 210n],
  );
  const totalCost = payloads.reduce(
    (sum, payload) => sum + BigInt(payload.lines[0].cost.minorUnits),
    0n,
  );
  assert.equal(totalCost, 3160n);
  const totalRecoverable = payloads.reduce(
    (sum, payload) => sum + BigInt(payload.lines[0].recoverableTaxes.minorUnits),
    0n,
  );
  assert.equal(totalRecoverable, 630n);
  for (const payload of payloads) {
    const line = payload.lines[0];
    assert.equal(
      BigInt(line.cost.minorUnits),
      BigInt(line.net.minorUnits) +
        BigInt(line.nonRecoverableTaxes.minorUnits) +
        BigInt(line.costComponents.minorUnits),
    );
    assert.equal(line.currency, undefined);
    assert.equal(payload.purchaseId, "purchase-cost");
    assert.match(payload.receiptId, /^gr-/);
    assert.equal(line.purchaseLineId, "l1");
    assert.equal(line.articleId, "art-1");
    assert.equal(line.warehouseId, "wh-1");
    assert.equal(line.totalPurchaseQuantity, "3");
  }
  assert.deepEqual(
    payloads.map((payload) => payload.lines[0].cumulativeReceivedQuantity),
    ["1", "2", "3"],
  );
});

test("goods receipts costing: retry does not double count delivered cost", async () => {
  const env = createGoodsReceiptEnvironment();
  const purchase = await confirmedReceiptPurchase(env, {
    id: "purchase-retry-cost",
    lines: [receiptPurchaseLine("10.00", { quantity: dec("2") })],
  });
  const first = await env.transaction(() =>
    FulfillmentCommands.registerGoodsReceipt(
      env.context,
      purchase.id,
      goodsReceiptInput({ id: "gr-1", quantity: dec("1") }),
    ),
  );
  const replay = await FulfillmentCommands.registerGoodsReceipt(
    env.context,
    purchase.id,
    goodsReceiptInput({ id: "gr-1", quantity: dec("1") }),
  );
  assert.equal(replay.id, first.id);
  assert.equal(costMessages(env).length, 1);
  assert.equal(costMessages(env)[0].lines[0].cost.minorUnits, "1000");
  await env.transaction(() =>
    FulfillmentCommands.registerGoodsReceipt(
      env.context,
      purchase.id,
      goodsReceiptInput({ id: "gr-2", quantity: dec("1") }),
    ),
  );
  const second = costMessages(env)[1];
  assert.equal(second.lines[0].cost.minorUnits, "1000");
  assert.equal(second.lines[0].cumulativeReceivedQuantity, "2");
  const total = costMessages(env).reduce(
    (sum, payload) => sum + BigInt(payload.lines[0].cost.minorUnits),
    0n,
  );
  assert.equal(total, 2000n);
});
