import test from "node:test";
import assert from "node:assert/strict";
import {
  PartyPostgresError,
  loadPartyMigrations,
  rollbackLastPartyMigration,
  runPartyMigrations,
} from "../dist/index.js";
import { adminUrl, poolFor } from "./support/database.mjs";

test("migrations: builds the party schema from zero and is idempotent", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists party cascade");

    assert.deepEqual((await runPartyMigrations(admin, { appliedBy: "migration-test" })).applied, [
      "0001",
    ]);
    assert.deepEqual(
      (await runPartyMigrations(admin, { appliedBy: "migration-test" })).applied,
      [],
    );

    const ledger = await admin.query(
      "select version, name, checksum, applied_by from party.schema_migrations",
    );
    assert.equal(ledger.rows.length, 1);
    assert.equal(ledger.rows[0].version, "0001");
    assert.equal(ledger.rows[0].name, "init");
    assert.match(ledger.rows[0].checksum, /^[0-9a-f]{64}$/);
    assert.equal(ledger.rows[0].applied_by, "migration-test");

    const table = await admin.query(
      `select c.relrowsecurity, c.relforcerowsecurity
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'party' and c.relname = 'party'`,
    );
    assert.equal(table.rows[0].relrowsecurity, true);
    assert.equal(table.rows[0].relforcerowsecurity, true);

    const policy = await admin.query(
      `select qual, with_check from pg_policies
       where schemaname = 'party' and tablename = 'party' and policyname = 'tenant_isolation'`,
    );
    assert.equal(policy.rows.length, 1);
    assert.match(policy.rows[0].qual, /current_setting/);
    assert.match(policy.rows[0].qual, /app\.company_id/);
    assert.match(policy.rows[0].with_check, /current_setting/);
    assert.match(policy.rows[0].with_check, /app\.company_id/);

    const unique = await admin.query(
      `select conname from pg_constraint
       where conrelid = 'party.party'::regclass and conname = 'party_tax_id_unique'`,
    );
    assert.equal(unique.rows.length, 1);

    const files = loadPartyMigrations();
    assert.equal(files.length, 1);
    assert.equal(files[0].version, "0001");
    assert.equal(files[0].down !== null, true);
  } finally {
    await admin.end();
  }
});

test("migrations: down reverts the last migration and up recreates it", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists party cascade");
    await runPartyMigrations(admin);

    assert.equal(await rollbackLastPartyMigration(admin), "0001");
    const table = await admin.query("select to_regclass('party.party') as name");
    assert.equal(table.rows[0].name, null);
    const ledger = await admin.query("select count(*)::int as count from party.schema_migrations");
    assert.equal(ledger.rows[0].count, 0);

    assert.deepEqual((await runPartyMigrations(admin)).applied, ["0001"]);
    const recreated = await admin.query("select to_regclass('party.party') as name");
    assert.equal(recreated.rows[0].name, "party.party");

    assert.equal(await rollbackLastPartyMigration(admin), "0001");
    assert.equal(await rollbackLastPartyMigration(admin), null);
  } finally {
    await admin.end();
  }
});

test("migrations: rollback without any applied migration returns null", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists party cascade");
    assert.equal(await rollbackLastPartyMigration(admin), null);
  } finally {
    await admin.end();
  }
});

test("migrations: a changed applied migration is rejected before applying anything", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists party cascade");
    await runPartyMigrations(admin);
    await admin.query(
      "update party.schema_migrations set checksum = repeat('0', 64) where version = '0001'",
    );

    await assert.rejects(runPartyMigrations(admin), (error) => {
      assert.ok(error instanceof PartyPostgresError);
      assert.equal(error.name, "PartyMigrationError");
      assert.match(error.message, /migration 0001 changed after it was applied/);
      return true;
    });
  } finally {
    await admin.end();
  }
});
