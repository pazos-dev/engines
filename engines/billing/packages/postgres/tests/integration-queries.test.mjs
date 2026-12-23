import assert from "node:assert/strict";
import test from "node:test";

import { IntegrationQueries, PostingJob, PostingJobLine } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { UYU, money } from "./support/sales.mjs";

test("posting postgres: keyset filters, balance trigger and mapping replacement", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const makeJob = (documentId, overrides = {}) => {
      const actualDocumentId = overrides.documentId ?? documentId;
      const documentKind = overrides.documentKind ?? "sale-invoice";
      const factId = overrides.factId ?? `${documentKind}:${actualDocumentId}`;
      return new PostingJob({
        factId,
        documentId: actualDocumentId,
        documentKind,
        status: overrides.status ?? "pending",
        attempts: overrides.attempts ?? 0,
        lastError: overrides.lastError ?? null,
        entryId: overrides.entryId ?? null,
        accountingDate: "2026-03-15",
        currency: UYU,
        rates: [],
        description: `Fact ${factId}`,
        lines: [
          new PostingJobLine({
            role: "accounts-receivable",
            side: "debit",
            amount: money("10.00"),
          }),
          new PostingJobLine({
            role: "sales-revenue",
            side: "credit",
            amount: money("10.00"),
          }),
        ],
      });
    };
    await db.unitOfWork.run(a, async () => {
      await db.postingJobWriter.insert(makeJob("job-a", { status: "posted", entryId: "job-a" }));
      await db.postingJobWriter.insert(
        makeJob("doc-2", { documentKind: "purchase-invoice" }),
      );
      await db.postingJobWriter.insert(makeJob("job-c"));
      await db.postingJobWriter.insert(makeJob("job-d"));
    });
    const first = await db.unitOfWork.run(a, () =>
      IntegrationQueries.listPostingJobs(db.postingJobReader, { limit: 2 }),
    );
    assert.deepEqual(
      first.items.map((job) => job.factId),
      ["purchase-invoice:doc-2", "sale-invoice:job-a"],
    );
    assert.equal(first.nextCursor, "sale-invoice:job-a");
    const second = await db.unitOfWork.run(a, () =>
      IntegrationQueries.listPostingJobs(db.postingJobReader, {
        limit: 2,
        after: first.nextCursor,
      }),
    );
    assert.deepEqual(
      second.items.map((job) => job.factId),
      ["sale-invoice:job-c", "sale-invoice:job-d"],
    );
    assert.equal(second.nextCursor, null);
    const byKind = await db.unitOfWork.run(a, () =>
      IntegrationQueries.listPostingJobs(db.postingJobReader, {
        limit: 10,
        documentKind: "purchase-invoice",
      }),
    );
    assert.deepEqual(
      byKind.items.map((job) => job.factId),
      ["purchase-invoice:doc-2"],
    );
    const byDocument = await db.unitOfWork.run(a, () =>
      IntegrationQueries.listPostingJobs(db.postingJobReader, { limit: 10, documentId: "doc-2" }),
    );
    assert.deepEqual(
      byDocument.items.map((job) => job.factId),
      ["purchase-invoice:doc-2"],
    );
    const byStatus = await db.unitOfWork.run(a, () =>
      IntegrationQueries.listPostingJobs(db.postingJobReader, { limit: 10, status: "posted" }),
    );
    assert.deepEqual(
      byStatus.items.map((job) => job.factId),
      ["sale-invoice:job-a"],
    );

    const client = await app.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('app.company_id', 'company-a', true)");
      await client.query(
        `insert into billing.posting_jobs
           (company_id, fact_id, document_id, document_kind, status, attempts,
            accounting_date, currency_code, currency_scale, description)
         values ('company-a', 'sale-invoice:unbalanced', 'unbalanced', 'sale-invoice', 'pending', 0,
                 '2026-03-15', 'UYU', 2, 'Unbalanced')`,
      );
      await client.query(
        `insert into billing.posting_job_lines
           (company_id, fact_id, position, role, side, amount_minor)
         values ('company-a', 'sale-invoice:unbalanced', 0, 'accounts-receivable', 'debit', 100)`,
      );
      await assert.rejects(
        () => client.query("commit"),
        (error) => error.code === "23514",
      );
      await client.query("rollback");
    } finally {
      client.release();
    }
    const unbalanced = await admin.query(
      "select count(*)::int as count from billing.posting_jobs where fact_id = 'sale-invoice:unbalanced'",
    );
    assert.equal(unbalanced.rows[0].count, 0);
  });
});
