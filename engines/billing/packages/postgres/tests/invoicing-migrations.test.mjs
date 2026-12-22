import test from "node:test";
import assert from "node:assert/strict";

import { rollbackLastBillingMigration, runBillingMigrations } from "../dist/index.js";
import { adminUrl, poolFor } from "./support/database.mjs";

const INVOICING_TABLES = [
  "document_series",
  "invoices",
  "invoice_lines",
  "invoice_line_sources",
  "source_line_usage",
];

test("invoicing migrations: 0005 creates series, invoices, sources, usage and RLS", async () => {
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

    const tables = await admin.query(
      `select table_name from information_schema.tables
        where table_schema = 'billing' and table_name = any($1::text[])
        order by table_name`,
      [INVOICING_TABLES],
    );
    assert.deepEqual(
      tables.rows.map((row) => row.table_name),
      [...INVOICING_TABLES].toSorted(),
    );

    for (const table of INVOICING_TABLES) {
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

    const seriesUnique = await admin.query(
      `select indexdef from pg_indexes
        where schemaname = 'billing' and tablename = 'document_series'
          and indexdef ilike '%unique%' and indexdef ilike '%series_code%'`,
    );
    assert.equal(seriesUnique.rows.length, 1);
    assert.match(seriesUnique.rows[0].indexdef, /company_id/);
    assert.match(seriesUnique.rows[0].indexdef, /document_type/);

    const invoiceUnique = await admin.query(
      `select indexdef from pg_indexes
        where schemaname = 'billing' and tablename = 'invoices'
          and indexdef ilike '%supplier_voucher%'`,
    );
    assert.ok(invoiceUnique.rows.some((row) => /UNIQUE INDEX/i.test(row.indexdef)));
    assert.ok(invoiceUnique.rows.some((row) => /WHERE/i.test(row.indexdef)));

    const invoiceFks = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint where conrelid = 'billing.invoices'::regclass and contype = 'f'`,
    );
    assert.ok(
      invoiceFks.rows.some((row) =>
        row.definition.includes(
          "FOREIGN KEY (company_id, series_id) REFERENCES billing.document_series(company_id, id)",
        ),
      ),
    );
    const sourceFks = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = 'billing.invoice_line_sources'::regclass and contype = 'f'`,
    );
    assert.ok(
      sourceFks.rows.some((row) =>
        row.definition.includes(
          "FOREIGN KEY (company_id, invoice_id, invoice_line_id) REFERENCES billing.invoice_lines(company_id, invoice_id, line_id)",
        ),
      ),
    );
    const checks = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = 'billing.invoices'::regclass and contype = 'c'`,
    );
    assert.ok(checks.rows.some((row) => /supplier_voucher/.test(row.definition)));

    assert.equal(await rollbackLastBillingMigration(admin), "0012");
    assert.equal(await rollbackLastBillingMigration(admin), "0011");
    assert.equal(await rollbackLastBillingMigration(admin), "0010");
    assert.equal(await rollbackLastBillingMigration(admin), "0009");
    assert.equal(await rollbackLastBillingMigration(admin), "0008");
    assert.equal(await rollbackLastBillingMigration(admin), "0007");
    assert.equal(await rollbackLastBillingMigration(admin), "0006");
    assert.equal(await rollbackLastBillingMigration(admin), "0005");
    for (const table of INVOICING_TABLES) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, null, `${table} was dropped`);
    }
    assert.deepEqual((await runBillingMigrations(admin)).applied, [
      "0005",
      "0006",
      "0007",
      "0008",
      "0009",
      "0010",
      "0011",
      "0012",
    ]);
    for (const table of INVOICING_TABLES) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, `billing.${table}`);
    }
  } finally {
    await admin.end();
  }
});
