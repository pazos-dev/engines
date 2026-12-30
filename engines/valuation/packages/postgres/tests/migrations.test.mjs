import test from "node:test";
import assert from "node:assert/strict";

import {
  ValuationMigrationError,
  loadValuationMigrations,
  rollbackLastValuationMigration,
  runValuationMigrations,
} from "../dist/index.js";
import { adminUrl, poolFor } from "./support/database.mjs";

const BUSINESS_TABLES = [
  "method_configs",
  "settings",
  "weighted_average_states",
  "cost_entries",
  "cost_layers",
  "cost_of_sale_records",
  "cost_of_sale_layer_consumptions",
  "cost_adjustments",
  "closed_periods",
  "idempotency_keys",
  "outbox_message",
  "outbox_delivery",
];

test("migrations: builds the valuation schema from zero with checksum ledger and RLS", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists valuation cascade");

    assert.deepEqual(
      (await runValuationMigrations(admin, { appliedBy: "migration-test" })).applied,
      ["0001", "0002"],
    );
    assert.deepEqual(
      (await runValuationMigrations(admin, { appliedBy: "migration-test" })).applied,
      [],
    );
    assert.deepEqual(
      loadValuationMigrations().map((file) => [file.version, file.name, file.down !== null]),
      [
        ["0001", "init", true],
        ["0002", "idempotency_outbox", true],
      ],
    );

    const ledger = await admin.query(
      "select version, name, checksum, applied_by from valuation.schema_migrations order by version",
    );
    assert.deepEqual(
      ledger.rows.map((row) => [row.version, row.name, row.applied_by]),
      [
        ["0001", "init", "migration-test"],
        ["0002", "idempotency_outbox", "migration-test"],
      ],
    );
    for (const row of ledger.rows) {
      assert.match(row.checksum, /^[0-9a-f]{64}$/);
    }

    const tables = await admin.query(
      `select table_name from information_schema.tables
        where table_schema = 'valuation' order by table_name`,
    );
    assert.deepEqual(
      tables.rows.map((row) => row.table_name).toSorted(),
      [...BUSINESS_TABLES, "schema_migrations"].toSorted(),
    );

    for (const table of BUSINESS_TABLES) {
      const rls = await admin.query(
        `select c.relrowsecurity, c.relforcerowsecurity
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'valuation' and c.relname = $1`,
        [table],
      );
      assert.equal(rls.rows[0].relrowsecurity, true, `${table} RLS enabled`);
      assert.equal(rls.rows[0].relforcerowsecurity, true, `${table} RLS forced`);

      const policy = await admin.query(
        `select qual, with_check from pg_policies
          where schemaname = 'valuation' and tablename = $1 and policyname = 'tenant_isolation'`,
        [table],
      );
      assert.equal(policy.rows.length, 1, `${table} tenant_isolation policy`);
      assert.match(policy.rows[0].qual, /current_setting/);
      assert.match(policy.rows[0].qual, /app\.company_id/);
      assert.match(policy.rows[0].with_check, /current_setting/);
      assert.match(policy.rows[0].with_check, /app\.company_id/);

      const columns = await admin.query(
        `select column_name, is_nullable from information_schema.columns
          where table_schema = 'valuation' and table_name = $1 and column_name = 'company_id'`,
        [table],
      );
      assert.equal(columns.rows[0]?.is_nullable, "NO", `${table} company_id not null`);
    }

    for (const table of ["outbox_message", "outbox_delivery"]) {
      const policy = await admin.query(
        `select roles::text as roles, qual, with_check from pg_policies
          where schemaname = 'valuation' and tablename = $1 and policyname = 'outbox_coordinator'`,
        [table],
      );
      assert.equal(policy.rows.length, 1, `${table} outbox_coordinator policy`);
      assert.match(policy.rows[0].roles, /erp_outbox_coordinator/);
      assert.equal(policy.rows[0].qual, "true");
      assert.equal(policy.rows[0].with_check, "true");
    }

    const coordinatorRole = await admin.query(
      `select rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls
         from pg_roles where rolname = 'erp_outbox_coordinator'`,
    );
    assert.equal(coordinatorRole.rows.length, 1);
    assert.equal(coordinatorRole.rows[0].rolbypassrls, false);
    assert.equal(coordinatorRole.rows[0].rolsuper, false);

    const crossSchemaFks = await admin.query(
      `select count(*)::int as count
         from pg_constraint c
         join pg_class t on t.oid = c.conrelid
         join pg_namespace n on n.oid = t.relnamespace
         join pg_class ft on ft.oid = c.confrelid
         join pg_namespace fn on fn.oid = ft.relnamespace
        where c.contype = 'f' and n.nspname = 'valuation' and fn.nspname <> 'valuation'`,
    );
    assert.equal(crossSchemaFks.rows[0].count, 0);

    const entryColumns = await admin.query(
      `select column_name, data_type from information_schema.columns
        where table_schema = 'valuation' and table_name = 'cost_entries'
        order by column_name`,
    );
    const entryTypes = Object.fromEntries(
      entryColumns.rows.map((row) => [row.column_name, row.data_type]),
    );
    assert.equal(entryTypes.quantity, "text");
    assert.equal(entryTypes.unit_cost, "text");
    assert.equal(entryTypes.document_minor_units, "bigint");
    assert.equal(entryTypes.functional_minor_units, "bigint");
    assert.equal(entryTypes.occurred_at, "timestamp with time zone");
  } finally {
    await admin.end();
  }
});

test("migrations: down reverts safely and up reapplies from zero", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists valuation cascade");
    assert.equal(await rollbackLastValuationMigration(admin), null);

    await runValuationMigrations(admin);
    assert.equal(await rollbackLastValuationMigration(admin), "0002");
    for (const table of ["idempotency_keys", "outbox_message", "outbox_delivery"]) {
      const dropped = await admin.query(`select to_regclass('valuation.${table}') as name`);
      assert.equal(dropped.rows[0].name, null, `${table} dropped by 0002 down`);
    }
    const keptEntries = await admin.query("select to_regclass('valuation.cost_entries') as name");
    assert.equal(keptEntries.rows[0].name, "valuation.cost_entries");

    assert.equal(await rollbackLastValuationMigration(admin), "0001");
    for (const table of BUSINESS_TABLES) {
      const dropped = await admin.query(`select to_regclass('valuation.${table}') as name`);
      assert.equal(dropped.rows[0].name, null, `${table} dropped by down`);
    }
    const schema = await admin.query(
      "select nspname from pg_namespace where nspname = 'valuation'",
    );
    assert.equal(schema.rows.length, 1, "schema valuation remains after down");
    const ledger = await admin.query(
      "select count(*)::int as count from valuation.schema_migrations",
    );
    assert.equal(ledger.rows[0].count, 0);
    assert.equal(await rollbackLastValuationMigration(admin), null);

    assert.deepEqual((await runValuationMigrations(admin)).applied, ["0001", "0002"]);
    for (const table of ["method_configs", "cost_entries", "outbox_message"]) {
      const recreated = await admin.query(`select to_regclass('valuation.${table}') as name`);
      assert.equal(recreated.rows[0].name, `valuation.${table}`);
    }
  } finally {
    await admin.end();
  }
});

test("migrations: checksum mismatch and missing applied migrations are rejected", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists valuation cascade");
    await runValuationMigrations(admin);
    await admin.query(
      "update valuation.schema_migrations set checksum = repeat('0', 64) where version = '0001'",
    );
    await assert.rejects(runValuationMigrations(admin), (error) => {
      assert.ok(error instanceof ValuationMigrationError);
      assert.equal(error.name, "ValuationMigrationError");
      assert.equal(error.code, "MIGRATION_CHECKSUM_MISMATCH");
      assert.match(error.message, /migration 0001 changed after it was applied/);
      return true;
    });

    await admin.query("drop schema if exists valuation cascade");
    await runValuationMigrations(admin);
    await admin.query(
      `insert into valuation.schema_migrations (version, name, checksum, applied_by)
       values ('0099', 'ghost', repeat('a', 64), 'migration-test')`,
    );
    await assert.rejects(runValuationMigrations(admin), (error) => {
      assert.ok(error instanceof ValuationMigrationError);
      assert.equal(error.code, "MIGRATION_MISSING");
      assert.match(error.message, /migration 0099 is applied but missing from the repository/);
      return true;
    });
  } finally {
    await admin.end();
  }
});

test("migrations: two concurrent runners apply each migration once", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists valuation cascade");
    const results = await Promise.all([
      runValuationMigrations(admin, { appliedBy: "left" }),
      runValuationMigrations(admin, { appliedBy: "right" }),
    ]);
    assert.deepEqual(results.flatMap((result) => result.applied).toSorted(), ["0001", "0002"]);
    const ledger = await admin.query(
      "select version from valuation.schema_migrations order by version",
    );
    assert.deepEqual(
      ledger.rows.map((row) => row.version),
      ["0001", "0002"],
    );
  } finally {
    await admin.end();
  }
});
