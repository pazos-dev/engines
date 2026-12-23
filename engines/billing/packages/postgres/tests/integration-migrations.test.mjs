import test from "node:test";
import assert from "node:assert/strict";

import {
  loadBillingMigrations,
  rollbackLastBillingMigration,
  runBillingMigrations,
} from "../dist/index.js";
import { adminUrl, poolFor } from "./support/database.mjs";

const NEW_TABLES = [
  "accounting_mapping",
  "accounting_mapping_accounts",
  "posting_jobs",
  "posting_job_lines",
];

test("integration migrations: 0010 creates constrained tables, RLS and rolls back", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists billing cascade");
    assert.deepEqual((await runBillingMigrations(admin)).applied, [
      "0001",
      "0002",
      "0003",
      "0004",
      "0005",
      "0006",
      "0007",
      "0008",
      "0009",
      "0010",
      "0011",
      "0012",
    ]);
    const files = loadBillingMigrations();
    assert.equal(files[9].version, "0010");
    assert.equal(files[9].down !== null, true);

    for (const table of NEW_TABLES) {
      const pk = await admin.query(
        `select a.attname from pg_index i
           join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
          where i.indrelid = $1::regclass and i.indisprimary
          order by array_position(i.indkey, a.attnum)`,
        [`billing.${table}`],
      );
      assert.equal(pk.rows[0].attname, "company_id", `${table} PK starts with company_id`);
      const rls = await admin.query(
        `select c.relrowsecurity, c.relforcerowsecurity
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'billing' and c.relname = $1`,
        [table],
      );
      assert.equal(rls.rows[0].relrowsecurity, true, `${table} RLS enabled`);
      assert.equal(rls.rows[0].relforcerowsecurity, true, `${table} RLS forced`);
      const policy = await admin.query(
        `select qual, with_check from pg_policies
          where schemaname = 'billing' and tablename = $1 and policyname = 'tenant_isolation'`,
        [table],
      );
      assert.equal(policy.rows.length, 1);
      assert.match(policy.rows[0].qual, /current_setting/);
      assert.match(policy.rows[0].with_check, /current_setting/);
    }

    const lineFks = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = 'billing.posting_job_lines'::regclass and contype = 'f'`,
    );
    assert.ok(
      lineFks.rows.some((row) =>
        row.definition.includes(
          "FOREIGN KEY (company_id, fact_id) REFERENCES billing.posting_jobs(company_id, fact_id)",
        ),
      ),
    );
    const mappingFks = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = 'billing.accounting_mapping_accounts'::regclass and contype = 'f'`,
    );
    assert.ok(
      mappingFks.rows.some((row) =>
        row.definition.includes(
          "FOREIGN KEY (company_id) REFERENCES billing.accounting_mapping(company_id)",
        ),
      ),
    );
    const jobChecks = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = 'billing.posting_jobs'::regclass and contype = 'c'`,
    );
    assert.ok(jobChecks.rows.some((row) => /document_kind/.test(row.definition)));
    assert.ok(jobChecks.rows.some((row) => /status/.test(row.definition)));
    const lineChecks = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = 'billing.posting_job_lines'::regclass and contype = 'c'`,
    );
    assert.ok(lineChecks.rows.some((row) => /role/.test(row.definition)));
    assert.ok(lineChecks.rows.some((row) => /side/.test(row.definition)));
    assert.ok(lineChecks.rows.some((row) => /amount_minor > 0/.test(row.definition)));
    const triggers = await admin.query(
      `select tgname from pg_trigger
        where tgrelid in ('billing.posting_jobs'::regclass, 'billing.posting_job_lines'::regclass)
          and not tgisinternal`,
    );
    assert.ok(triggers.rows.length >= 2);

    assert.equal(await rollbackLastBillingMigration(admin), "0012");
    assert.equal(await rollbackLastBillingMigration(admin), "0011");
    assert.equal(await rollbackLastBillingMigration(admin), "0010");
    for (const table of NEW_TABLES) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, null, `${table} dropped`);
    }
    assert.deepEqual((await runBillingMigrations(admin)).applied, ["0010", "0011", "0012"]);
    for (const table of NEW_TABLES) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, `billing.${table}`);
    }
  } finally {
    await admin.end();
  }
});

test("integration migrations: 0010 backfills pending jobs from issued invoices and notes", async () => {
  const { withDatabase } = await import("./support/database.mjs");
  const { databaseFor, scope } = await import("./support/configuration.mjs");
  const { issuedSaleInvoice, registerNoteSeries, issueCreditNote, noteInput } =
    await import("./support/notes.mjs");
  const { money } = await import("./support/sales.mjs");

  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const invoice = await issuedSaleInvoice(db, a, { invoiceId: "inv-1", saleId: "sale-1" });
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
    assert.equal(invoice.totals.total.minorUnits, 1089n);
    assert.equal(note.totals.total.minorUnits, 500n);
    const before = await admin.query(
      `select
         (select count(*)::int from billing.posting_jobs) as jobs,
         (select count(*)::int from billing.outbox_message
           where topic = 'billing.posting-requested') as posting_messages,
         (select count(*)::int from billing.outbox_message
           where topic <> 'billing.posting-requested') as other_messages`,
    );
    assert.deepEqual(before.rows[0], { jobs: 2, posting_messages: 2, other_messages: 2 });

    assert.equal(await rollbackLastBillingMigration(admin), "0012");
    assert.equal(await rollbackLastBillingMigration(admin), "0011");
    assert.equal(await rollbackLastBillingMigration(admin), "0010");
    const dropped = await admin.query("select to_regclass('billing.posting_jobs') as name");
    assert.equal(dropped.rows[0].name, null);
    const remaining = await admin.query(
      `select
         (select count(*)::int from billing.invoices where status = 'issued') as invoices,
         (select count(*)::int from billing.notes) as notes,
         (select count(*)::int from billing.outbox_message
           where topic = 'billing.posting-requested') as posting_messages,
         (select count(*)::int from billing.outbox_message
           where topic <> 'billing.posting-requested') as other_messages`,
    );
    assert.deepEqual(remaining.rows[0], {
      invoices: 1,
      notes: 1,
      posting_messages: 0,
      other_messages: 2,
    });

    assert.deepEqual((await runBillingMigrations(admin)).applied, ["0010", "0011", "0012"]);
    assert.ok(
      (
        await admin.query(
          `select count(*)::int as count from pg_constraint
          where conrelid = 'billing.posting_jobs'::regclass and conname = 'posting_jobs_fact_identity_check'`,
        )
      ).rows[0].count === 1,
    );
    const jobs = await admin.query(
      `select fact_id, document_id, document_kind, status, attempts, entry_id,
              accounting_date::text as accounting_date
         from billing.posting_jobs order by fact_id`,
    );
    assert.deepEqual(jobs.rows, [
      {
        fact_id: "sale-credit-note:cn-1",
        document_id: "cn-1",
        document_kind: "sale-credit-note",
        status: "pending",
        attempts: 0,
        entry_id: null,
        accounting_date: "2026-03-15",
      },
      {
        fact_id: "sale-invoice:inv-1",
        document_id: "inv-1",
        document_kind: "sale-invoice",
        status: "pending",
        attempts: 0,
        entry_id: null,
        accounting_date: "2026-03-15",
      },
    ]);
    const lines = await admin.query(
      `select fact_id, position, role, side, amount_minor::text as amount_minor
         from billing.posting_job_lines order by fact_id, position`,
    );
    assert.deepEqual(lines.rows, [
      {
        fact_id: "sale-credit-note:cn-1",
        position: 0,
        role: "sales-revenue",
        side: "debit",
        amount_minor: "413",
      },
      {
        fact_id: "sale-credit-note:cn-1",
        position: 1,
        role: "output-tax",
        side: "debit",
        amount_minor: "87",
      },
      {
        fact_id: "sale-credit-note:cn-1",
        position: 2,
        role: "accounts-receivable",
        side: "credit",
        amount_minor: "500",
      },
      {
        fact_id: "sale-invoice:inv-1",
        position: 0,
        role: "accounts-receivable",
        side: "debit",
        amount_minor: "1089",
      },
      {
        fact_id: "sale-invoice:inv-1",
        position: 1,
        role: "sales-revenue",
        side: "credit",
        amount_minor: "900",
      },
      {
        fact_id: "sale-invoice:inv-1",
        position: 2,
        role: "output-tax",
        side: "credit",
        amount_minor: "189",
      },
    ]);
    const balanced = await admin.query(
      `select fact_id,
              sum(case when side = 'debit' then amount_minor else 0 end)::text as debit,
              sum(case when side = 'credit' then amount_minor else 0 end)::text as credit
         from billing.posting_job_lines group by fact_id order by fact_id`,
    );
    for (const row of balanced.rows) {
      assert.equal(row.debit, row.credit, `${row.fact_id} backfilled job balances`);
    }
    const messages = await admin.query(
      `select aggregate_id, idempotency_key, payload
         from billing.outbox_message
        where topic = 'billing.posting-requested' order by aggregate_id`,
    );
    assert.equal(messages.rows.length, 2);
    assert.equal(messages.rows[0].idempotency_key, "posting:sale-credit-note:cn-1:attempt:1");
    assert.equal(messages.rows[0].payload.payloadVersion, 1);
    assert.equal(messages.rows[0].payload.factId, "sale-credit-note:cn-1");
    assert.equal(messages.rows[1].idempotency_key, "posting:sale-invoice:inv-1:attempt:1");
    assert.equal(messages.rows[1].payload.factId, "sale-invoice:inv-1");
  });
});
