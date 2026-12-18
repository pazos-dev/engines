import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
      "0002",
    ]);
    assert.deepEqual(
      (await runPartyMigrations(admin, { appliedBy: "migration-test" })).applied,
      [],
    );

    const ledger = await admin.query(
      "select version, name, checksum, applied_by from party.schema_migrations order by version",
    );
    assert.equal(ledger.rows.length, 2);
    assert.deepEqual(
      ledger.rows.map((row) => [row.version, row.name]),
      [
        ["0001", "init"],
        ["0002", "add_revision"],
      ],
    );
    for (const row of ledger.rows) {
      assert.match(row.checksum, /^[0-9a-f]{64}$/);
      assert.equal(row.applied_by, "migration-test");
    }

    const revision = await admin.query(
      `select data_type, is_nullable from information_schema.columns
       where table_schema = 'party' and table_name = 'party' and column_name = 'revision'`,
    );
    assert.deepEqual(revision.rows, [{ data_type: "integer", is_nullable: "NO" }]);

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
    assert.deepEqual(
      files.map((file) => file.version),
      ["0001", "0002"],
    );
    assert.equal(
      files.every((file) => file.down !== null),
      true,
    );
  } finally {
    await admin.end();
  }
});

test("migrations: down reverts the last migration and up recreates it", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists party cascade");
    await runPartyMigrations(admin);

    assert.equal(await rollbackLastPartyMigration(admin), "0002");
    const stillThere = await admin.query("select to_regclass('party.party') as name");
    assert.equal(stillThere.rows[0].name, "party.party");
    const revision = await admin.query(
      `select column_name from information_schema.columns
       where table_schema = 'party' and table_name = 'party' and column_name = 'revision'`,
    );
    assert.equal(revision.rows.length, 0);

    assert.equal(await rollbackLastPartyMigration(admin), "0001");
    const table = await admin.query("select to_regclass('party.party') as name");
    assert.equal(table.rows[0].name, null);
    const ledger = await admin.query("select count(*)::int as count from party.schema_migrations");
    assert.equal(ledger.rows[0].count, 0);

    assert.deepEqual((await runPartyMigrations(admin)).applied, ["0001", "0002"]);
    const recreated = await admin.query("select to_regclass('party.party') as name");
    assert.equal(recreated.rows[0].name, "party.party");

    assert.equal(await rollbackLastPartyMigration(admin), "0002");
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

test("migrations: upgrading a database with 0001 applied adds the revision column", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists party cascade");
    await admin.query("create schema party");
    await admin.query(
      `create table party.schema_migrations (
        version text primary key,
        name text not null,
        checksum text not null,
        applied_at timestamptz not null default now(),
        applied_by text not null
      )`,
    );
    const first = loadPartyMigrations()[0];
    await admin.query(
      readFileSync(new URL("../migrations/0001_init.up.sql", import.meta.url), "utf8"),
    );
    await admin.query(
      `insert into party.schema_migrations (version, name, checksum, applied_by)
       values ($1, $2, $3, $4)`,
      [first.version, first.name, first.checksum, "previous-release"],
    );

    const before = await admin.query(
      `select column_name from information_schema.columns
       where table_schema = 'party' and table_name = 'party' and column_name = 'revision'`,
    );
    assert.equal(before.rows.length, 0);

    assert.deepEqual((await runPartyMigrations(admin)).applied, ["0002"]);

    const after = await admin.query(
      `select column_name from information_schema.columns
       where table_schema = 'party' and table_name = 'party' and column_name = 'revision'`,
    );
    assert.equal(after.rows.length, 1);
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
