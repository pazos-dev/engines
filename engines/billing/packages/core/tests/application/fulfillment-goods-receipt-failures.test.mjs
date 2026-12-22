import test from "node:test";
import assert from "node:assert/strict";

import {
  FulfillmentCommands,
  FulfillmentError,
  FulfillmentQueries,
  OutboxError,
  PurchaseCommands,
  PurchaseError,
} from "../../dist/index.js";
import { assertDomainError } from "../support/fixtures.mjs";
import { createGoodsReceiptEnvironment } from "../support/goods-receipt-fakes.mjs";
import {
  confirmedReceiptPurchase,
  dec,
  goodsReceiptInput,
  receiptPurchaseDto,
  receiptPurchaseLine,
} from "../support/goods-receipt-fixtures.mjs";

test("goods receipts: retries, over-receipts, invalid states and rollback keep effects exact", async () => {
  const env = createGoodsReceiptEnvironment();
  const draft = await PurchaseCommands.create(
    env.purchases.purchaseWriter,
    receiptPurchaseDto({ id: "purchase-draft" }),
  );
  await assert.rejects(
    () =>
      FulfillmentCommands.registerGoodsReceipt(
        env.context,
        draft.id,
        goodsReceiptInput({ id: "gr-draft" }),
      ),
    (error) => assertDomainError(error, "PurchaseNotConfirmedError", FulfillmentError),
  );
  await assert.rejects(
    () =>
      FulfillmentCommands.registerGoodsReceipt(
        env.context,
        "missing",
        goodsReceiptInput({ id: "gr-missing" }),
      ),
    (error) => assertDomainError(error, "PurchaseNotFoundError", PurchaseError),
  );

  const purchase = await confirmedReceiptPurchase(env, {
    id: "purchase-1",
    lines: [receiptPurchaseLine("10.00", { quantity: dec("2") })],
  });
  const first = await env.transaction(() =>
    FulfillmentCommands.registerGoodsReceipt(
      env.context,
      purchase.id,
      goodsReceiptInput({ id: "gr-1", quantity: dec("2") }),
    ),
  );
  const replay = await FulfillmentCommands.registerGoodsReceipt(
    env.context,
    purchase.id,
    goodsReceiptInput({ id: "gr-1", quantity: dec("2") }),
  );
  assert.equal(replay.id, first.id);
  assert.equal(env.outbox.messages.length, 2);
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "2");

  await assert.rejects(
    () =>
      env.transaction(() =>
        FulfillmentCommands.registerGoodsReceipt(
          env.context,
          purchase.id,
          goodsReceiptInput({ id: "gr-2", quantity: dec("1") }),
        ),
      ),
    (error) => assertDomainError(error, "OverReceiptError", FulfillmentError),
  );
  assert.equal(await env.goodsReceipts.goodsReceiptReader.findById("gr-2"), null);
  assert.equal(env.outbox.messages.length, 2);
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "2");

  await assert.rejects(
    () =>
      FulfillmentCommands.registerGoodsReceipt(
        env.context,
        purchase.id,
        goodsReceiptInput({ id: "gr-1", quantity: dec("1") }),
      ),
    (error) => assertDomainError(error, "GoodsReceiptConflictError", FulfillmentError),
  );
  await assert.rejects(
    () =>
      FulfillmentCommands.registerGoodsReceipt(
        env.context,
        purchase.id,
        goodsReceiptInput({ id: "gr-line", purchaseLineId: "missing" }),
      ),
    (error) => assertDomainError(error, "GoodsReceiptPurchaseLineNotFoundError", FulfillmentError),
  );
  await assert.rejects(
    () =>
      FulfillmentCommands.registerGoodsReceipt(
        env.context,
        purchase.id,
        goodsReceiptInput({ id: "gr-wh", warehouseId: "other-wh" }),
      ),
    (error) => assertDomainError(error, "GoodsReceiptWarehouseMismatchError", FulfillmentError),
  );

  const servicePurchase = await confirmedReceiptPurchase(env, {
    id: "purchase-service",
    lines: [receiptPurchaseLine("10.00", { lineId: "svc", kind: "service", sellableId: "svc-1" })],
  });
  await assert.rejects(
    () =>
      FulfillmentCommands.registerGoodsReceipt(
        env.context,
        servicePurchase.id,
        goodsReceiptInput({ id: "gr-service", purchaseLineId: "svc" }),
      ),
    (error) => assertDomainError(error, "GoodsReceiptLineNotStockAffectingError", FulfillmentError),
  );

  await env.transaction(() =>
    PurchaseCommands.close(env.purchases.purchaseReader, env.purchases.purchaseWriter, {
      purchaseId: purchase.id,
      expectedRevision: 2,
    }),
  );
  await assert.rejects(
    () =>
      FulfillmentCommands.registerGoodsReceipt(
        env.context,
        purchase.id,
        goodsReceiptInput({ id: "gr-closed", quantity: dec("1") }),
      ),
    (error) => assertDomainError(error, "PurchaseNotConfirmedError", FulfillmentError),
  );
});

test("goods receipts: outbox failure rolls back receipt, accumulator and stock receive", async () => {
  const env = createGoodsReceiptEnvironment();
  const purchase = await confirmedReceiptPurchase(env, {
    id: "purchase-rb",
    lines: [receiptPurchaseLine("10.00", { quantity: dec("2") })],
  });
  await env.transaction(() =>
    env.outbox.outbox.enqueue({
      id: "cost-recorded:gr-blocked",
      topic: "billing.cost-recorded",
      aggregateId: "gr-blocked",
      idempotencyKey: "goods-receipt:gr-blocked:cost-recorded",
      payload: { payloadVersion: 1, blocker: true },
    }),
  );
  const before = env.snapshot();
  await assert.rejects(
    () =>
      env.transaction(() =>
        FulfillmentCommands.registerGoodsReceipt(
          env.context,
          purchase.id,
          goodsReceiptInput({ id: "gr-blocked", quantity: dec("2") }),
        ),
      ),
    (error) => error instanceof OutboxError && error.code === "OUTBOX_DUPLICATE_MESSAGE",
  );
  assert.equal(await env.goodsReceipts.goodsReceiptReader.findById("gr-blocked"), null);
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "0");
  assert.equal(env.outbox.messages.length, before.outbox.messages.length);
  const progress = await FulfillmentQueries.getPurchaseFulfillmentProgress(
    env.purchases.purchaseReader,
    env.goodsReceipts.goodsReceiptReader,
    purchase.id,
  );
  assert.equal(progress.status, "pending");
  assert.equal(progress.pendingQuantity.toDecimal(), "2");
});
