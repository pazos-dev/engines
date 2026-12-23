import test from "node:test";
import assert from "node:assert/strict";

import { IntegrationQueries } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { FULL_ACCOUNTS, setMapping } from "./support/integration.mjs";
import { issuedSaleInvoice } from "./support/notes.mjs";

const NEW_TABLES = [
  "posting_jobs",
  "posting_job_lines",
  "accounting_mapping",
  "accounting_mapping_accounts",
];

test("integration RLS: isolates tenants, denies empty scope, rejects cross-tenant writes and FKs", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const b = scope("company-b");

    await setMapping(db, a, { ledgerId: "ledger-a", journalId: "journal-a" });
    await setMapping(db, b, {
      ledgerId: "ledger-b",
      journalId: "journal-b",
      accounts: {
        ...FULL_ACCOUNTS,
        "accounts-receivable": "acc-b-ar",
      },
    });
    await issuedSaleInvoice(db, a, { invoiceId: "inv-shared", saleId: "sale-shared" });
    await issuedSaleInvoice(db, b, { invoiceId: "inv-shared", saleId: "sale-shared" });
    await issuedSaleInvoice(db, b, {
      invoiceId: "b-only-job",
      saleId: "sale-b-only",
      issueKey: "issue-b-only",
    });

    const jobA = await db.unitOfWork.run(a, () =>
      IntegrationQueries.getPostingJob(db.postingJobReader, "sale-invoice:inv-shared"),
    );
    const jobB = await db.unitOfWork.run(b, () =>
      IntegrationQueries.getPostingJob(db.postingJobReader, "sale-invoice:inv-shared"),
    );
    assert.equal(jobA.factId, "sale-invoice:inv-shared");
    assert.equal(jobB.factId, "sale-invoice:inv-shared");
    const dispatchA = await db.unitOfWork.run(a, () =>
      IntegrationQueries.getPostingDispatch(
        db.postingJobReader,
        db.accountingMappingReader,
        "sale-invoice:inv-shared",
      ),
    );
    const dispatchB = await db.unitOfWork.run(b, () =>
      IntegrationQueries.getPostingDispatch(
        db.postingJobReader,
        db.accountingMappingReader,
        "sale-invoice:inv-shared",
      ),
    );
    assert.equal(dispatchA.ledgerId, "ledger-a");
    assert.equal(dispatchA.journalId, "journal-a");
    assert.equal(dispatchA.lines[0].accountId, "acc-ar");
    assert.equal(dispatchB.ledgerId, "ledger-b");
    assert.equal(dispatchB.lines[0].accountId, "acc-b-ar");
    assert.equal(
      await db.unitOfWork.run(a, () =>
        IntegrationQueries.getPostingJob(db.postingJobReader, "sale-invoice:b-only-job"),
      ),
      null,
    );
    const listA = await db.unitOfWork.run(a, () =>
      IntegrationQueries.listPostingJobs(db.postingJobReader, { limit: 10 }),
    );
    assert.deepEqual(
      listA.items.map((job) => job.factId),
      ["sale-invoice:inv-shared"],
    );

    const probe = await app.connect();
    try {
      for (const table of NEW_TABLES) {
        const counted = await probe.query(`select count(*)::int as count from billing.${table}`);
        assert.equal(counted.rows[0].count, 0, `${table} without context`);
      }
      await assert.rejects(
        probe.query(
          `insert into billing.accounting_mapping (company_id, ledger_id, journal_id)
           values ('company-a', 'ledger-x', 'journal-x')`,
        ),
        (error) => error.code === "42501",
      );
      await probe.query("begin");
      await probe.query("select set_config('app.company_id', 'company-a', true)");
      // Fila de A apuntando a un job que solo existe en B: la FK compuesta la rechaza.
      await assert.rejects(
        probe.query(
          `insert into billing.posting_job_lines
             (company_id, fact_id, position, role, side, amount_minor)
           values ('company-a', 'sale-invoice:b-only-job', 0, 'accounts-receivable', 'debit', 100)`,
        ),
        (error) => error.code === "23503",
      );
      await probe.query("rollback");
      await probe.query("begin");
      await probe.query("select set_config('app.company_id', 'company-a', true)");
      // Fila con company_id ajeno rechazada por WITH CHECK aunque el ambito sea A.
      await assert.rejects(
        probe.query(
          `insert into billing.accounting_mapping (company_id, ledger_id, journal_id)
           values ('company-b', 'ledger-x', 'journal-x')`,
        ),
        (error) => error.code === "42501",
      );
      await probe.query("rollback");
    } finally {
      probe.release();
    }

    const counts = await admin.query(
      `select
         (select count(*)::int from billing.posting_jobs where company_id = 'company-a') as jobs_a,
         (select count(*)::int from billing.posting_jobs where company_id = 'company-b') as jobs_b,
         (select count(*)::int from billing.posting_job_lines where company_id = 'company-a') as lines_a,
         (select count(*)::int from billing.accounting_mapping where company_id = 'company-a') as map_a,
         (select count(*)::int from billing.accounting_mapping_accounts where company_id = 'company-b') as accounts_b`,
    );
    assert.deepEqual(counts.rows[0], {
      jobs_a: 1,
      jobs_b: 2,
      lines_a: 3,
      map_a: 1,
      accounts_b: 6,
    });
  });
});
