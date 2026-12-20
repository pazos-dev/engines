import test from "node:test";
import assert from "node:assert/strict";
import {
  PricingPostgresError,
  loadPricingMigrations,
  rollbackLastPricingMigration,
  runPricingMigrations,
} from "../dist/index.js";
import { adminUrl, poolFor } from "./support/database.mjs";

test("migrations: builds the pricing schema from zero and is idempotent", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists pricing cascade");

    assert.deepEqual((await runPricingMigrations(admin, { appliedBy: "migration-test" })).applied, [
      "0001",
      "0002",
    ]);
    assert.deepEqual(
      (await runPricingMigrations(admin, { appliedBy: "migration-test" })).applied,
      [],
    );

    const ledger = await admin.query(
      "select version, name, checksum, applied_by from pricing.schema_migrations order by version",
    );
    assert.equal(ledger.rows.length, 2);
    assert.deepEqual(
      ledger.rows.map((row) => [row.version, row.name, row.applied_by]),
      [
        ["0001", "init", "migration-test"],
        ["0002", "amount_numeric", "migration-test"],
      ],
    );
    for (const row of ledger.rows) {
      assert.match(row.checksum, /^[0-9a-f]{64}$/);
    }

    const tables = await admin.query(
      `select table_name from information_schema.tables
       where table_schema = 'pricing' order by table_name`,
    );
    assert.deepEqual(
      tables.rows.map((row) => row.table_name),
      ["idempotency_keys", "offers", "price_entries", "price_lists", "schema_migrations"],
    );

    const extension = await admin.query(
      "select extname from pg_extension where extname = 'btree_gist'",
    );
    assert.equal(extension.rows.length, 1);

    const validity = await admin.query(
      `select table_name, column_name, data_type, is_nullable, is_generated,
              generation_expression
         from information_schema.columns
        where table_schema = 'pricing'
          and table_name in ('price_entries', 'offers')
          and column_name in ('valid_from', 'valid_to', 'validity')
        order by table_name, column_name`,
    );
    for (const table of ["offers", "price_entries"]) {
      const columns = validity.rows.filter((row) => row.table_name === table);
      assert.deepEqual(
        columns.map((row) => [row.column_name, row.data_type, row.is_nullable]),
        [
          ["valid_from", "timestamp with time zone", "NO"],
          ["valid_to", "timestamp with time zone", "YES"],
          ["validity", "tstzrange", "YES"],
        ],
      );
      const generated = columns.find((row) => row.column_name === "validity");
      assert.equal(generated.is_generated, "ALWAYS");
      assert.match(generated.generation_expression, /tstzrange\(valid_from, valid_to/);
      assert.match(generated.generation_expression, /\[\)/);
    }

    const amounts = await admin.query(
      `select table_name, data_type
         from information_schema.columns
        where table_schema = 'pricing'
          and table_name in ('price_entries', 'offers')
          and column_name = 'amount_minor_units'
        order by table_name`,
    );
    assert.deepEqual(amounts.rows, [
      { table_name: "offers", data_type: "numeric" },
      { table_name: "price_entries", data_type: "numeric" },
    ]);

    for (const table of ["price_lists", "price_entries", "offers", "idempotency_keys"]) {
      const rls = await admin.query(
        `select c.relrowsecurity, c.relforcerowsecurity
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'pricing' and c.relname = $1`,
        [table],
      );
      assert.equal(rls.rows[0].relrowsecurity, true, `${table} RLS enabled`);
      assert.equal(rls.rows[0].relforcerowsecurity, true, `${table} RLS forced`);

      const policy = await admin.query(
        `select qual, with_check from pg_policies
          where schemaname = 'pricing' and tablename = $1 and policyname = 'tenant_isolation'`,
        [table],
      );
      assert.equal(policy.rows.length, 1, `${table} tenant_isolation policy`);
      assert.match(policy.rows[0].qual, /current_setting/);
      assert.match(policy.rows[0].qual, /app\.company_id/);
      assert.match(policy.rows[0].with_check, /current_setting/);
      assert.match(policy.rows[0].with_check, /app\.company_id/);
    }

    const entryConstraints = await admin.query(
      `select conname, contype, pg_get_constraintdef(oid) as definition
         from pg_constraint where conrelid = 'pricing.price_entries'::regclass`,
    );
    const byEntryName = new Map(entryConstraints.rows.map((row) => [row.conname, row]));
    assert.equal(byEntryName.get("price_entries_pkey")?.contype, "p");
    assert.match(byEntryName.get("price_entries_pkey").definition, /\(company_id, id\)/);
    assert.match(
      byEntryName.get("price_entries_list_fk").definition,
      /FOREIGN KEY \(company_id, list_id\) REFERENCES pricing\.price_lists\(company_id, id\)/,
    );
    assert.match(
      byEntryName.get("price_entries_supersedes_fk").definition,
      /FOREIGN KEY \(company_id, supersedes_id\) REFERENCES pricing\.price_entries\(company_id, id\)/,
    );
    const entryExclusion = byEntryName.get("price_entries_validity_exclusion");
    assert.equal(entryExclusion.contype, "x");
    assert.match(entryExclusion.definition, /EXCLUDE USING gist/);
    assert.match(entryExclusion.definition, /list_id WITH =/);
    assert.match(entryExclusion.definition, /sellable_id WITH =/);
    assert.match(entryExclusion.definition, /validity WITH &&/);

    const offerConstraints = await admin.query(
      `select conname, contype, pg_get_constraintdef(oid) as definition
         from pg_constraint where conrelid = 'pricing.offers'::regclass`,
    );
    const byOfferName = new Map(offerConstraints.rows.map((row) => [row.conname, row]));
    assert.match(byOfferName.get("offers_pkey").definition, /\(company_id, id\)/);
    assert.match(
      byOfferName.get("offers_supersedes_fk").definition,
      /FOREIGN KEY \(company_id, supersedes_id\) REFERENCES pricing\.offers/,
    );
    const offerExclusion = byOfferName.get("offers_validity_exclusion");
    assert.equal(offerExclusion.contype, "x");
    assert.match(offerExclusion.definition, /EXCLUDE USING gist/);
    assert.match(offerExclusion.definition, /sellable_id WITH =/);
    assert.match(offerExclusion.definition, /validity WITH &&/);

    const idempotency = await admin.query(
      `select attname from pg_index i
         join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
        where i.indrelid = 'pricing.idempotency_keys'::regclass and i.indisprimary
        order by array_position(i.indkey, a.attnum)`,
    );
    assert.deepEqual(
      idempotency.rows.map((row) => row.attname),
      ["company_id", "scope", "operation", "key"],
    );

    const indexes = await admin.query(
      `select indexname from pg_indexes where schemaname = 'pricing'`,
    );
    const indexNames = new Set(indexes.rows.map((row) => row.indexname));
    for (const expected of [
      "price_entries_resolution_idx",
      "price_entries_list_history_idx",
      "offers_resolution_idx",
      "offers_history_idx",
    ]) {
      assert.equal(indexNames.has(expected), true, `missing index ${expected}`);
    }

    const files = loadPricingMigrations();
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
    await admin.query("drop schema if exists pricing cascade");
    await runPricingMigrations(admin);

    assert.equal(await rollbackLastPricingMigration(admin), "0002");
    const downgraded = await admin.query(
      `select table_name, data_type from information_schema.columns
        where table_schema = 'pricing' and column_name = 'amount_minor_units'
        order by table_name`,
    );
    assert.deepEqual(downgraded.rows, [
      { table_name: "offers", data_type: "bigint" },
      { table_name: "price_entries", data_type: "bigint" },
    ]);
    assert.deepEqual((await runPricingMigrations(admin)).applied, ["0002"]);

    assert.equal(await rollbackLastPricingMigration(admin), "0002");
    assert.equal(await rollbackLastPricingMigration(admin), "0001");
    for (const table of ["price_lists", "price_entries", "offers", "idempotency_keys"]) {
      const relation = await admin.query(`select to_regclass('pricing.${table}') as name`);
      assert.equal(relation.rows[0].name, null, `${table} was dropped`);
    }
    const ledger = await admin.query(
      "select count(*)::int as count from pricing.schema_migrations",
    );
    assert.equal(ledger.rows[0].count, 0);

    assert.equal(await rollbackLastPricingMigration(admin), null);
    assert.deepEqual((await runPricingMigrations(admin)).applied, ["0001", "0002"]);
    const recreated = await admin.query("select to_regclass('pricing.price_entries') as name");
    assert.equal(recreated.rows[0].name, "pricing.price_entries");

    assert.equal(await rollbackLastPricingMigration(admin), "0002");
    assert.equal(await rollbackLastPricingMigration(admin), "0001");
    assert.equal(await rollbackLastPricingMigration(admin), null);
  } finally {
    await admin.end();
  }
});

test("migrations: 0002 upgrades amounts to numeric preserving rows", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists pricing cascade");
    await runPricingMigrations(admin);
    assert.equal(await rollbackLastPricingMigration(admin), "0002");
    await admin.query(
      "insert into pricing.price_lists (company_id, id, name, active) values ('c', 'l', 'Lista', true)",
    );
    await admin.query(
      `insert into pricing.price_entries
         (company_id, id, list_id, sellable_id, amount_minor_units, currency_code,
          currency_scale, valid_from, origin)
       values ('c', 'e', 'l', 's', 10, 'UYU', 2, '2026-01-01T00:00:00Z', 'list')`,
    );

    assert.deepEqual((await runPricingMigrations(admin)).applied, ["0002"]);
    const amount = await admin.query(
      "select amount_minor_units::text as amount from pricing.price_entries where id = 'e'",
    );
    assert.equal(amount.rows[0].amount, "10");
  } finally {
    await admin.end();
  }
});

test("migrations: rollback without any applied migration returns null", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists pricing cascade");
    assert.equal(await rollbackLastPricingMigration(admin), null);
  } finally {
    await admin.end();
  }
});

test("migrations: changed or missing applied migration is rejected", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists pricing cascade");
    await runPricingMigrations(admin);
    await admin.query(
      "update pricing.schema_migrations set checksum = repeat('0', 64) where version = '0001'",
    );

    await assert.rejects(runPricingMigrations(admin), (error) => {
      assert.ok(error instanceof PricingPostgresError);
      assert.equal(error.name, "PricingMigrationError");
      assert.match(error.message, /migration 0001 changed after it was applied/);
      return true;
    });

    await admin.query("delete from pricing.schema_migrations");
    await admin.query(
      `insert into pricing.schema_migrations (version, name, checksum, applied_by)
       values ('9999', 'ghost', repeat('a', 64), 'test')`,
    );
    await assert.rejects(runPricingMigrations(admin), (error) => {
      assert.ok(error instanceof PricingPostgresError);
      assert.equal(error.name, "PricingMigrationError");
      assert.match(error.message, /migration 9999 is applied but missing from the repository/);
      return true;
    });
  } finally {
    await admin.end();
  }
});

test("migrations: two concurrent runners apply each migration once", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists pricing cascade");
    const results = await Promise.all([
      runPricingMigrations(admin, { appliedBy: "left" }),
      runPricingMigrations(admin, { appliedBy: "right" }),
    ]);

    assert.deepEqual(results.flatMap((result) => result.applied).toSorted(), ["0001", "0002"]);
    const ledger = await admin.query(
      "select version from pricing.schema_migrations order by version",
    );
    assert.deepEqual(
      ledger.rows.map((row) => row.version),
      ["0001", "0002"],
    );
  } finally {
    await admin.end();
  }
});
