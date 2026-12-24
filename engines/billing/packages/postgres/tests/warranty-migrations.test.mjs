import test from "node:test";
import assert from "node:assert/strict";

import {
  loadBillingMigrations,
  rollbackLastBillingMigration,
  runBillingMigrations,
} from "../dist/index.js";
import { adminUrl, poolFor } from "./support/database.mjs";

const WARRANTY_TABLES = ["delivery_lines", "goods_receipt_lines", "return_lines"];

async function column(admin, table, name) {
  const { rows } = await admin.query(
    `select data_type, is_nullable, column_default
       from information_schema.columns
      where table_schema = 'billing' and table_name = $1 and column_name = $2`,
    [table, name],
  );
  return rows[0];
}

test("warranty migrations: 0012 adds unit ids and service delivery support with RLS and rolls back", async () => {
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
    assert.equal(files[11].version, "0012");
    assert.equal(files[11].down !== null, true);

    for (const table of WARRANTY_TABLES) {
      const unitIds = await column(admin, table, "unit_ids");
      assert.equal(unitIds?.data_type, "jsonb", `${table}.unit_ids is jsonb`);
      const check = await admin.query(
        `select pg_get_constraintdef(oid) as definition
           from pg_constraint
          where conrelid = $1::regclass and conname = $2`,
        [`billing.${table}`, `${table}_unit_ids_check`],
      );
      assert.equal(check.rows.length, 1, `${table} unit ids check`);
      assert.match(check.rows[0].definition, /unit_ids IS NULL/i);
      assert.match(check.rows[0].definition, /warranty_unit_ids_valid/);
      assert.match(check.rows[0].definition, /quantity/);
      const rls = await admin.query(
        `select c.relrowsecurity, c.relforcerowsecurity
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'billing' and c.relname = $1`,
        [table],
      );
      assert.equal(rls.rows[0].relrowsecurity, true);
      assert.equal(rls.rows[0].relforcerowsecurity, true);
    }

    const kind = await column(admin, "delivery_lines", "line_kind");
    assert.equal(kind?.data_type, "text");
    assert.equal(kind?.is_nullable, "NO");
    const warehouse = await column(admin, "delivery_lines", "warehouse_id");
    assert.equal(warehouse?.is_nullable, "YES");
    for (const name of ["delivery_lines_kind_check", "delivery_lines_kind_warehouse_check"]) {
      const check = await admin.query(
        `select pg_get_constraintdef(oid) as definition
           from pg_constraint
          where conrelid = 'billing.delivery_lines'::regclass and conname = $1`,
        [name],
      );
      assert.equal(check.rows.length, 1, name);
    }
    const fn = await admin.query(
      `select proname from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'billing' and proname = 'warranty_unit_ids_valid'`,
    );
    assert.equal(fn.rows.length, 1);

    assert.equal(await rollbackLastBillingMigration(admin), "0012");
    assert.equal(await column(admin, "delivery_lines", "unit_ids"), undefined);
    assert.equal(await column(admin, "goods_receipt_lines", "unit_ids"), undefined);
    assert.equal(await column(admin, "return_lines", "unit_ids"), undefined);
    assert.equal(await column(admin, "delivery_lines", "line_kind"), undefined);
    const restoredWarehouse = await column(admin, "delivery_lines", "warehouse_id");
    assert.equal(restoredWarehouse?.is_nullable, "NO");
    const droppedFn = await admin.query(
      `select proname from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'billing' and proname = 'warranty_unit_ids_valid'`,
    );
    assert.equal(droppedFn.rows.length, 0);

    assert.deepEqual((await runBillingMigrations(admin)).applied, ["0012"]);
    const reKind = await column(admin, "delivery_lines", "line_kind");
    assert.equal(reKind?.is_nullable, "NO");
    const reUnitIds = await column(admin, "return_lines", "unit_ids");
    assert.equal(reUnitIds?.data_type, "jsonb");
  } finally {
    await admin.end();
  }
});
