import test from "node:test";
import assert from "node:assert/strict";

import {
  ValuationMigrationError,
  loadValuationMigrations,
  rollbackLastValuationMigration,
  runValuationMigrations,
} from "../dist/index.js";
import { adminUrl, poolFor, withCompanyClient } from "./support/database.mjs";

const BUSINESS_TABLES = [
  "method_configs",
  "settings",
  "weighted_average_states",
  "cost_entries",
  "cost_layers",
  "cost_of_sale_records",
  "cost_of_sale_layer_consumptions",
  "cost_adjustments",
  "cost_outflow_records",
  "cost_outflow_consumptions",
  "cost_transfer_records",
  "cost_transfer_consumptions",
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
      ["0001", "0002", "0003", "0004"],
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
        ["0003", "adjustment_source", true],
        ["0004", "outflows_transfers", true],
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
        ["0003", "adjustment_source", "migration-test"],
        ["0004", "outflows_transfers", "migration-test"],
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

    const adjustmentColumns = await admin.query(
      `select column_name, data_type, is_nullable from information_schema.columns
        where table_schema = 'valuation' and table_name = 'cost_adjustments'
          and column_name in ('source_kind', 'source_reference_id')
        order by column_name`,
    );
    assert.deepEqual(
      adjustmentColumns.rows.map((row) => [row.column_name, row.data_type, row.is_nullable]),
      [
        ["source_kind", "text", "NO"],
        ["source_reference_id", "text", "NO"],
      ],
    );
    const adjustmentSourceKey = await admin.query(
      `select contype from pg_constraint
        where conrelid = 'valuation.cost_adjustments'::regclass
          and conname = 'cost_adjustments_source_key'`,
    );
    assert.equal(adjustmentSourceKey.rows[0]?.contype, "u");

    for (const [table, column, type] of [
      ["cost_outflow_records", "quantity", "text"],
      ["cost_outflow_records", "cost_minor_units", "bigint"],
      ["cost_outflow_records", "occurred_at", "timestamp with time zone"],
      ["cost_transfer_records", "quantity", "text"],
      ["cost_transfer_records", "cost_minor_units", "bigint"],
      ["cost_transfer_records", "occurred_at", "timestamp with time zone"],
      ["cost_outflow_consumptions", "quantity", "text"],
      ["cost_transfer_consumptions", "cost_minor_units", "bigint"],
    ]) {
      const columnInfo = await admin.query(
        `select data_type from information_schema.columns
          where table_schema = 'valuation' and table_name = $1 and column_name = $2`,
        [table, column],
      );
      assert.equal(columnInfo.rows[0]?.data_type, type, `${table}.${column} type`);
    }

    for (const [table, constraint, type] of [
      ["cost_outflow_records", "cost_outflow_records_source_key", "u"],
      ["cost_transfer_records", "cost_transfer_records_source_key", "u"],
      ["cost_outflow_records", "cost_outflow_records_purpose_check", "c"],
      ["cost_outflow_records", "cost_outflow_records_method_check", "c"],
      ["cost_transfer_records", "cost_transfer_records_warehouses_check", "c"],
      ["cost_transfer_records", "cost_transfer_records_method_check", "c"],
      ["cost_outflow_consumptions", "cost_outflow_consumptions_record_fk", "f"],
      ["cost_transfer_consumptions", "cost_transfer_consumptions_record_fk", "f"],
    ]) {
      const found = await admin.query(
        `select contype from pg_constraint
          where conrelid = $1::regclass and conname = $2`,
        [`valuation.${table}`, constraint],
      );
      assert.equal(found.rows[0]?.contype, type, `${table} constraint ${constraint}`);
    }

    const removedEntryFk = await admin.query(
      `select conname from pg_constraint
        where conrelid = 'valuation.cost_layers'::regclass and conname = 'cost_layers_entry_fk'`,
    );
    assert.equal(removedEntryFk.rows.length, 0, "transfer chunks release cost_layers entry FK");

    for (const index of [
      "cost_outflow_records_period_idx",
      "cost_outflow_records_movement_idx",
      "cost_transfer_records_period_idx",
      "cost_transfer_records_origin_idx",
      "cost_transfer_records_destination_idx",
    ]) {
      const found = await admin.query(
        "select 1 from pg_indexes where schemaname = 'valuation' and indexname = $1",
        [index],
      );
      assert.equal(found.rows.length, 1, `${index} exists`);
    }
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
    assert.equal(await rollbackLastValuationMigration(admin), "0004");
    for (const table of [
      "cost_outflow_records",
      "cost_outflow_consumptions",
      "cost_transfer_records",
      "cost_transfer_consumptions",
    ]) {
      const dropped = await admin.query(`select to_regclass('valuation.${table}') as name`);
      assert.equal(dropped.rows[0].name, null, `${table} dropped by 0004 down`);
    }
    const restoredEntryFk = await admin.query(
      `select contype from pg_constraint
        where conrelid = 'valuation.cost_layers'::regclass and conname = 'cost_layers_entry_fk'`,
    );
    assert.equal(restoredEntryFk.rows[0]?.contype, "f");

    assert.equal(await rollbackLastValuationMigration(admin), "0003");
    const droppedAdjustmentColumns = await admin.query(
      `select column_name from information_schema.columns
        where table_schema = 'valuation' and table_name = 'cost_adjustments'
          and column_name in ('source_kind', 'source_reference_id')`,
    );
    assert.equal(droppedAdjustmentColumns.rows.length, 0);
    const keptAdjustments = await admin.query(
      "select to_regclass('valuation.cost_adjustments') as name",
    );
    assert.equal(keptAdjustments.rows[0].name, "valuation.cost_adjustments");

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

    assert.deepEqual((await runValuationMigrations(admin)).applied, [
      "0001",
      "0002",
      "0003",
      "0004",
    ]);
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
    assert.deepEqual(results.flatMap((result) => result.applied).toSorted(), [
      "0001",
      "0002",
      "0003",
      "0004",
    ]);
    const ledger = await admin.query(
      "select version from valuation.schema_migrations order by version",
    );
    assert.deepEqual(
      ledger.rows.map((row) => row.version),
      ["0001", "0002", "0003", "0004"],
    );
  } finally {
    await admin.end();
  }
});

test("migrations: 0003 backfills legacy adjustments across companies and enforces source constraints", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists valuation cascade");
    assert.deepEqual((await runValuationMigrations(admin)).applied, [
      "0001",
      "0002",
      "0003",
      "0004",
    ]);
    assert.equal(await rollbackLastValuationMigration(admin), "0004");
    assert.equal(await rollbackLastValuationMigration(admin), "0003");

    for (const [companyId, adjustmentId] of [
      ["company-legacy", "legacy-adjustment"],
      ["company-other", "other-adjustment"],
    ]) {
      await withCompanyClient(admin, companyId, async (client) => {
        await client.query(
          `insert into valuation.cost_adjustments
             (company_id, id, article_id, warehouse_id, target_entry_id, amount_minor_units,
              currency_code, currency_scale, reason, occurred_at, recorded_at)
           values ($1, $2, 'article-1', 'warehouse-1', null, 15000, 'USD', 2,
                   'Legacy adjustment', '2026-01-10T10:00:00.000Z',
                   '2026-01-11T10:00:00.000Z')`,
          [companyId, adjustmentId],
        );
      });
    }

    assert.deepEqual((await runValuationMigrations(admin)).applied, ["0003", "0004"]);

    for (const [companyId, adjustmentId] of [
      ["company-legacy", "legacy-adjustment"],
      ["company-other", "other-adjustment"],
    ]) {
      const backfilled = await withCompanyClient(admin, companyId, (client) =>
        client.query(
          `select source_kind, source_reference_id
             from valuation.cost_adjustments
            where company_id = $1 and id = $2`,
          [companyId, adjustmentId],
        ),
      );
      assert.equal(backfilled.rows.length, 1);
      assert.equal(backfilled.rows[0].source_kind, "manual");
      assert.equal(backfilled.rows[0].source_reference_id, adjustmentId);
    }

    const rls = await admin.query(
      `select c.relrowsecurity, c.relforcerowsecurity
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'valuation' and c.relname = 'cost_adjustments'`,
    );
    assert.equal(rls.rows[0].relrowsecurity, true);
    assert.equal(rls.rows[0].relforcerowsecurity, true);

    await withCompanyClient(admin, "company-legacy", async (client) => {
      await client.query("savepoint invalid_source_kind");
      await assert.rejects(
        client.query(
          `insert into valuation.cost_adjustments
             (company_id, id, article_id, warehouse_id, source_kind, source_reference_id,
              reason, amount_minor_units, currency_code, currency_scale, occurred_at, recorded_at)
           values ('company-legacy', 'bad-kind', 'article-1', 'warehouse-1', 'bogus', 'ref-kind',
                   'Bad kind', 100, 'USD', 2, '2026-01-10T00:00:00.000Z',
                   '2026-01-10T00:00:00.000Z')`,
        ),
        (error) => error.code === "23514",
      );
      await client.query("rollback to savepoint invalid_source_kind");

      await client.query("savepoint duplicate_source");
      await assert.rejects(
        client.query(
          `insert into valuation.cost_adjustments
             (company_id, id, article_id, warehouse_id, source_kind, source_reference_id,
              reason, amount_minor_units, currency_code, currency_scale, occurred_at, recorded_at)
           values ('company-legacy', 'duplicate-source', 'article-1', 'warehouse-1',
                   'manual', 'legacy-adjustment', 'Duplicate source', 100, 'USD', 2,
                   '2026-01-10T00:00:00.000Z', '2026-01-10T00:00:00.000Z')`,
        ),
        (error) => error.code === "23505",
      );
      await client.query("rollback to savepoint duplicate_source");
    });
  } finally {
    await admin.end();
  }
});
