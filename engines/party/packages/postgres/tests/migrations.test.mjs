import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  PartyPostgresError,
  loadPartyMigrations,
  rollbackLastPartyMigration,
  runPartyMigrations,
} from "../dist/index.js";
import { adminUrl, appUrl, poolFor } from "./support/database.mjs";

test("migrations: builds the party schema from zero and is idempotent", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists party cascade");

    assert.deepEqual((await runPartyMigrations(admin, { appliedBy: "migration-test" })).applied, [
      "0001",
      "0002",
      "0003",
    ]);
    assert.deepEqual(
      (await runPartyMigrations(admin, { appliedBy: "migration-test" })).applied,
      [],
    );

    const ledger = await admin.query(
      "select version, name, checksum, applied_by from party.schema_migrations order by version",
    );
    assert.equal(ledger.rows.length, 3);
    assert.deepEqual(
      ledger.rows.map((row) => [row.version, row.name]),
      [
        ["0001", "init"],
        ["0002", "add_revision"],
        ["0003", "add_name_folded"],
      ],
    );
    for (const row of ledger.rows) {
      assert.match(row.checksum, /^[0-9a-f]{64}$/);
      assert.equal(row.applied_by, "migration-test");
    }

    const columns = await admin.query(
      `select column_name, data_type, is_nullable from information_schema.columns
       where table_schema = 'party' and table_name = 'party'
         and column_name in ('revision', 'name_folded')
       order by column_name`,
    );
    assert.deepEqual(columns.rows, [
      { column_name: "name_folded", data_type: "text", is_nullable: "NO" },
      { column_name: "revision", data_type: "integer", is_nullable: "NO" },
    ]);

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
      ["0001", "0002", "0003"],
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

    assert.equal(await rollbackLastPartyMigration(admin), "0003");
    const afterFolded = await admin.query(
      `select column_name from information_schema.columns
       where table_schema = 'party' and table_name = 'party'
         and column_name in ('revision', 'name_folded') order by column_name`,
    );
    assert.deepEqual(afterFolded.rows, [{ column_name: "revision" }]);

    assert.equal(await rollbackLastPartyMigration(admin), "0002");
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

    assert.deepEqual((await runPartyMigrations(admin)).applied, ["0001", "0002", "0003"]);
    const recreated = await admin.query("select to_regclass('party.party') as name");
    assert.equal(recreated.rows[0].name, "party.party");

    assert.equal(await rollbackLastPartyMigration(admin), "0003");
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

test("migrations: upgrading a database with 0001 applied preserves rows and adds revision and folded name", async () => {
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
    await admin.query(
      `insert into party.party (company_id, id, kind, name, tax_id_type, tax_id_value, addresses, roles)
       values ('company-a', 'old-1', 'person', 'ÁLVARO Muñoz', 'CI', '12345672',
         '[{"line1":"Av. 18 de Julio 1234","city":"Montevideo","country":"UY","isPrimary":true}]'::jsonb,
         '["customer"]'::jsonb)`,
    );

    assert.deepEqual((await runPartyMigrations(admin)).applied, ["0002", "0003"]);

    const rows = await admin.query(
      "select name, name_folded, revision, tax_id_value from party.party where id = 'old-1'",
    );
    assert.deepEqual(rows.rows, [
      {
        name: "ÁLVARO Muñoz",
        name_folded: "alvaro munoz",
        revision: 1,
        tax_id_value: "12345672",
      },
    ]);
  } finally {
    await admin.end();
  }
});

test("migrations: upgrades with data when the owner role has no BYPASSRLS", async () => {
  const admin = poolFor(adminUrl);
  const database = new URL(adminUrl).pathname.slice(1);
  const migrator = poolFor(appUrl("party_migrator", "party_migrator"));
  try {
    await admin.query("drop schema if exists party cascade");
    await admin.query(`do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'party_migrator') then
        create role party_migrator login password 'party_migrator';
      end if;
      alter role party_migrator with login password 'party_migrator' nosuperuser nocreatedb
        nocreaterole nobypassrls;
    end $$;`);
    await admin.query(`grant create on database ${database} to party_migrator`);

    await migrator.query("create schema party");
    await migrator.query(
      `create table party.schema_migrations (
        version text primary key,
        name text not null,
        checksum text not null,
        applied_at timestamptz not null default now(),
        applied_by text not null
      )`,
    );
    const first = loadPartyMigrations()[0];
    await migrator.query(
      readFileSync(new URL("../migrations/0001_init.up.sql", import.meta.url), "utf8"),
    );
    await migrator.query(
      `insert into party.schema_migrations (version, name, checksum, applied_by)
       values ($1, $2, $3, $4)`,
      [first.version, first.name, first.checksum, "previous-release"],
    );
    await admin.query(
      `insert into party.party (company_id, id, kind, name, tax_id_type, tax_id_value, addresses, roles)
       values ('company-a', 'old-1', 'person', 'ÁLVARO Muñoz', 'CI', '12345672',
         '[{"line1":"Av. 18 de Julio 1234","city":"Montevideo","country":"UY","isPrimary":true}]'::jsonb,
         '["customer"]'::jsonb)`,
    );

    assert.deepEqual((await runPartyMigrations(migrator)).applied, ["0002", "0003"]);

    const rows = await admin.query(
      "select name, name_folded, revision from party.party where id = 'old-1'",
    );
    assert.deepEqual(rows.rows, [
      { name: "ÁLVARO Muñoz", name_folded: "alvaro munoz", revision: 1 },
    ]);
    const owner = await admin.query(
      "select tableowner from pg_tables where schemaname = 'party' and tablename = 'party'",
    );
    assert.equal(owner.rows[0].tableowner, "party_migrator");
  } finally {
    await migrator.end();
    await admin.end();
  }
});

test("migrations: two concurrent runners apply each migration once", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists party cascade");
    const results = await Promise.all([
      runPartyMigrations(admin, { appliedBy: "left" }),
      runPartyMigrations(admin, { appliedBy: "right" }),
    ]);

    assert.deepEqual(results.flatMap((result) => result.applied).toSorted(), [
      "0001",
      "0002",
      "0003",
    ]);
    const ledger = await admin.query(
      "select version from party.schema_migrations order by version",
    );
    assert.deepEqual(
      ledger.rows.map((row) => row.version),
      ["0001", "0002", "0003"],
    );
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
