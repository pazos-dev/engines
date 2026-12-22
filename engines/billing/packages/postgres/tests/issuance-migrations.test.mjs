import test from "node:test";
import assert from "node:assert/strict";

import { rollbackLastBillingMigration, runBillingMigrations } from "../dist/index.js";
import { adminUrl, poolFor } from "./support/database.mjs";

const ISSUANCE_TABLES = ["invoices", "payment_obligations"];

test("issuance migrations: 0006 alters invoices and creates constrained obligations with RLS", async () => {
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

    const columns = await admin.query(
      `select column_name from information_schema.columns
        where table_schema = 'billing' and table_name = 'invoices'
          and column_name in ('number', 'issued_at', 'accounting_date')
        order by column_name`,
    );
    assert.deepEqual(
      columns.rows.map((row) => row.column_name),
      ["accounting_date", "issued_at", "number"],
    );
    const statusCheck = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = 'billing.invoices'::regclass and conname = 'invoices_status_check'`,
    );
    assert.match(statusCheck.rows[0].definition, /issued/);
    const issueState = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = 'billing.invoices'::regclass and conname = 'invoices_issue_state_check'`,
    );
    assert.match(issueState.rows[0].definition, /issued_at/);
    assert.match(issueState.rows[0].definition, /accounting_date/);
    const numberUnique = await admin.query(
      `select indexdef from pg_indexes
        where schemaname = 'billing' and indexname = 'invoices_series_number_unique'`,
    );
    assert.equal(numberUnique.rows.length, 1);
    assert.match(numberUnique.rows[0].indexdef, /UNIQUE INDEX/);
    assert.match(numberUnique.rows[0].indexdef, /company_id, series_id, number/);
    assert.match(numberUnique.rows[0].indexdef, /WHERE \(number IS NOT NULL\)/);

    for (const table of ISSUANCE_TABLES) {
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

    const pk = await admin.query(
      `select a.attname from pg_index i
         join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
        where i.indrelid = 'billing.payment_obligations'::regclass and i.indisprimary
        order by array_position(i.indkey, a.attnum)`,
    );
    assert.deepEqual(
      pk.rows.map((row) => row.attname),
      ["company_id", "id"],
    );
    const fks = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = 'billing.payment_obligations'::regclass and contype = 'f'`,
    );
    assert.ok(
      fks.rows.some((row) =>
        row.definition.includes(
          "FOREIGN KEY (company_id, invoice_id) REFERENCES billing.invoices(company_id, id)",
        ),
      ),
    );
    const checks = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = 'billing.payment_obligations'::regclass and contype = 'c'`,
    );
    assert.ok(checks.rows.some((row) => /amount_minor > 0/.test(row.definition)));
    assert.ok(
      checks.rows.some(
        (row) => /direction/.test(row.definition) && /receivable/.test(row.definition),
      ),
    );
    assert.ok(checks.rows.some((row) => /sequence/.test(row.definition)));
    const triggers = await admin.query(
      `select tgname from pg_trigger
        where tgrelid in ('billing.invoices'::regclass, 'billing.payment_obligations'::regclass,
                          'billing.invoice_lines'::regclass, 'billing.invoice_line_sources'::regclass)
          and not tgisinternal
        order by tgname`,
    );
    assert.ok(triggers.rows.length >= 2);

    assert.equal(await rollbackLastBillingMigration(admin), "0012");
    assert.equal(await rollbackLastBillingMigration(admin), "0011");
    assert.equal(await rollbackLastBillingMigration(admin), "0010");
    assert.equal(await rollbackLastBillingMigration(admin), "0009");
    assert.equal(await rollbackLastBillingMigration(admin), "0008");
    assert.equal(await rollbackLastBillingMigration(admin), "0007");
    assert.equal(await rollbackLastBillingMigration(admin), "0006");
    const dropped = await admin.query("select to_regclass('billing.payment_obligations') as name");
    assert.equal(dropped.rows[0].name, null);
    const remainingColumns = await admin.query(
      `select count(*)::int as count from information_schema.columns
        where table_schema = 'billing' and table_name = 'invoices'
          and column_name in ('number', 'issued_at', 'accounting_date')`,
    );
    assert.equal(remainingColumns.rows[0].count, 0);

    await admin.query(
      `insert into billing.invoices
         (company_id, id, direction, status, revision, party_id, counterparty, currency_code,
          currency_scale, prices_include_taxes, issuer_snapshot)
       values ('company-a', 'draft-kept', 'sale', 'draft', 1, 'party-1', '{}'::jsonb, 'UYU',
               2, false, '{}'::jsonb)`,
    );
    assert.deepEqual((await runBillingMigrations(admin)).applied, [
      "0006",
      "0007",
      "0008",
      "0009",
      "0010",
      "0011",
      "0012",
    ]);
    const kept = await admin.query(
      `select status, number, issued_at, accounting_date from billing.invoices
        where id = 'draft-kept'`,
    );
    assert.deepEqual(kept.rows[0], {
      status: "draft",
      number: null,
      issued_at: null,
      accounting_date: null,
    });
  } finally {
    await admin.end();
  }
});
