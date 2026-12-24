import test from "node:test";
import assert from "node:assert/strict";

import {
  loadBillingMigrations,
  rollbackLastBillingMigration,
  runBillingMigrations,
} from "../dist/index.js";
import { adminUrl, poolFor } from "./support/database.mjs";

const NEW_TABLES = [
  "returns",
  "return_lines",
  "sale_line_return_totals",
  "purchase_line_return_totals",
  "notes",
  "note_lines",
  "invoice_line_credit_totals",
];

test("returns and notes migrations: 0009 creates constrained tables, RLS and rolls back", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists billing cascade");
    const applied = await runBillingMigrations(admin);
    assert.deepEqual(applied.applied, [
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
    assert.equal(files[8].version, "0009");
    assert.equal(files[8].down !== null, true);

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
      assert.equal(policy.rows.length, 1, `${table} policy`);
      assert.match(policy.rows[0].qual, /current_setting/);
      assert.match(policy.rows[0].with_check, /current_setting/);
    }

    const seriesCheck = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = 'billing.document_series'::regclass
          and conname = 'document_series_type_check'`,
    );
    assert.match(seriesCheck.rows[0].definition, /purchase-credit-note/);
    assert.match(seriesCheck.rows[0].definition, /purchase-debit-note/);

    const returnLineFks = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint where conrelid = 'billing.return_lines'::regclass and contype = 'f'`,
    );
    assert.ok(
      returnLineFks.rows.some((row) =>
        row.definition.includes(
          "FOREIGN KEY (company_id, sale_id, source_line_id) REFERENCES billing.sale_lines(company_id, sale_id, line_id)",
        ),
      ),
    );
    assert.ok(
      returnLineFks.rows.some((row) =>
        row.definition.includes(
          "FOREIGN KEY (company_id, purchase_id, source_line_id) REFERENCES billing.purchase_lines(company_id, purchase_id, line_id)",
        ),
      ),
    );
    const noteLineFks = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint where conrelid = 'billing.note_lines'::regclass and contype = 'f'`,
    );
    assert.ok(
      noteLineFks.rows.some((row) =>
        row.definition.includes(
          "FOREIGN KEY (company_id, invoice_id, invoice_line_id) REFERENCES billing.invoice_lines(company_id, invoice_id, line_id)",
        ),
      ),
    );
    const obligationChecks = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = 'billing.payment_obligations'::regclass and contype = 'c'`,
    );
    assert.ok(obligationChecks.rows.some((row) => /credit-note/.test(row.definition)));
    assert.ok(obligationChecks.rows.some((row) => /debit-note/.test(row.definition)));
    assert.ok(obligationChecks.rows.some((row) => /note_id/.test(row.definition)));

    assert.equal(await rollbackLastBillingMigration(admin), "0012");
    assert.equal(await rollbackLastBillingMigration(admin), "0011");
    assert.equal(await rollbackLastBillingMigration(admin), "0010");
    assert.equal(await rollbackLastBillingMigration(admin), "0009");
    for (const table of NEW_TABLES) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, null, `${table} dropped`);
    }
    const restoredSeries = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = 'billing.document_series'::regclass
          and conname = 'document_series_type_check'`,
    );
    assert.doesNotMatch(restoredSeries.rows[0].definition, /purchase-credit-note/);
    assert.deepEqual((await runBillingMigrations(admin)).applied, ["0009", "0010", "0011", "0012"]);
    for (const table of NEW_TABLES) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, `billing.${table}`);
    }
  } finally {
    await admin.end();
  }
});
