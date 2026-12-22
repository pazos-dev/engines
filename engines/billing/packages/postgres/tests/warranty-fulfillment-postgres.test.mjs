import test from "node:test";
import assert from "node:assert/strict";

import { FulfillmentCommands, OutboxError } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { createFakeStock } from "./support/fulfillment.mjs";
import { goodsReceiptContext, receiptInput } from "./support/goods-receipts.mjs";
import { returnContext, returnInput } from "./support/returns.mjs";
import { dec, money } from "./support/sales.mjs";
import {
  POLICY_UNIT,
  confirmedServiceSale,
  confirmedWarrantyPurchase,
  stockContext,
} from "./support/warranty.mjs";

test("warranty postgres: goods receipts and returns emit unit events with persisted unit ids", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const stock = createFakeStock();
    await confirmedWarrantyPurchase(db, a, {
      id: "purchase-1",
      quantity: dec("2"),
      warrantyPolicy: POLICY_UNIT,
    });
    const receiptContext = goodsReceiptContext(db, stock);
    const first = await db.unitOfWork.run(a, () =>
      FulfillmentCommands.registerGoodsReceipt(receiptContext, "purchase-1", {
        ...receiptInput({
          id: "gr-u1",
          purchaseLineId: "l1",
          quantity: dec("1"),
        }),
        lines: [
          {
            purchaseLineId: "l1",
            quantity: dec("1"),
            warehouseId: "wh-1",
            unitIds: ["pu1"],
          },
        ],
      }),
    );
    assert.deepEqual(first.lines[0].unitIds, ["pu1"]);
    const storedReceipt = await db.unitOfWork.run(a, () => db.goodsReceiptReader.findById("gr-u1"));
    assert.deepEqual(storedReceipt.lines[0].unitIds, ["pu1"]);
    await db.unitOfWork.run(a, () =>
      FulfillmentCommands.registerGoodsReceipt(
        receiptContext,
        "purchase-1",
        receiptInput({
          id: "gr-u2",
          purchaseLineId: "l1",
          quantity: dec("1"),
          lines: [
            {
              purchaseLineId: "l1",
              quantity: dec("1"),
              warehouseId: "wh-1",
              unitIds: ["pu2"],
            },
          ],
        }),
      ),
    );

    const receiptWarranty = await admin.query(
      `select idempotency_key, payload
         from billing.outbox_message
        where company_id = 'company-a' and topic = 'billing.warranty-grant-requested'
          and payload->>'eventKind' = 'goods-receipt'
        order by idempotency_key`,
    );
    assert.deepEqual(
      receiptWarranty.rows.map((row) => row.idempotency_key),
      ["warranty:goods-receipt:gr-u1:l1:pu1", "warranty:goods-receipt:gr-u2:l1:pu2"],
    );
    assert.equal(receiptWarranty.rows[0].payload.sourceDocumentId, "purchase-1");
    assert.equal(receiptWarranty.rows[0].payload.partyId, "supplier-1");
    assert.deepEqual(receiptWarranty.rows[0].payload.unitIds, ["pu1"]);
    const storedLine = await admin.query(
      `select unit_ids from billing.goods_receipt_lines
        where company_id = 'company-a' and receipt_id = 'gr-u1'`,
    );
    assert.deepEqual(storedLine.rows[0].unit_ids, ["pu1"]);

    const supplierReturn = await db.unitOfWork.run(a, () =>
      FulfillmentCommands.registerReturn(returnContext(db, stock), {
        ...returnInput({
          id: "ret-s1",
          direction: "supplier",
          purchaseId: "purchase-1",
          quantity: dec("1"),
          destination: "supplier",
        }),
        lines: [
          {
            sourceLineId: "l1",
            quantity: dec("1"),
            warehouseId: "wh-1",
            destination: "supplier",
            unitIds: ["pu1"],
          },
        ],
      }),
    );
    assert.deepEqual(supplierReturn.lines[0].unitIds, ["pu1"]);
    const returnWarranty = await admin.query(
      `select idempotency_key, payload
         from billing.outbox_message
        where company_id = 'company-a' and topic = 'billing.warranty-grant-requested'
          and payload->>'eventKind' = 'supplier-return'`,
    );
    assert.equal(returnWarranty.rows.length, 1);
    assert.equal(returnWarranty.rows[0].idempotency_key, "warranty:supplier-return:ret-s1:l1:pu1");
    assert.equal(returnWarranty.rows[0].payload.returnId, "ret-s1");
    assert.equal(returnWarranty.rows[0].payload.sourceDocumentId, "purchase-1");
    const storedReturnLine = await admin.query(
      `select unit_ids from billing.return_lines
        where company_id = 'company-a' and return_id = 'ret-s1'`,
    );
    assert.deepEqual(storedReturnLine.rows[0].unit_ids, ["pu1"]);
  });
});

test("warranty postgres: outbox failure rolls back service delivery, totals and warranty rows", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await confirmedServiceSale(db, a, {
      id: "sale-rb",
      lines: [
        {
          lineId: "s1",
          kind: "service",
          sellableId: "svc-1",
          quantity: dec("1"),
          unitPrice: {
            kind: "reference",
            source: "list",
            referencePrice: money("10.00"),
          },
          warrantyPolicy: { policyId: "pol-rb", tracking: "quantity" },
        },
      ],
    });
    await db.unitOfWork.run(a, () =>
      db.outbox.enqueue({
        id: "warranty-grant-requested:service-delivery:del-rb:s1",
        topic: "billing.warranty-grant-requested",
        aggregateId: "del-rb",
        idempotencyKey: "warranty:service-delivery:del-rb:s1",
        payload: { payloadVersion: 1 },
      }),
    );
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          FulfillmentCommands.registerDelivery(stockContext(db, createFakeStock()), "sale-rb", {
            id: "del-rb",
            lines: [{ saleLineId: "s1", quantity: dec("1") }],
          }),
        ),
      (error) => error instanceof OutboxError && error.code === "OUTBOX_DUPLICATE_MESSAGE",
    );
    const counts = await admin.query(
      `select
         (select count(*)::int from billing.deliveries) as deliveries,
         (select count(*)::int from billing.delivery_lines) as lines,
         (select count(*)::int from billing.sale_line_delivery_totals) as totals,
         (select count(*)::int from billing.outbox_message) as outbox,
         (select count(*)::int from billing.outbox_message
           where topic = 'billing.delivery-completed') as completed`,
    );
    assert.deepEqual(counts.rows[0], {
      deliveries: 0,
      lines: 0,
      totals: 0,
      outbox: 1,
      completed: 0,
    });
  });
});
