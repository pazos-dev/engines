import test from "node:test";
import assert from "node:assert/strict";
import {
  WarrantyPostgresError,
  loadWarrantyMigrations,
  rollbackLastWarrantyMigration,
  runWarrantyMigrations,
} from "../dist/index.js";
import { adminUrl, poolFor } from "./support/database.mjs";

const BUSINESS_TABLES = ["policies", "policy_assignments", "policy_snapshots"];

test("migrations: builds the warranty schema from zero and is idempotent", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists warranty cascade");

    assert.deepEqual(
      (await runWarrantyMigrations(admin, { appliedBy: "migration-test" })).applied,
      ["0001"],
    );
    assert.deepEqual(
      (await runWarrantyMigrations(admin, { appliedBy: "migration-test" })).applied,
      [],
    );

    const ledger = await admin.query(
      "select version, name, checksum, applied_by from warranty.schema_migrations order by version",
    );
    assert.equal(ledger.rows.length, 1);
    assert.equal(ledger.rows[0].version, "0001");
    assert.equal(ledger.rows[0].name, "init");
    assert.match(ledger.rows[0].checksum, /^[0-9a-f]{64}$/);
    assert.equal(ledger.rows[0].applied_by, "migration-test");

    const tables = await admin.query(
      `select table_name from information_schema.tables
       where table_schema = 'warranty' order by table_name`,
    );
    assert.deepEqual(
      tables.rows.map((row) => row.table_name).toSorted(),
      [...BUSINESS_TABLES, "schema_migrations"].toSorted(),
    );

    for (const table of BUSINESS_TABLES) {
      const rls = await admin.query(
        `select c.relrowsecurity, c.relforcerowsecurity
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'warranty' and c.relname = $1`,
        [table],
      );
      assert.equal(rls.rows[0].relrowsecurity, true, `${table} RLS enabled`);
      assert.equal(rls.rows[0].relforcerowsecurity, true, `${table} RLS forced`);

      const policy = await admin.query(
        `select qual, with_check from pg_policies
          where schemaname = 'warranty' and tablename = $1 and policyname = 'tenant_isolation'`,
        [table],
      );
      assert.equal(policy.rows.length, 1, `${table} tenant_isolation policy`);
      assert.match(policy.rows[0].qual, /current_setting/);
      assert.match(policy.rows[0].qual, /app\.company_id/);
      assert.match(policy.rows[0].with_check, /current_setting/);
      assert.match(policy.rows[0].with_check, /app\.company_id/);

      const columns = await admin.query(
        `select column_name, is_nullable from information_schema.columns
          where table_schema = 'warranty' and table_name = $1 and column_name = 'company_id'`,
        [table],
      );
      assert.equal(columns.rows[0]?.is_nullable, "NO", `${table} company_id not null`);
    }

    const constraints = await admin.query(
      `select conrelid::regclass::text as table_name, conname, contype,
              pg_get_constraintdef(oid) as definition
         from pg_constraint
        where connamespace = 'warranty'::regnamespace
        order by conname`,
    );
    const byName = new Map(constraints.rows.map((row) => [row.conname, row]));
    assert.match(byName.get("policies_pkey")?.definition ?? "", /\(company_id, id\)/);
    assert.match(byName.get("policy_assignments_pkey")?.definition ?? "", /\(company_id, id\)/);
    assert.match(
      byName.get("policy_snapshots_pkey")?.definition ?? "",
      /\(company_id, policy_id, policy_version, tracking\)/,
    );
    assert.match(
      byName.get("policy_assignments_logical_key")?.definition ?? "",
      /UNIQUE NULLS NOT DISTINCT \(company_id, policy_id, sellable_id, counterparty_id\)/,
    );
    assert.match(
      byName.get("policy_assignments_policy_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, policy_id\) REFERENCES warranty\.policies\(company_id, id\)/,
    );
    assert.match(
      byName.get("policy_snapshots_policy_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, policy_id\) REFERENCES warranty\.policies\(company_id, id\)/,
    );

    const triggers = await admin.query(
      `select tgname from pg_trigger
        where tgrelid in ('warranty.policies'::regclass, 'warranty.policy_snapshots'::regclass)
          and not tgisinternal
        order by tgname`,
    );
    assert.deepEqual(
      triggers.rows.map((row) => row.tgname),
      ["policies_version_monotonic", "policy_snapshots_immutable"],
    );

    const files = loadWarrantyMigrations();
    assert.deepEqual(
      files.map((file) => [file.version, file.name, file.down !== null]),
      [["0001", "init", true]],
    );
  } finally {
    await admin.end();
  }
});

test("migrations: down reverts the schema objects safely and up recreates them", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists warranty cascade");
    assert.equal(await rollbackLastWarrantyMigration(admin), null);

    await runWarrantyMigrations(admin);
    assert.equal(await rollbackLastWarrantyMigration(admin), "0001");
    for (const table of BUSINESS_TABLES) {
      const found = await admin.query(`select to_regclass('warranty.${table}') as name`);
      assert.equal(found.rows[0].name, null, `${table} dropped by down`);
    }
    const schema = await admin.query("select nspname from pg_namespace where nspname = 'warranty'");
    assert.equal(schema.rows.length, 1);
    const ledger = await admin.query(
      "select count(*)::int as count from warranty.schema_migrations",
    );
    assert.equal(ledger.rows[0].count, 0);
    assert.equal(await rollbackLastWarrantyMigration(admin), null);

    assert.deepEqual((await runWarrantyMigrations(admin)).applied, ["0001"]);
    const recreated = await admin.query("select to_regclass('warranty.policies') as name");
    assert.equal(recreated.rows[0].name, "warranty.policies");
  } finally {
    await admin.end();
  }
});

test("migrations: two concurrent runners apply each migration once", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists warranty cascade");
    const results = await Promise.all([
      runWarrantyMigrations(admin, { appliedBy: "left" }),
      runWarrantyMigrations(admin, { appliedBy: "right" }),
    ]);
    assert.deepEqual(results.flatMap((result) => result.applied).toSorted(), ["0001"]);
    const ledger = await admin.query(
      "select version from warranty.schema_migrations order by version",
    );
    assert.deepEqual(
      ledger.rows.map((row) => row.version),
      ["0001"],
    );
  } finally {
    await admin.end();
  }
});

test("migrations: checksum mismatch and missing applied migrations are rejected", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists warranty cascade");
    await runWarrantyMigrations(admin);
    await admin.query(
      "update warranty.schema_migrations set checksum = repeat('0', 64) where version = '0001'",
    );
    await assert.rejects(runWarrantyMigrations(admin), (error) => {
      assert.ok(error instanceof WarrantyPostgresError);
      assert.equal(error.name, "WarrantyMigrationError");
      assert.match(error.message, /migration 0001 changed after it was applied/);
      return true;
    });

    await admin.query("drop schema if exists warranty cascade");
    await runWarrantyMigrations(admin);
    await admin.query(
      `insert into warranty.schema_migrations (version, name, checksum, applied_by)
       values ('0099', 'ghost', repeat('a', 64), 'migration-test')`,
    );
    await assert.rejects(runWarrantyMigrations(admin), (error) => {
      assert.ok(error instanceof WarrantyPostgresError);
      assert.equal(error.name, "WarrantyMigrationError");
      assert.match(error.message, /migration 0099 is applied but missing from the repository/);
      return true;
    });
  } finally {
    await admin.end();
  }
});
