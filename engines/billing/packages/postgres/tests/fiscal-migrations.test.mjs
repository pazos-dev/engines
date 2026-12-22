import test from "node:test";
import assert from "node:assert/strict";

import { rollbackLastBillingMigration, runBillingMigrations } from "../dist/index.js";
import { adminUrl, poolFor } from "./support/database.mjs";

const FISCAL_TABLES = ["fiscal_operations", "fiscal_settings"];

test("fiscal migrations: 0011 creates constrained fiscal tables, RLS and rolls back", async () => {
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
    for (const table of FISCAL_TABLES) {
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
      const pk = await admin.query(
        `select a.attname from pg_index i
           join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
          where i.indrelid = $1::regclass and i.indisprimary
          order by array_position(i.indkey, a.attnum)`,
        [`billing.${table}`],
      );
      assert.equal(pk.rows[0].attname, "company_id", `${table} PK starts with company_id`);
    }
    const checks = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = 'billing.fiscal_operations'::regclass and contype = 'c'`,
    );
    assert.ok(checks.rows.some((row) => /status/.test(row.definition)));
    assert.ok(checks.rows.some((row) => /authorization_code/.test(row.definition)));
    const triggers = await admin.query(
      `select tgname from pg_trigger
        where tgrelid = 'billing.fiscal_operations'::regclass and not tgisinternal`,
    );
    assert.ok(triggers.rows.length >= 1);

    assert.equal(await rollbackLastBillingMigration(admin), "0012");
    assert.equal(await rollbackLastBillingMigration(admin), "0011");
    for (const table of FISCAL_TABLES) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, null, `${table} dropped`);
    }
    assert.deepEqual((await runBillingMigrations(admin)).applied, ["0011", "0012"]);
    for (const table of FISCAL_TABLES) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, `billing.${table}`);
    }
  } finally {
    await admin.end();
  }
});

test("fiscal migrations: 0011 backfills not-required operations for issued invoices and notes", async () => {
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
    assert.equal(invoice.status, "issued");
    assert.equal(note.status, "issued");
    const before = await admin.query(
      `select operation_id, document_kind, status, attempts
         from billing.fiscal_operations order by operation_id`,
    );
    assert.deepEqual(before.rows, [
      {
        operation_id: "cn-1",
        document_kind: "sale-credit-note",
        status: "not-required",
        attempts: 0,
      },
      { operation_id: "inv-1", document_kind: "sale-invoice", status: "not-required", attempts: 0 },
    ]);
    assert.equal(await rollbackLastBillingMigration(admin), "0012");
    assert.equal(await rollbackLastBillingMigration(admin), "0011");
    assert.equal(
      (await admin.query("select count(*)::int as count from billing.invoices")).rows[0].count,
      1,
    );
    assert.deepEqual((await runBillingMigrations(admin)).applied, ["0011", "0012"]);
    const after = await admin.query(
      `select operation_id, document_kind, status, attempts
         from billing.fiscal_operations order by operation_id`,
    );
    assert.deepEqual(after.rows, before.rows);
  });
});
