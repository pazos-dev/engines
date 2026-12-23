// Contrato e2e de venta de mostrador. Integraciones externas (Inventory real, Warranty, Contabilidad,
// DGI/CFE) se verifican solo por contrato/fake porque esos motores o adaptadores no estan disponibles.
import test from "node:test";
import assert from "node:assert/strict";

import {
  FiscalCommands,
  FiscalQueries,
  FulfillmentCommands,
  IntegrationCommands,
  IntegrationQueries,
  ObligationQueries,
} from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import {
  createFakeFiscalPort,
  fiscalWorkerContext,
  outboxMessages,
  outboxTopicsFor,
  setFiscalRequired,
} from "./support/e2e.mjs";
import {
  createFakeStock,
  draftStockSale,
  fulfillmentContext,
  runWithStock,
} from "./support/fulfillment.mjs";
import {
  createDraft,
  invoiceDraft,
  issueInvoice,
  registerSeries,
  taxApplication,
} from "./support/invoicing.mjs";
import { FULL_ACCOUNTS, setMapping } from "./support/integration.mjs";
import { CLOCK } from "./support/notes.mjs";
import { dec, line, money } from "./support/sales.mjs";
import { POLICY_QTY } from "./support/warranty.mjs";

const AUTH_AT = new Date("2026-03-16T10:00:00.000Z");
const OCCURRED_AT = new Date("2026-03-15T09:00:00.000Z");

test("e2e counter sale: reservation, delivery, invoice, posting and fiscal complete with exact effects", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await setMapping(db, a);
    await setFiscalRequired(db, a, "sale-invoice", true);
    await registerSeries(db, a, {
      id: "series-counter",
      documentType: "sale-invoice",
      seriesCode: "A",
      numbering: "internal",
    });

    const stock = createFakeStock();
    stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("5") });
    const draft = await draftStockSale(db, a, {
      id: "sale-counter",
      lines: [
        line("10.00", {
          lineId: "l1",
          kind: "product",
          sellableId: "prod-1",
          quantity: dec("2"),
          stockEffect: { articleId: "art-1", warehouseId: "wh-1" },
          taxes: [taxApplication()],
          warrantyPolicy: POLICY_QTY,
        }),
      ],
    });
    const context = fulfillmentContext(db, stock);
    const counter = await runWithStock(db, stock, a, () =>
      FulfillmentCommands.confirmCounterSale(context, {
        saleId: draft.id,
        expectedRevision: draft.revision,
        idempotencyKey: "counter-key-1",
        occurredAt: OCCURRED_AT,
      }),
    );
    assert.equal(counter.sale.status, "confirmed");
    assert.equal(counter.delivery.id, "sale-counter#counter");
    assert.equal(stock.physical("art-1", "wh-1").toDecimal(), "3");
    assert.equal(stock.reservationsFor("sale-counter")[0].status, "consumed");

    const beforeInvoice = await outboxMessages(admin, "company-a");
    assert.deepEqual(outboxTopicsFor(beforeInvoice, "sale-counter#counter"), [
      "billing.delivery-completed",
      "billing.warranty-grant-requested",
    ]);
    const warranty = beforeInvoice.find((row) => row.topic === "billing.warranty-grant-requested");
    assert.equal(warranty.idempotency_key, "warranty:product-delivery:sale-counter#counter:l1");
    assert.equal(warranty.payload.eventKind, "product-delivery");
    assert.equal(warranty.payload.quantity, "2");

    await createDraft(
      db,
      a,
      invoiceDraft({
        id: "inv-counter",
        seriesId: "series-counter",
        sourceId: "sale-counter",
        sourceLineId: "l1",
        quantity: dec("2"),
        counterparty: { partyId: "party-1", name: "ACME" },
      }),
    );
    const invoice = await issueInvoice(db, a, "inv-counter", {
      idempotencyKey: "issue-counter-key",
      clock: CLOCK,
      paymentPlan: {
        installments: [
          { dueDate: "2026-04-01", amount: money("12.10") },
          { dueDate: "2026-05-01", amount: money("12.10") },
        ],
      },
    });
    assert.equal(invoice.status, "issued");
    assert.equal(invoice.number, 1);
    assert.equal(invoice.totals.net.minorUnits, 2000n);
    assert.equal(invoice.totals.taxes.minorUnits, 420n);
    assert.equal(invoice.totals.total.minorUnits, 2420n);
    assert.equal(invoice.accountingDate, "2026-03-15");

    const obligations = await db.unitOfWork.run(a, () =>
      ObligationQueries.listByInvoice(db.obligationReader, "inv-counter"),
    );
    assert.deepEqual(
      obligations.map((entry) => [
        entry.id,
        entry.kind,
        entry.direction,
        entry.partyId,
        entry.dueDate,
        entry.amount.minorUnits,
      ]),
      [
        ["inv-counter#1", "invoice", "receivable", "party-1", "2026-04-01", 1210n],
        ["inv-counter#2", "invoice", "receivable", "party-1", "2026-05-01", 1210n],
      ],
    );
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          db.session.query(
            "update billing.payment_obligations set amount_minor = amount_minor + 1 where company_id = 'company-a' and id = 'inv-counter#1'",
          ),
        ),
      (error) => error.code === "23514",
    );

    const job = await db.unitOfWork.run(a, () =>
      IntegrationQueries.getPostingJob(db.postingJobReader, "sale-invoice:inv-counter"),
    );
    assert.equal(job.status, "pending");
    assert.deepEqual(
      job.lines.map((entry) => [entry.role, entry.side, entry.amount.minorUnits]),
      [
        ["accounts-receivable", "debit", 2420n],
        ["sales-revenue", "credit", 2000n],
        ["output-tax", "credit", 420n],
      ],
    );
    const dispatch = await db.unitOfWork.run(a, () =>
      IntegrationQueries.getPostingDispatch(
        db.postingJobReader,
        db.accountingMappingReader,
        "sale-invoice:inv-counter",
      ),
    );
    assert.equal(dispatch.entryId, "sale-invoice:inv-counter");
    assert.equal(dispatch.idempotencyKey, "posting:sale-invoice:inv-counter");
    assert.deepEqual(
      dispatch.lines.map((entry) => [entry.accountId, entry.side, entry.amount.minorUnits]),
      [
        [FULL_ACCOUNTS["accounts-receivable"], "debit", 2420n],
        [FULL_ACCOUNTS["sales-revenue"], "credit", 2000n],
        [FULL_ACCOUNTS["output-tax"], "credit", 420n],
      ],
    );
    const posted = await db.unitOfWork.run(a, () =>
      IntegrationCommands.recordPostingSuccess(
        db.postingJobReader,
        db.postingJobWriter,
        "sale-invoice:inv-counter",
        dispatch.entryId,
      ),
    );
    assert.equal(posted.status, "posted");
    assert.equal(posted.entryId, dispatch.entryId);

    const pendingFiscal = await db.unitOfWork.run(a, () =>
      FiscalQueries.getFiscalStatus(db.fiscalOperationReader, "inv-counter"),
    );
    assert.equal(pendingFiscal.status, "pending");
    const port = createFakeFiscalPort({
      query: [{ status: "pending" }],
      request: [
        {
          status: "authorized",
          authorizationCode: "AUTH-1",
          authorizedAt: AUTH_AT,
          evidence: { provider: "fake", receipt: "r-1" },
        },
      ],
    });
    const fiscal = await db.unitOfWork.run(a, () =>
      FiscalCommands.processFiscalOperation(fiscalWorkerContext(db, port.port), "inv-counter"),
    );
    assert.equal(fiscal.status, "authorized");
    assert.equal(fiscal.authorizationCode, "AUTH-1");
    assert.equal(fiscal.fiscalNumber, 1);
    assert.deepEqual(fiscal.evidence, { provider: "fake", receipt: "r-1" });
    assert.deepEqual(
      port.requestCalls.map((request) => request.operationId),
      ["inv-counter"],
    );
    assert.equal(
      (await db.unitOfWork.run(a, () => db.invoiceReader.findById("inv-counter"))).number,
      1,
    );
    const replay = await db.unitOfWork.run(a, () =>
      FiscalCommands.processFiscalOperation(fiscalWorkerContext(db, port.port), "inv-counter"),
    );
    assert.equal(replay.status, "authorized");

    const messages = await outboxMessages(admin, "company-a");
    assert.deepEqual(outboxTopicsFor(messages, "inv-counter"), [
      "billing.fiscal-authorization-requested",
      "billing.invoice-issued",
    ]);
    assert.deepEqual(outboxTopicsFor(messages, "sale-invoice:inv-counter"), [
      "billing.posting-requested",
    ]);
    assert.equal(messages.length, 5);
    const persisted = await admin.query(
      `select
         (select count(*)::int from billing.payment_obligations where invoice_id = 'inv-counter') as obligations,
         (select count(*)::int from billing.posting_jobs where fact_id = 'sale-invoice:inv-counter') as jobs,
         (select count(*)::int from billing.fiscal_operations where operation_id = 'inv-counter') as fiscal`,
    );
    assert.deepEqual(persisted.rows[0], { obligations: 2, jobs: 1, fiscal: 1 });
  });
});
