import assert from "node:assert/strict";
import test from "node:test";

import { IntegrationCommands, IntegrationError, IntegrationQueries } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { FULL_ACCOUNTS, postingOutbox, setMapping } from "./support/integration.mjs";
import { issueInvoice } from "./support/invoicing.mjs";
import {
  CLOCK,
  issueCreditNote,
  issuedSaleInvoice,
  noteInput,
  registerNoteSeries,
} from "./support/notes.mjs";
import { money } from "./support/sales.mjs";

test("posting postgres: issue, dispatch, failure, retry, success, replay and terminal immutability", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await setMapping(db, a);
    const invoice = await issuedSaleInvoice(db, a, { invoiceId: "inv-1", saleId: "sale-1" });
    assert.equal(invoice.totals.total.minorUnits, 1089n);

    const job = await db.unitOfWork.run(a, () =>
      IntegrationQueries.getPostingJob(db.postingJobReader, "sale-invoice:inv-1"),
    );
    assert.equal(job.status, "pending");
    assert.equal(job.documentKind, "sale-invoice");
    assert.equal(job.documentId, "inv-1");
    assert.equal(job.attempts, 0);
    assert.deepEqual(
      job.lines.map((line) => [line.role, line.side, line.amount.minorUnits]),
      [
        ["accounts-receivable", "debit", 1089n],
        ["sales-revenue", "credit", 900n],
        ["output-tax", "credit", 189n],
      ],
    );
    const outbox = await postingOutbox(admin, "company-a");
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0].aggregate_id, "sale-invoice:inv-1");
    assert.equal(outbox[0].idempotency_key, "posting:sale-invoice:inv-1:attempt:1");
    assert.equal(outbox[0].payload.payloadVersion, 1);
    assert.equal(outbox[0].payload.factId, "sale-invoice:inv-1");

    const replayed = await issueInvoice(db, a, "inv-1", {
      idempotencyKey: "issue-key-1",
      clock: CLOCK,
      paymentPlan: { dueDate: "2026-04-01" },
    });
    assert.equal(replayed.id, "inv-1");
    assert.equal((await postingOutbox(admin, "company-a")).length, 1);
    assert.equal(
      (await admin.query("select count(*)::int as count from billing.posting_jobs")).rows[0].count,
      1,
    );

    const dispatch = await db.unitOfWork.run(a, () =>
      IntegrationQueries.getPostingDispatch(
        db.postingJobReader,
        db.accountingMappingReader,
        "sale-invoice:inv-1",
      ),
    );
    assert.equal(dispatch.entryId, "sale-invoice:inv-1");
    assert.equal(dispatch.idempotencyKey, "posting:sale-invoice:inv-1");
    assert.equal(dispatch.ledgerId, "ledger-1");
    assert.equal(dispatch.journalId, "journal-1");
    assert.equal(dispatch.accountingDate, "2026-03-15");
    assert.equal(dispatch.lines.length, 3);
    assert.deepEqual(
      dispatch.lines.map((line) => [line.accountId, line.side, line.amount.minorUnits]),
      [
        ["acc-ar", "debit", 1089n],
        ["acc-sales", "credit", 900n],
        ["acc-output-tax", "credit", 189n],
      ],
    );
    assert.equal(dispatch.rates, undefined);

    const failed = await db.unitOfWork.run(a, () =>
      IntegrationCommands.recordPostingFailure(
        db.postingJobReader,
        db.postingJobWriter,
        "sale-invoice:inv-1",
        "accounting timeout",
      ),
    );
    assert.equal(failed.status, "failed");
    assert.equal(failed.attempts, 1);
    assert.equal(failed.lastError, "accounting timeout");
    const retried = await db.unitOfWork.run(a, () =>
      IntegrationCommands.retryPosting(
        db.postingJobReader,
        db.postingJobWriter,
        db.outbox,
        "sale-invoice:inv-1",
      ),
    );
    assert.equal(retried.status, "pending");
    assert.equal(retried.attempts, 1);
    assert.equal(retried.lastError, "accounting timeout");
    const afterRetry = await postingOutbox(admin, "company-a");
    assert.deepEqual(
      afterRetry.map((message) => message.idempotency_key),
      [
        "posting:sale-invoice:inv-1:attempt:1",
        "posting:sale-invoice:inv-1:attempt:2",
      ],
    );
    const dispatchAfterRetry = await db.unitOfWork.run(a, () =>
      IntegrationQueries.getPostingDispatch(
        db.postingJobReader,
        db.accountingMappingReader,
        "sale-invoice:inv-1",
      ),
    );
    assert.equal(dispatchAfterRetry.entryId, dispatch.entryId);
    assert.equal(dispatchAfterRetry.idempotencyKey, dispatch.idempotencyKey);

    const posted = await db.unitOfWork.run(a, () =>
      IntegrationCommands.recordPostingSuccess(
        db.postingJobReader,
        db.postingJobWriter,
        "sale-invoice:inv-1",
        "sale-invoice:inv-1",
      ),
    );
    assert.equal(posted.status, "posted");
    assert.equal(posted.entryId, "sale-invoice:inv-1");
    assert.equal(posted.attempts, 1);
    const replay = await db.unitOfWork.run(a, () =>
      IntegrationCommands.recordPostingSuccess(
        db.postingJobReader,
        db.postingJobWriter,
        "sale-invoice:inv-1",
        "sale-invoice:inv-1",
      ),
    );
    assert.equal(replay.status, "posted");
    assert.equal(replay.entryId, "sale-invoice:inv-1");
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          IntegrationCommands.recordPostingSuccess(
            db.postingJobReader,
            db.postingJobWriter,
            "sale-invoice:inv-1",
            "other-entry",
          ),
        ),
      (error) => error instanceof IntegrationError && error.name === "PostingEntryConflictError",
    );
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          IntegrationCommands.recordPostingFailure(
            db.postingJobReader,
            db.postingJobWriter,
            "sale-invoice:inv-1",
            "late failure",
          ),
        ),
      (error) =>
        error instanceof IntegrationError && error.name === "InvalidPostingTransitionError",
    );
    await assert.rejects(
      () =>
        admin.query(
          "update billing.posting_jobs set status = 'failed' where company_id = 'company-a' and fact_id = 'sale-invoice:inv-1'",
        ),
      (error) => error.code === "23514",
    );
  });
});

test("posting postgres: incomplete mapping leaves the job untouched and note issuance creates a job", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await issuedSaleInvoice(db, a, { invoiceId: "inv-1", saleId: "sale-1" });
    await setMapping(db, a, {
      accounts: {
        "accounts-receivable": "acc-ar",
        "sales-revenue": "acc-sales",
      },
    });
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          IntegrationQueries.getPostingDispatch(
            db.postingJobReader,
            db.accountingMappingReader,
            "sale-invoice:inv-1",
          ),
        ),
      (error) =>
        error instanceof IntegrationError && error.name === "AccountingMappingIncompleteError",
    );
    const unchanged = await db.unitOfWork.run(a, () =>
      IntegrationQueries.getPostingJob(db.postingJobReader, "sale-invoice:inv-1"),
    );
    assert.equal(unchanged.status, "pending");
    assert.equal(unchanged.attempts, 0);

    await setMapping(db, a, {
      ledgerId: "ledger-2",
      journalId: "journal-2",
      accounts: { ...FULL_ACCOUNTS, "accounts-receivable": "acc-ar-2" },
    });
    const accounts = await admin.query(
      `select role, account_id from billing.accounting_mapping_accounts
        where company_id = 'company-a' order by role`,
    );
    assert.equal(accounts.rows.length, 6);
    assert.deepEqual(
      accounts.rows.find((row) => row.role === "accounts-receivable"),
      { role: "accounts-receivable", account_id: "acc-ar-2" },
    );
    const dispatch = await db.unitOfWork.run(a, () =>
      IntegrationQueries.getPostingDispatch(
        db.postingJobReader,
        db.accountingMappingReader,
        "sale-invoice:inv-1",
      ),
    );
    assert.equal(dispatch.ledgerId, "ledger-2");
    assert.equal(dispatch.lines[0].accountId, "acc-ar-2");

    await registerNoteSeries(db, a, { id: "credit-series", documentType: "sale-credit-note" });
    const note = await issueCreditNote(
      db,
      a,
      noteInput({
        id: "cn-1",
        invoiceId: "inv-1",
        seriesId: "credit-series",
        amount: money("5.00"),
        idempotencyKey: "cn-key-1",
      }),
    );
    assert.equal(note.totals.total.minorUnits, 500n);
    const noteJob = await db.unitOfWork.run(a, () =>
      IntegrationQueries.getPostingJob(db.postingJobReader, "sale-credit-note:cn-1"),
    );
    assert.equal(noteJob.documentKind, "sale-credit-note");
    assert.equal(noteJob.status, "pending");
    assert.deepEqual(
      noteJob.lines.map((line) => [line.role, line.side, line.amount.minorUnits]),
      [
        ["sales-revenue", "debit", 413n],
        ["output-tax", "debit", 87n],
        ["accounts-receivable", "credit", 500n],
      ],
    );
    const messages = await postingOutbox(admin, "company-a");
    assert.deepEqual(
      messages.map((message) => message.aggregate_id),
      ["sale-credit-note:cn-1", "sale-invoice:inv-1"],
    );
  });
});
