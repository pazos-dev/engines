import test from "node:test";
import assert from "node:assert/strict";

import {
  loadBillingMigrations,
  rollbackLastBillingMigration,
  runBillingMigrations,
} from "../dist/index.js";
import { adminUrl, poolFor } from "./support/database.mjs";

const CONFIG_TABLES = ["tax_definitions", "rounding_policies"];

test("configuration migrations: 0002 adds constrained RLS tables and rolls back cleanly", async () => {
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

    for (const table of CONFIG_TABLES) {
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
      assert.match(policy.rows[0].qual, /app\.company_id/);
      assert.match(policy.rows[0].with_check, /current_setting/);
      assert.match(policy.rows[0].with_check, /app\.company_id/);
    }

    const taxPk = await admin.query(
      `select a.attname from pg_index i
         join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
        where i.indrelid = 'billing.tax_definitions'::regclass and i.indisprimary
        order by array_position(i.indkey, a.attnum)`,
    );
    assert.deepEqual(
      taxPk.rows.map((row) => row.attname),
      ["company_id", "id"],
    );
    const taxConstraints = await admin.query(
      "select contype, pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = 'billing.tax_definitions'::regclass",
    );
    assert.ok(
      taxConstraints.rows.some(
        (row) => row.contype === "u" && row.definition.includes("(company_id, code, version)"),
      ),
    );
    assert.ok(
      taxConstraints.rows.some(
        (row) =>
          row.contype === "c" &&
          row.definition.includes("purchase_treatment") &&
          row.definition.includes("credit") &&
          row.definition.includes("cost"),
      ),
    );
    assert.ok(
      taxConstraints.rows.some(
        (row) => row.contype === "c" && row.definition.includes("valid_until"),
      ),
    );
    assert.ok(
      taxConstraints.rows.some((row) => row.contype === "c" && row.definition.includes("rate >=")),
    );

    const roundingPk = await admin.query(
      `select a.attname from pg_index i
         join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
        where i.indrelid = 'billing.rounding_policies'::regclass and i.indisprimary
        order by array_position(i.indkey, a.attnum)`,
    );
    assert.deepEqual(
      roundingPk.rows.map((row) => row.attname),
      ["company_id", "document_type"],
    );
    const roundingConstraints = await admin.query(
      "select contype, pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = 'billing.rounding_policies'::regclass",
    );
    assert.ok(
      roundingConstraints.rows.some(
        (row) =>
          row.contype === "c" &&
          row.definition.includes("rounding_mode") &&
          row.definition.includes("HALF_EVEN"),
      ),
    );
    assert.ok(
      roundingConstraints.rows.some(
        (row) =>
          row.contype === "c" &&
          row.definition.includes("tax_timing") &&
          row.definition.includes("per-tax"),
      ),
    );

    const files = loadBillingMigrations();
    assert.deepEqual(
      files.map((file) => file.version),
      [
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
      ],
    );
    assert.equal(files[1].down !== null, true);
    assert.equal(files[3].down !== null, true);
    assert.equal(files[5].down !== null, true);
    assert.equal(files[6].down !== null, true);
    assert.equal(files[8].down !== null, true);

    assert.equal(await rollbackLastBillingMigration(admin), "0012");
    assert.equal(await rollbackLastBillingMigration(admin), "0011");
    assert.equal(await rollbackLastBillingMigration(admin), "0010");
    assert.equal(await rollbackLastBillingMigration(admin), "0009");
    assert.equal(await rollbackLastBillingMigration(admin), "0008");
    assert.equal(await rollbackLastBillingMigration(admin), "0007");
    assert.equal(await rollbackLastBillingMigration(admin), "0006");
    assert.equal(await rollbackLastBillingMigration(admin), "0005");
    assert.equal(await rollbackLastBillingMigration(admin), "0004");
    assert.equal(await rollbackLastBillingMigration(admin), "0003");
    assert.equal(await rollbackLastBillingMigration(admin), "0002");
    for (const table of CONFIG_TABLES) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, null, `${table} was dropped`);
    }
    assert.notEqual(
      (await admin.query("select to_regclass('billing.outbox_message') as name")).rows[0].name,
      null,
    );

    assert.equal(await rollbackLastBillingMigration(admin), "0001");
    assert.equal(await rollbackLastBillingMigration(admin), null);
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
    for (const table of CONFIG_TABLES) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, `billing.${table}`);
    }
  } finally {
    await admin.end();
  }
});
