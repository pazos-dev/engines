// Contrato e2e de fallos de posteo y autorizacion fiscal. El adaptador fiscal es un fake funcional
// por contrato: timeout es pending, nunca rechazo; DGI/CFE real queda fuera de Billing (T12/host).
import test from "node:test";
import assert from "node:assert/strict";

import {
  FiscalCommands,
  FiscalQueries,
  IntegrationCommands,
  IntegrationError,
  IntegrationQueries,
  ObligationQueries,
} from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { createFakeFiscalPort, fiscalWorkerContext, setFiscalRequired } from "./support/e2e.mjs";
import { setMapping } from "./support/integration.mjs";
import { registerSeries } from "./support/invoicing.mjs";
import { issuedSaleInvoice } from "./support/notes.mjs";

const AUTH_AT = new Date("2026-03-16T10:00:00.000Z");

test("e2e posting failure: retry reuses entryId and accounting key without duplicate jobs or obligations", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await setMapping(db, a);
    await issuedSaleInvoice(db, a, { invoiceId: "inv-post", saleId: "sale-post" });

    const before = await db.unitOfWork.run(a, () =>
      IntegrationQueries.getPostingDispatch(
        db.postingJobReader,
        db.accountingMappingReader,
        "sale-invoice:inv-post",
      ),
    );
    const failed = await db.unitOfWork.run(a, () =>
      IntegrationCommands.recordPostingFailure(
        db.postingJobReader,
        db.postingJobWriter,
        "sale-invoice:inv-post",
        "accounting timeout",
      ),
    );
    assert.equal(failed.status, "failed");
    assert.equal(failed.attempts, 1);
    const retried = await db.unitOfWork.run(a, () =>
      IntegrationCommands.retryPosting(
        db.postingJobReader,
        db.postingJobWriter,
        db.outbox,
        "sale-invoice:inv-post",
      ),
    );
    assert.equal(retried.status, "pending");
    assert.equal(retried.attempts, 1);
    assert.equal(retried.lastError, "accounting timeout");
    const after = await db.unitOfWork.run(a, () =>
      IntegrationQueries.getPostingDispatch(
        db.postingJobReader,
        db.accountingMappingReader,
        "sale-invoice:inv-post",
      ),
    );
    assert.equal(after.entryId, before.entryId);
    assert.equal(after.idempotencyKey, before.idempotencyKey);
    const posted = await db.unitOfWork.run(a, () =>
      IntegrationCommands.recordPostingSuccess(
        db.postingJobReader,
        db.postingJobWriter,
        "sale-invoice:inv-post",
        after.entryId,
      ),
    );
    assert.equal(posted.status, "posted");
    assert.equal(posted.entryId, before.entryId);
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          IntegrationCommands.recordPostingSuccess(
            db.postingJobReader,
            db.postingJobWriter,
            "sale-invoice:inv-post",
            "other-entry",
          ),
        ),
      (error) => error instanceof IntegrationError && error.name === "PostingEntryConflictError",
    );
    const rows = await admin.query(
      `select
         (select count(*)::int from billing.posting_jobs where company_id = 'company-a') as jobs,
         (select count(*)::int from billing.payment_obligations where company_id = 'company-a') as obligations,
         (select count(*)::int from billing.outbox_message
           where company_id = 'company-a' and topic = 'billing.posting-requested') as attempts`,
    );
    assert.deepEqual(rows.rows[0], { jobs: 1, obligations: 1, attempts: 2 });
    const keys = await admin.query(
      `select idempotency_key from billing.outbox_message
        where company_id = 'company-a' and topic = 'billing.posting-requested'
        order by idempotency_key asc`,
    );
    assert.deepEqual(
      keys.rows.map((row) => row.idempotency_key),
      [
        "posting:sale-invoice:inv-post:attempt:1",
        "posting:sale-invoice:inv-post:attempt:2",
      ],
    );
  });
});

test("e2e posting mapping: incomplete mapping fails dispatch without touching the issued invoice", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const invoice = await issuedSaleInvoice(db, a, {
      invoiceId: "inv-nomap",
      saleId: "sale-nomap",
    });
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          IntegrationQueries.getPostingDispatch(
            db.postingJobReader,
            db.accountingMappingReader,
            "sale-invoice:inv-nomap",
          ),
        ),
      (error) =>
        error instanceof IntegrationError && error.name === "AccountingMappingIncompleteError",
    );
    const job = await db.unitOfWork.run(a, () =>
      IntegrationQueries.getPostingJob(db.postingJobReader, "sale-invoice:inv-nomap"),
    );
    assert.equal(job.status, "pending");
    assert.equal(job.attempts, 0);
    const current = await db.unitOfWork.run(a, () =>
      IntegrationQueries.getPostingJob(db.postingJobReader, "sale-invoice:inv-nomap"),
    );
    assert.equal(current.status, "pending");
    const stored = await db.unitOfWork.run(a, () => db.invoiceReader.findById("inv-nomap"));
    assert.equal(stored.status, "issued");
    assert.equal(stored.totals.total.minorUnits, invoice.totals.total.minorUnits);
    const obligations = await db.unitOfWork.run(a, () =>
      ObligationQueries.listByInvoice(db.obligationReader, "inv-nomap"),
    );
    assert.equal(obligations.length, 1);

    await setMapping(db, a);
    const dispatch = await db.unitOfWork.run(a, () =>
      IntegrationQueries.getPostingDispatch(
        db.postingJobReader,
        db.accountingMappingReader,
        "sale-invoice:inv-nomap",
      ),
    );
    assert.equal(dispatch.entryId, "sale-invoice:inv-nomap");
    const counts = await admin.query(
      `select
         (select count(*)::int from billing.posting_jobs where company_id = 'company-a') as jobs,
         (select count(*)::int from billing.outbox_message
           where company_id = 'company-a' and topic = 'billing.posting-requested') as messages`,
    );
    assert.deepEqual(counts.rows[0], { jobs: 1, messages: 1 });
  });
});

test("e2e fiscal worker: timeout stays requesting, query reconciles authorization and rejection is independent", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await setFiscalRequired(db, a, "sale-invoice", true);
    await registerSeries(db, a, {
      id: "series-fiscal",
      documentType: "sale-invoice",
      seriesCode: "F",
      numbering: "internal",
    });
    const waiting = await issuedSaleInvoice(db, a, {
      invoiceId: "inv-wait",
      saleId: "sale-wait",
      seriesId: "series-fiscal",
      issueKey: "issue-wait",
    });
    await issuedSaleInvoice(db, a, {
      invoiceId: "inv-reject",
      saleId: "sale-reject",
      seriesId: "series-fiscal",
      issueKey: "issue-reject",
    });

    const port = createFakeFiscalPort({
      query: [
        { status: "pending" },
        { status: "pending" },
        {
          status: "authorized",
          authorizationCode: "F-AUTH",
          authorizedAt: AUTH_AT,
          evidence: { provider: "fake", receipt: "r-1" },
        },
      ],
      request: [{ status: "pending" }, { status: "pending" }],
    });
    const context = fiscalWorkerContext(db, port.port);
    const first = await db.unitOfWork.run(a, () =>
      FiscalCommands.processFiscalOperation(context, "inv-wait"),
    );
    assert.equal(first.status, "requesting");
    assert.equal(first.attempts, 1);
    const second = await db.unitOfWork.run(a, () =>
      FiscalCommands.processFiscalOperation(context, "inv-wait"),
    );
    assert.equal(second.status, "requesting");
    assert.equal(second.attempts, 2);
    const authorized = await db.unitOfWork.run(a, () =>
      FiscalCommands.processFiscalOperation(context, "inv-wait"),
    );
    assert.equal(authorized.status, "authorized");
    assert.equal(authorized.authorizationCode, "F-AUTH");
    assert.equal(authorized.fiscalNumber, waiting.number);
    assert.equal(port.requestCalls.length, 2);
    assert.equal(port.queryCalls.length, 3);
    assert.ok(port.requestCalls.every((request) => request.operationId === "inv-wait"));
    assert.ok(port.queryCalls.every((operationId) => operationId === "inv-wait"));

    const rejectPort = createFakeFiscalPort({
      query: [{ status: "pending" }],
      request: [
        {
          status: "rejected",
          reason: "invalid recipient",
          code: "E02",
          evidence: { provider: "fake" },
        },
      ],
    });
    const rejected = await db.unitOfWork.run(a, () =>
      FiscalCommands.processFiscalOperation(fiscalWorkerContext(db, rejectPort.port), "inv-reject"),
    );
    assert.equal(rejected.status, "rejected");
    assert.equal(rejected.rejectionCode, "E02");
    assert.equal(rejected.fiscalNumber, null);
    const rejectedInvoice = await db.unitOfWork.run(a, () =>
      db.invoiceReader.findById("inv-reject"),
    );
    assert.equal(rejectedInvoice.status, "issued");
    assert.equal(rejectedInvoice.number, 2);
    const rejectedJob = await db.unitOfWork.run(a, () =>
      IntegrationQueries.getPostingJob(db.postingJobReader, "sale-invoice:inv-reject"),
    );
    assert.equal(rejectedJob.status, "pending");
    assert.equal(rejectedJob.attempts, 0);
    const rejectedObligations = await db.unitOfWork.run(a, () =>
      ObligationQueries.listByInvoice(db.obligationReader, "inv-reject"),
    );
    assert.equal(rejectedObligations.length, 1);
    const rows = await admin.query(
      `select operation_id, status, rejection_code from billing.fiscal_operations
        where company_id = 'company-a' order by operation_id asc`,
    );
    assert.deepEqual(rows.rows, [
      { operation_id: "inv-reject", status: "rejected", rejection_code: "E02" },
      { operation_id: "inv-wait", status: "authorized", rejection_code: null },
    ]);
    assert.equal(
      (
        await db.unitOfWork.run(a, () =>
          FiscalQueries.getFiscalStatus(db.fiscalOperationReader, "inv-reject"),
        )
      ).status,
      "rejected",
    );
  });
});
