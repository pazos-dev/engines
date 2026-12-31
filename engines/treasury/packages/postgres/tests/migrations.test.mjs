import test from "node:test";
import assert from "node:assert/strict";

import {
  TreasuryMigrationError,
  loadTreasuryMigrations,
  rollbackLastTreasuryMigration,
  runTreasuryMigrations,
} from "../dist/index.js";
import { BUSINESS_TABLES, adminUrl, poolFor } from "./support/database.mjs";

const ALL_VERSIONS = ["0001", "0002"];

test("migrations: schema builds from zero with tables, constraints, view and forced RLS", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists treasury cascade");
    const result = await runTreasuryMigrations(admin);
    assert.deepEqual(result.applied, ALL_VERSIONS);

    for (const qualified of BUSINESS_TABLES) {
      const table = qualified.split(".")[1];
      const relation = await admin.query(`select to_regclass($1) as name`, [qualified]);
      assert.equal(relation.rows[0].name, qualified, `${qualified} exists`);

      const rls = await admin.query(
        `select c.relrowsecurity, c.relforcerowsecurity
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'treasury' and c.relname = $1`,
        [table],
      );
      assert.equal(rls.rows[0].relrowsecurity, true, `${table} RLS enabled`);
      assert.equal(rls.rows[0].relforcerowsecurity, true, `${table} RLS forced`);

      const policy = await admin.query(
        `select qual, with_check from pg_policies
          where schemaname = 'treasury' and tablename = $1 and policyname = 'tenant_isolation'`,
        [table],
      );
      assert.equal(policy.rows.length, 1, `${table} tenant_isolation policy`);
      assert.match(policy.rows[0].qual, /current_setting/);
      assert.match(policy.rows[0].qual, /app\.company_id/);
      assert.match(policy.rows[0].with_check, /current_setting/);
      assert.match(policy.rows[0].with_check, /app\.company_id/);
    }

    const view = await admin.query(
      `select c.reloptions::text as options
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'treasury' and c.relname = 'derived_balances' and c.relkind = 'v'`,
    );
    assert.equal(view.rows.length, 1);
    assert.match(view.rows[0].options, /security_invoker=true/);

    const fn = await admin.query(
      `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'treasury' and p.proname = 'derived_balance_minor'`,
    );
    assert.equal(fn.rows.length, 1);

    const role = await admin.query(
      "select rolsuper, rolbypassrls from pg_roles where rolname = 'erp_outbox_coordinator'",
    );
    assert.equal(role.rows.length, 1);
    assert.equal(role.rows[0].rolsuper, false);
    assert.equal(role.rows[0].rolbypassrls, false);

    const coordinatorPolicy = await admin.query(
      `select roles::text as roles from pg_policies
        where schemaname = 'treasury' and tablename = 'outbox_message'
          and policyname = 'outbox_coordinator'`,
    );
    assert.equal(coordinatorPolicy.rows.length, 1);
    assert.match(coordinatorPolicy.rows[0].roles, /erp_outbox_coordinator/);

    const delivery = await admin.query("select to_regclass('treasury.outbox_delivery') as name");
    assert.equal(delivery.rows[0].name, "treasury.outbox_delivery");
    const deliveryPolicies = await admin.query(
      `select policyname from pg_policies
        where schemaname = 'treasury' and tablename = 'outbox_delivery'
        order by policyname`,
    );
    assert.deepEqual(
      deliveryPolicies.rows.map((row) => row.policyname),
      ["outbox_coordinator", "tenant_isolation"],
    );
    const deliveryCoordinator = await admin.query(
      `select roles::text as roles from pg_policies
        where schemaname = 'treasury' and tablename = 'outbox_delivery'
          and policyname = 'outbox_coordinator'`,
    );
    assert.match(deliveryCoordinator.rows[0].roles, /erp_outbox_coordinator/);
    const deliveryConstraints = await admin.query(
      `select contype, pg_get_constraintdef(oid) as definition
         from pg_constraint where conrelid = 'treasury.outbox_delivery'::regclass`,
    );
    assert.ok(
      deliveryConstraints.rows.some(
        (row) =>
          row.contype === "f" &&
          row.definition.includes(
            "FOREIGN KEY (company_id, producer, message_id) REFERENCES treasury.outbox_message(company_id, producer, id)",
          ),
      ),
    );
    assert.ok(
      deliveryConstraints.rows.some(
        (row) => row.contype === "c" && row.definition.includes("attempts >= 0"),
      ),
    );
    const deliveryClaimIndex = await admin.query(
      `select indexname from pg_indexes
        where schemaname = 'treasury' and tablename = 'outbox_delivery'
          and indexname = 'outbox_delivery_claim_idx'`,
    );
    assert.equal(deliveryClaimIndex.rows.length, 1);
    const deliveryGrants = await admin.query(
      `select has_table_privilege('erp_outbox_coordinator', 'treasury.outbox_delivery', 'SELECT') as can_select,
              has_table_privilege('erp_outbox_coordinator', 'treasury.outbox_delivery', 'INSERT') as can_insert,
              has_table_privilege('erp_outbox_coordinator', 'treasury.outbox_delivery', 'UPDATE') as can_update,
              has_table_privilege('erp_outbox_coordinator', 'treasury.outbox_delivery', 'DELETE') as can_delete`,
    );
    assert.deepEqual(deliveryGrants.rows[0], {
      can_select: true,
      can_insert: true,
      can_update: true,
      can_delete: false,
    });

    const idempotencyPk = await admin.query(
      `select a.attname from pg_index i
         join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
        where i.indrelid = 'treasury.idempotency_keys'::regclass and i.indisprimary
        order by array_position(i.indkey, a.attnum)`,
    );
    assert.deepEqual(
      idempotencyPk.rows.map((row) => row.attname),
      ["company_id", "scope", "operation", "key"],
    );

    const allocationColumns = await admin.query(
      `select column_name from information_schema.columns
        where table_schema = 'treasury' and table_name = 'allocations'`,
    );
    const allocationColumnNames = allocationColumns.rows.map((row) => row.column_name);
    for (const column of ["obligation_amount_minor", "obligation_direction", "idempotency_key"]) {
      assert.ok(allocationColumnNames.includes(column), `allocations.${column} exists`);
    }
    assert.equal(allocationColumnNames.includes("obligation_outstanding_minor"), false);

    const allocationConstraints = await admin.query(
      `select contype, pg_get_constraintdef(oid) as definition
         from pg_constraint where conrelid = 'treasury.allocations'::regclass`,
    );
    assert.ok(
      allocationConstraints.rows.some(
        (row) =>
          row.contype === "f" &&
          row.definition.includes(
            "FOREIGN KEY (company_id, payment_id) REFERENCES treasury.payments(company_id, id)",
          ),
      ),
    );
    assert.ok(
      allocationConstraints.rows.some(
        (row) =>
          row.contype === "f" &&
          row.definition.includes(
            "FOREIGN KEY (company_id, receipt_id) REFERENCES treasury.receipts(company_id, id)",
          ),
      ),
    );
    assert.ok(
      allocationConstraints.rows.some(
        (row) => row.contype === "c" && row.definition.includes("amount_minor > 0"),
      ),
    );
    assert.ok(
      allocationConstraints.rows.some(
        (row) =>
          row.contype === "c" &&
          row.definition.includes("obligation_amount_minor") &&
          row.definition.includes("applied_amount_minor <="),
      ),
    );
    assert.ok(
      allocationConstraints.rows.some(
        (row) =>
          row.contype === "c" &&
          row.definition.includes("obligation_direction") &&
          row.definition.includes("receivable") &&
          row.definition.includes("payable"),
      ),
    );
    assert.ok(
      allocationConstraints.rows.some(
        (row) => row.contype === "u" && row.definition.includes("(company_id, idempotency_key)"),
      ),
    );

    const movementTriggers = await admin.query(
      `select c.relname as table_name, t.tgname as trigger_name
         from pg_trigger t
         join pg_class c on c.oid = t.tgrelid
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'treasury' and not t.tgisinternal
          and t.tgname in ('payments_enforce_account', 'receipts_enforce_account')
        order by c.relname`,
    );
    assert.deepEqual(movementTriggers.rows, [
      { table_name: "payments", trigger_name: "payments_enforce_account" },
      { table_name: "receipts", trigger_name: "receipts_enforce_account" },
    ]);
    const movementAccountFunction = await admin.query(
      `select count(*)::int as count from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'treasury' and p.proname = 'enforce_movement_account'`,
    );
    assert.equal(movementAccountFunction.rows[0].count, 1);

    const outboxConstraints = await admin.query(
      `select contype, pg_get_constraintdef(oid) as definition
         from pg_constraint where conrelid = 'treasury.outbox_message'::regclass`,
    );
    assert.ok(
      outboxConstraints.rows.some(
        (row) =>
          row.contype === "u" && row.definition.includes("(company_id, topic, idempotency_key)"),
      ),
    );
    assert.ok(
      outboxConstraints.rows.some(
        (row) => row.contype === "c" && row.definition.includes("payloadVersion"),
      ),
    );

    // No existe tabla de saldo: el saldo derivado solo vive en la vista.
    const balanceTables = await admin.query(
      `select tablename from pg_tables
        where schemaname = 'treasury' and tablename like '%balance%'`,
    );
    assert.deepEqual(balanceTables.rows, []);

    const files = loadTreasuryMigrations();
    assert.deepEqual(
      files.map((file) => [file.version, file.name, file.down !== null]),
      [
        ["0001", "init", true],
        ["0002", "derived_balance_view", true],
      ],
    );
  } finally {
    await admin.end();
  }
});

test("migrations: down reverts cleanly and up recreates schema and view", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists treasury cascade");
    await runTreasuryMigrations(admin);

    assert.equal(await rollbackLastTreasuryMigration(admin), "0002");
    let view = await admin.query("select to_regclass('treasury.derived_balances') as name");
    assert.equal(view.rows[0].name, null);
    let fn = await admin.query(
      "select count(*)::int as count from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'treasury' and p.proname = 'derived_balance_minor'",
    );
    assert.equal(fn.rows[0].count, 0);

    assert.equal(await rollbackLastTreasuryMigration(admin), "0001");
    for (const qualified of BUSINESS_TABLES) {
      const relation = await admin.query("select to_regclass($1) as name", [qualified]);
      assert.equal(relation.rows[0].name, null, `${qualified} was dropped`);
    }
    const movementAccountFunction = await admin.query(
      `select count(*)::int as count from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'treasury' and p.proname = 'enforce_movement_account'`,
    );
    assert.equal(movementAccountFunction.rows[0].count, 0);
    const ledger = await admin.query(
      "select count(*)::int as count from treasury.schema_migrations",
    );
    assert.equal(ledger.rows[0].count, 0);
    assert.equal(await rollbackLastTreasuryMigration(admin), null);

    assert.deepEqual((await runTreasuryMigrations(admin)).applied, ALL_VERSIONS);
    view = await admin.query("select to_regclass('treasury.derived_balances') as name");
    assert.equal(view.rows[0].name, "treasury.derived_balances");
    fn = await admin.query(
      "select count(*)::int as count from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'treasury' and p.proname = 'derived_balance_minor'",
    );
    assert.equal(fn.rows[0].count, 1);
  } finally {
    await admin.end();
  }
});

test("migrations: rerun is idempotent, checksum and missing versions are rejected", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists treasury cascade");
    await runTreasuryMigrations(admin);
    const before = await admin.query(
      "select version, applied_at from treasury.schema_migrations order by version",
    );
    assert.deepEqual((await runTreasuryMigrations(admin)).applied, []);
    const after = await admin.query(
      "select version, applied_at from treasury.schema_migrations order by version",
    );
    assert.deepEqual(after.rows, before.rows);

    await admin.query(
      "update treasury.schema_migrations set checksum = repeat('0', 64) where version = '0001'",
    );
    await assert.rejects(runTreasuryMigrations(admin), (error) => {
      assert.ok(error instanceof TreasuryMigrationError);
      assert.equal(error.code, "MIGRATION_CHECKSUM_MISMATCH");
      assert.match(error.message, /0001/);
      return true;
    });

    await admin.query("delete from treasury.schema_migrations");
    await admin.query(
      `insert into treasury.schema_migrations (version, name, checksum, applied_by)
       values ('9999', 'ghost', repeat('a', 64), 'test')`,
    );
    await assert.rejects(runTreasuryMigrations(admin), (error) => {
      assert.ok(error instanceof TreasuryMigrationError);
      assert.equal(error.code, "MIGRATION_MISSING");
      assert.match(error.message, /9999/);
      return true;
    });
  } finally {
    await admin.end();
  }
});

test("migrations: two concurrent runners apply the versions once", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists treasury cascade");
    const results = await Promise.all([
      runTreasuryMigrations(admin, { appliedBy: "left" }),
      runTreasuryMigrations(admin, { appliedBy: "right" }),
    ]);
    assert.deepEqual(results.flatMap((result) => result.applied).toSorted(), ALL_VERSIONS);
    const ledger = await admin.query(
      "select version from treasury.schema_migrations order by version",
    );
    assert.deepEqual(
      ledger.rows.map((row) => row.version),
      ALL_VERSIONS,
    );
  } finally {
    await admin.end();
  }
});
