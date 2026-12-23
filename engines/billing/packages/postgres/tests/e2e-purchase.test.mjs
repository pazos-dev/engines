// Contrato e2e de compra. Inventory real, Valuation y Contabilidad quedan verificados solo por
// contrato y dobles funcionales: no hay import ni transaccion distribuida entre motores.
import test from "node:test";
import assert from "node:assert/strict";

import {
  FulfillmentCommands,
  FulfillmentError,
  IntegrationCommands,
  IntegrationQueries,
  ObligationQueries,
} from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { outboxMessages, outboxTopicsFor } from "./support/e2e.mjs";
import {
  confirmedReceiptPurchase,
  costComponent,
  createFakeStock,
  goodsReceiptContext,
  receiptInput,
  receiptLine,
  runWithReceiptStock,
} from "./support/goods-receipts.mjs";
import { createDraft, invoiceDraft, issueInvoice, registerSeries } from "./support/invoicing.mjs";
import { FULL_ACCOUNTS, setMapping } from "./support/integration.mjs";
import { CLOCK, issueCreditNote, noteInput, registerNoteSeries } from "./support/notes.mjs";
import { dec, money } from "./support/purchases.mjs";
import { returnContext, returnInput } from "./support/returns.mjs";

const VAT = {
  status: "taxed",
  definition: {
    taxDefinitionId: "vat-21",
    code: "IVA21",
    name: "IVA 21%",
    rate: dec("0.21"),
    purchaseTreatment: "credit",
  },
};
const PERCEPTION = {
  status: "taxed",
  definition: {
    taxDefinitionId: "perception-2",
    code: "PERCEPTION",
    name: "Perception 2%",
    rate: dec("0.02"),
    purchaseTreatment: "cost",
  },
};

test("e2e purchase: partial receipts, purchase invoice, posting and cost deltas complete", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await setMapping(db, a);
    await registerSeries(db, a, {
      id: "series-purchase",
      documentType: "purchase-invoice",
      seriesCode: "P",
      numbering: "internal",
    });
    await registerNoteSeries(db, a, {
      id: "purchase-note-series",
      documentType: "purchase-credit-note",
      seriesCode: "PCN",
      numbering: "internal",
    });

    const stock = createFakeStock();
    const purchase = await confirmedReceiptPurchase(db, a, {
      id: "purchase-1",
      lines: [
        receiptLine("10.00", {
          lineId: "l1",
          quantity: dec("3"),
          taxes: [VAT, PERCEPTION],
        }),
      ],
      costComponents: [costComponent("freight", "1.00", "l1")],
    });
    assert.equal(purchase.status, "confirmed");

    const context = goodsReceiptContext(db, stock);
    await runWithReceiptStock(db, stock, a, () =>
      FulfillmentCommands.registerGoodsReceipt(
        context,
        "purchase-1",
        receiptInput({ id: "gr-1", quantity: dec("1") }),
      ),
    );
    assert.equal(stock.physical("art-1", "wh-1").toDecimal(), "1");
    await runWithReceiptStock(db, stock, a, () =>
      FulfillmentCommands.registerGoodsReceipt(
        context,
        "purchase-1",
        receiptInput({ id: "gr-2", quantity: dec("2") }),
      ),
    );
    assert.equal(stock.physical("art-1", "wh-1").toDecimal(), "3");

    const costRows = await admin.query(
      `select payload from billing.outbox_message
        where company_id = 'company-a' and topic = 'billing.cost-recorded'
        order by id asc`,
    );
    assert.deepEqual(
      costRows.rows.map((row) => ({
        net: row.payload.lines[0].net.minorUnits,
        recoverable: row.payload.lines[0].recoverableTaxes.minorUnits,
        nonRecoverable: row.payload.lines[0].nonRecoverableTaxes.minorUnits,
        components: row.payload.lines[0].costComponents.minorUnits,
        cost: row.payload.lines[0].cost.minorUnits,
      })),
      [
        { net: "1000", recoverable: "210", nonRecoverable: "20", components: "33", cost: "1053" },
        { net: "2000", recoverable: "420", nonRecoverable: "40", components: "67", cost: "2107" },
      ],
    );
    await assert.rejects(
      () =>
        runWithReceiptStock(db, stock, a, () =>
          FulfillmentCommands.registerGoodsReceipt(
            context,
            "purchase-1",
            receiptInput({ id: "gr-over", quantity: dec("1") }),
          ),
        ),
      (error) => error instanceof FulfillmentError && error.name === "OverReceiptError",
    );
    assert.equal(stock.physical("art-1", "wh-1").toDecimal(), "3");

    await createDraft(
      db,
      a,
      invoiceDraft({
        id: "pinv-1",
        direction: "purchase",
        seriesId: "series-purchase",
        sourceId: "purchase-1",
        sourceLineId: "l1",
        quantity: dec("3"),
        counterparty: { partyId: "supplier-1", name: "Supplier SA" },
        supplierVoucher: { typeCode: "CFE", series: "A", number: "000123" },
      }),
    );
    const invoice = await issueInvoice(db, a, "pinv-1", {
      idempotencyKey: "purchase-issue-key",
      clock: CLOCK,
      paymentPlan: {
        installments: [
          { dueDate: "2026-04-01", amount: money("18.45") },
          { dueDate: "2026-05-01", amount: money("18.45") },
        ],
      },
    });
    assert.equal(invoice.status, "issued");
    assert.equal(invoice.number, 1);
    assert.deepEqual(
      [
        invoice.totals.net.minorUnits,
        invoice.totals.taxes.minorUnits,
        invoice.totals.total.minorUnits,
      ],
      [3000n, 690n, 3690n],
    );

    const obligations = await db.unitOfWork.run(a, () =>
      ObligationQueries.listByInvoice(db.obligationReader, "pinv-1"),
    );
    assert.deepEqual(
      obligations.map((entry) => [
        entry.id,
        entry.kind,
        entry.direction,
        entry.dueDate,
        entry.amount.minorUnits,
      ]),
      [
        ["pinv-1#1", "invoice", "payable", "2026-04-01", 1845n],
        ["pinv-1#2", "invoice", "payable", "2026-05-01", 1845n],
      ],
    );

    const dispatch = await db.unitOfWork.run(a, () =>
      IntegrationQueries.getPostingDispatch(
        db.postingJobReader,
        db.accountingMappingReader,
        "purchase-invoice:pinv-1",
      ),
    );
    assert.equal(dispatch.entryId, "purchase-invoice:pinv-1");
    assert.deepEqual(
      dispatch.lines.map((entry) => [entry.accountId, entry.side, entry.amount.minorUnits]),
      [
        [FULL_ACCOUNTS["purchase-cost"], "debit", 3060n],
        [FULL_ACCOUNTS["input-tax"], "debit", 630n],
        [FULL_ACCOUNTS["accounts-payable"], "credit", 3690n],
      ],
    );
    const debit = dispatch.lines
      .filter((entry) => entry.side === "debit")
      .reduce((sum, entry) => sum + entry.amount.minorUnits, 0n);
    const creditTotal = dispatch.lines
      .filter((entry) => entry.side === "credit")
      .reduce((sum, entry) => sum + entry.amount.minorUnits, 0n);
    assert.equal(debit, creditTotal);
    const posted = await db.unitOfWork.run(a, () =>
      IntegrationCommands.recordPostingSuccess(
        db.postingJobReader,
        db.postingJobWriter,
        "purchase-invoice:pinv-1",
        dispatch.entryId,
      ),
    );
    assert.equal(posted.status, "posted");

    await db.unitOfWork.run(a, () =>
      FulfillmentCommands.registerReturn(
        returnContext(db, stock),
        returnInput({
          id: "ret-supplier-1",
          direction: "supplier",
          purchaseId: "purchase-1",
          quantity: dec("1"),
          destination: "supplier",
          reason: "defective",
        }),
      ),
    );
    assert.equal(stock.physical("art-1", "wh-1").toDecimal(), "2");
    const returnCost = await admin.query(
      `select payload from billing.outbox_message
        where company_id = 'company-a' and id = 'cost-recorded:return:ret-supplier-1'`,
    );
    assert.equal(returnCost.rows.length, 1);
    assert.equal(returnCost.rows[0].payload.kind, "supplier-return");
    assert.equal(returnCost.rows[0].payload.delta.minorUnits, "-1053");
    assert.equal(returnCost.rows[0].payload.lines[0].delta.cost.minorUnits, "-1053");

    const credit = await issueCreditNote(
      db,
      a,
      noteInput({
        id: "cn-purchase-1",
        invoiceId: "pinv-1",
        seriesId: "purchase-note-series",
        amount: money("10.00"),
        reason: "price correction",
        actorId: "buyer-1",
        dueDate: "2026-04-20",
        idempotencyKey: "cn-purchase-key",
      }),
    );
    assert.equal(credit.direction, "purchase");
    assert.equal(credit.number, 1);
    const creditObligations = await db.unitOfWork.run(a, () =>
      ObligationQueries.list(db.obligationReader, {
        limit: 10,
        noteId: "cn-purchase-1",
      }),
    );
    assert.deepEqual(
      creditObligations.items.map((entry) => [
        entry.id,
        entry.kind,
        entry.direction,
        entry.amount.minorUnits,
      ]),
      [["cn-purchase-1#1", "credit-note", "payable", credit.totals.total.minorUnits]],
    );
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          db.session.query(
            "update billing.payment_obligations set amount_minor = amount_minor + 1 where company_id = 'company-a' and id = 'pinv-1#1'",
          ),
        ),
      (error) => error.code === "23514",
    );

    const messages = await outboxMessages(admin, "company-a");
    assert.deepEqual(outboxTopicsFor(messages, "gr-1"), [
      "billing.cost-recorded",
      "billing.goods-received",
    ]);
    assert.deepEqual(outboxTopicsFor(messages, "cn-purchase-1"), [
      "billing.cost-recorded",
      "billing.credit-note-issued",
    ]);
    assert.deepEqual(outboxTopicsFor(messages, "purchase-credit-note:cn-purchase-1"), [
      "billing.posting-requested",
    ]);
    assert.equal(messages.filter((row) => row.topic === "billing.goods-received").length, 2);
    assert.equal(messages.filter((row) => row.topic === "billing.cost-recorded").length, 4);
  });
});
