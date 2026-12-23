import assert from "node:assert/strict";
import test from "node:test";

import {
  IntegrationCommands,
  IntegrationError,
  IntegrationQueries,
  PostingJob,
  PostingJobLine,
} from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { setMapping } from "./support/integration.mjs";
import { issueInvoice } from "./support/invoicing.mjs";
import { CLOCK, issuedSaleInvoice } from "./support/notes.mjs";
import { UYU, dec, money } from "./support/sales.mjs";

test("posting postgres: issuance rolls back invoice, obligations, outbox and key when posting insert fails", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const { confirmedSale, createDraft, invoiceDraft } = await import("./support/invoicing.mjs");
    await confirmedSale(db, a, "sale-1", { quantity: dec("1") });
    await createDraft(db, a, invoiceDraft({ id: "inv-rb", quantity: dec("1") }));
    const existing = new PostingJob({
      factId: "sale-invoice:inv-rb",
      documentId: "inv-rb",
      documentKind: "sale-invoice",
      accountingDate: "2026-03-15",
      currency: UYU,
      rates: [],
      description: "Existing job",
      lines: [
        new PostingJobLine({
          role: "accounts-receivable",
          side: "debit",
          amount: money("1.00"),
        }),
        new PostingJobLine({
          role: "sales-revenue",
          side: "credit",
          amount: money("1.00"),
        }),
      ],
    });
    await db.unitOfWork.run(a, () => db.postingJobWriter.insert(existing));
    await assert.rejects(
      () =>
        issueInvoice(db, a, "inv-rb", {
          idempotencyKey: "issue-rb",
          clock: CLOCK,
          paymentPlan: { dueDate: "2026-04-01" },
        }),
      (error) => error instanceof IntegrationError && error.name === "PostingJobAlreadyExistsError",
    );
    const invoice = await admin.query(
      `select status, number, issued_at from billing.invoices where id = 'inv-rb'`,
    );
    assert.deepEqual(invoice.rows[0], { status: "draft", number: null, issued_at: null });
    const counts = await admin.query(
      `select
         (select count(*)::int from billing.payment_obligations where invoice_id = 'inv-rb') as obligations,
         (select count(*)::int from billing.outbox_message where aggregate_id = 'inv-rb') as outbox,
         (select count(*)::int from billing.idempotency_keys where operation = 'issue-invoice') as keys,
         (select count(*)::int from billing.posting_jobs where fact_id = 'sale-invoice:inv-rb') as jobs`,
    );
    assert.deepEqual(counts.rows[0], { obligations: 0, outbox: 0, keys: 0, jobs: 1 });
    const usage = await admin.query(
      `select count(*)::int as count from billing.source_line_usage where source_id = 'sale-1'`,
    );
    assert.equal(usage.rows[0].count, 0);
  });
});

test("posting postgres: concurrent recordSuccess and retry are idempotent", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const db = databaseFor(app);
      const a = scope("company-a");
      await setMapping(db, a);
      await issuedSaleInvoice(db, a, {
        invoiceId: "inv-race",
        saleId: "sale-race",
        issueKey: "issue-race",
      });
      const results = await Promise.allSettled([
        db.unitOfWork.run(a, () =>
          IntegrationCommands.recordPostingSuccess(
            db.postingJobReader,
            db.postingJobWriter,
            "sale-invoice:inv-race",
            "inv-race",
          ),
        ),
        db.unitOfWork.run(a, () =>
          IntegrationCommands.recordPostingSuccess(
            db.postingJobReader,
            db.postingJobWriter,
            "sale-invoice:inv-race",
            "inv-race",
          ),
        ),
      ]);
      assert.ok(results.every((result) => result.status === "fulfilled"));
      const raced = await db.unitOfWork.run(a, () =>
        IntegrationQueries.getPostingJob(db.postingJobReader, "sale-invoice:inv-race"),
      );
      assert.equal(raced.status, "posted");
      assert.equal(raced.entryId, "inv-race");

      await issuedSaleInvoice(db, a, {
        invoiceId: "inv-retry",
        saleId: "sale-retry",
        issueKey: "issue-retry",
      });
      await db.unitOfWork.run(a, () =>
        IntegrationCommands.recordPostingFailure(
          db.postingJobReader,
          db.postingJobWriter,
          "sale-invoice:inv-retry",
          "timeout",
        ),
      );
      const retried = await Promise.allSettled([
        db.unitOfWork.run(a, () =>
          IntegrationCommands.retryPosting(
            db.postingJobReader,
            db.postingJobWriter,
            db.outbox,
            "sale-invoice:inv-retry",
          ),
        ),
        db.unitOfWork.run(a, () =>
          IntegrationCommands.retryPosting(
            db.postingJobReader,
            db.postingJobWriter,
            db.outbox,
            "sale-invoice:inv-retry",
          ),
        ),
      ]);
      assert.ok(retried.every((result) => result.status === "fulfilled"));
      const retryJob = await db.unitOfWork.run(a, () =>
        IntegrationQueries.getPostingJob(db.postingJobReader, "sale-invoice:inv-retry"),
      );
      assert.equal(retryJob.status, "pending");
      assert.equal(retryJob.attempts, 1);
      const messages = await admin.query(
        `select idempotency_key from billing.outbox_message
          where company_id = 'company-a' and topic = 'billing.posting-requested'
            and aggregate_id = 'sale-invoice:inv-retry' order by idempotency_key`,
      );
      assert.deepEqual(
        messages.rows.map((row) => row.idempotency_key),
        [
          "posting:sale-invoice:inv-retry:attempt:1",
          "posting:sale-invoice:inv-retry:attempt:2",
        ],
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            IntegrationCommands.retryPosting(
              db.postingJobReader,
              db.postingJobWriter,
              db.outbox,
              "sale-invoice:inv-retry",
            ),
          ),
        (error) =>
          error instanceof IntegrationError && error.name === "InvalidPostingTransitionError",
      );
    },
    { appOptions: { max: 8 } },
  );
});
