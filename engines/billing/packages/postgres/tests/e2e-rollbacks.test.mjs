// Contrato e2e de rollback local: las UoW de emision, entrega y recepcion deben dejar efectos
// parciales en cero y el contador de serie intacto cuando una etapa posterior falla.
import test from "node:test";
import assert from "node:assert/strict";

import { FiscalOperation, FulfillmentCommands, OutboxError } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import {
  confirmedStockSale,
  createFakeStock,
  deliveryInput,
  fulfillmentContext,
  runWithStock,
} from "./support/fulfillment.mjs";
import {
  confirmedReceiptPurchase,
  goodsReceiptContext,
  receiptInput,
  runWithReceiptStock,
} from "./support/goods-receipts.mjs";
import {
  confirmedSale,
  createDraft,
  invoiceDraft,
  issueInvoice,
  registerSeries,
} from "./support/invoicing.mjs";
import { CLOCK } from "./support/notes.mjs";
import { dec, line } from "./support/sales.mjs";
import { POLICY_QTY, warrantyReceiptLine } from "./support/warranty.mjs";

test("e2e rollback: late issue failure leaves no number, usage, obligations, job, fiscal, outbox or key", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await confirmedSale(db, a, "sale-rb", { quantity: dec("2") });
    await registerSeries(db, a, {
      id: "series-rb",
      documentType: "sale-invoice",
      seriesCode: "R",
      numbering: "internal",
      rangeFrom: 1,
      rangeTo: 5,
    });
    await createDraft(
      db,
      a,
      invoiceDraft({
        id: "inv-rb",
        seriesId: "series-rb",
        sourceId: "sale-rb",
        quantity: dec("1"),
      }),
    );
    await db.unitOfWork.run(a, () =>
      db.fiscalOperationWriter.insert(
        new FiscalOperation({
          operationId: "inv-rb",
          documentId: "inv-rb",
          documentKind: "sale-invoice",
          status: "not-required",
        }),
      ),
    );
    await assert.rejects(
      () =>
        issueInvoice(db, a, "inv-rb", {
          idempotencyKey: "issue-rb-key",
          clock: CLOCK,
          paymentPlan: { dueDate: "2026-04-01" },
        }),
      (error) => error.name === "FiscalOperationAlreadyExistsError",
    );
    const invoice = await admin.query(
      "select status, number, issued_at from billing.invoices where company_id = 'company-a' and id = 'inv-rb'",
    );
    assert.deepEqual(invoice.rows[0], { status: "draft", number: null, issued_at: null });
    const counts = await admin.query(
      `select
         (select count(*)::int from billing.source_line_usage where company_id = 'company-a') as usage,
         (select count(*)::int from billing.payment_obligations where company_id = 'company-a') as obligations,
         (select count(*)::int from billing.posting_jobs where company_id = 'company-a') as jobs,
         (select count(*)::int from billing.fiscal_operations where company_id = 'company-a') as fiscal,
         (select count(*)::int from billing.outbox_message where company_id = 'company-a') as outbox,
         (select count(*)::int from billing.idempotency_keys
           where company_id = 'company-a' and operation = 'issue-invoice') as keys,
         (select next_number from billing.document_series
           where company_id = 'company-a' and id = 'series-rb') as next_number`,
    );
    assert.deepEqual(counts.rows[0], {
      usage: 0,
      obligations: 0,
      jobs: 0,
      fiscal: 1,
      outbox: 0,
      keys: 0,
      next_number: 1,
    });
  });
});

test("e2e rollback: fulfillment failure leaves no delivery, totals, outbox or stock consumption", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const stock = createFakeStock();
    stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("5") });
    await confirmedStockSale(db, a, stock, {
      id: "sale-del-rb",
      lines: [
        line("10.00", {
          lineId: "l1",
          kind: "product",
          sellableId: "prod-1",
          quantity: dec("2"),
          stockEffect: { articleId: "art-1", warehouseId: "wh-1" },
          warrantyPolicy: POLICY_QTY,
        }),
      ],
    });
    await db.unitOfWork.run(a, () =>
      db.outbox.enqueue({
        id: "warranty-grant-requested:product-delivery:del-rb:l1",
        topic: "billing.warranty-grant-requested",
        aggregateId: "del-rb",
        idempotencyKey: "warranty:product-delivery:del-rb:l1",
        payload: { payloadVersion: 1, blocker: true },
      }),
    );
    await assert.rejects(
      () =>
        runWithStock(db, stock, a, () =>
          FulfillmentCommands.registerDelivery(
            fulfillmentContext(db, stock),
            "sale-del-rb",
            deliveryInput({ id: "del-rb", quantity: dec("2") }),
          ),
        ),
      (error) => error instanceof OutboxError && error.code === "OUTBOX_DUPLICATE_MESSAGE",
    );
    const counts = await admin.query(
      `select
         (select count(*)::int from billing.deliveries where company_id = 'company-a') as deliveries,
         (select count(*)::int from billing.delivery_lines where company_id = 'company-a') as lines,
         (select count(*)::int from billing.sale_line_delivery_totals
           where company_id = 'company-a') as totals,
         (select count(*)::int from billing.outbox_message where company_id = 'company-a') as outbox`,
    );
    assert.deepEqual(counts.rows[0], { deliveries: 0, lines: 0, totals: 0, outbox: 1 });
    assert.equal(stock.physical("art-1", "wh-1").toDecimal(), "5");
    assert.equal(stock.reservationsFor("sale-del-rb")[0].status, "confirmed");
    assert.equal(stock.reservationsFor("sale-del-rb")[0].remaining.toDecimal(), "2");
  });
});

test("e2e rollback: receipt failure leaves no receipt, lines, totals, outbox or stock entry", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const stock = createFakeStock();
    await confirmedReceiptPurchase(db, a, {
      id: "purchase-rb",
      lines: [
        warrantyReceiptLine("10.00", {
          lineId: "l1",
          quantity: dec("2"),
          warrantyPolicy: POLICY_QTY,
        }),
      ],
    });
    await db.unitOfWork.run(a, () =>
      db.outbox.enqueue({
        id: "warranty-grant-requested:goods-receipt:gr-rb:l1",
        topic: "billing.warranty-grant-requested",
        aggregateId: "gr-rb",
        idempotencyKey: "warranty:goods-receipt:gr-rb:l1",
        payload: { payloadVersion: 1, blocker: true },
      }),
    );
    await assert.rejects(
      () =>
        runWithReceiptStock(db, stock, a, () =>
          FulfillmentCommands.registerGoodsReceipt(
            goodsReceiptContext(db, stock),
            "purchase-rb",
            receiptInput({ id: "gr-rb", quantity: dec("2") }),
          ),
        ),
      (error) => error instanceof OutboxError && error.code === "OUTBOX_DUPLICATE_MESSAGE",
    );
    const counts = await admin.query(
      `select
         (select count(*)::int from billing.goods_receipts where company_id = 'company-a') as receipts,
         (select count(*)::int from billing.goods_receipt_lines where company_id = 'company-a') as lines,
         (select count(*)::int from billing.purchase_line_receipt_totals
           where company_id = 'company-a') as totals,
         (select count(*)::int from billing.outbox_message where company_id = 'company-a') as outbox`,
    );
    assert.deepEqual(counts.rows[0], { receipts: 0, lines: 0, totals: 0, outbox: 1 });
    assert.equal(stock.physical("art-1", "wh-1").toDecimal(), "0");
  });
});
