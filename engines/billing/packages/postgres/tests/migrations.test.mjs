import test from "node:test";
import assert from "node:assert/strict";

import {
  BillingMigrationError,
  loadBillingMigrations,
  rollbackLastBillingMigration,
  runBillingMigrations,
} from "../dist/index.js";
import { adminUrl, poolFor } from "./support/database.mjs";

const BUSINESS_TABLES = [
  "accounting_mapping",
  "accounting_mapping_accounts",
  "posting_jobs",
  "posting_job_lines",
  "idempotency_keys",
  "inbox_message",
  "outbox_delivery",
  "outbox_message",
  "quotes",
  "quote_lines",
  "quote_revisions",
  "sales",
  "sale_lines",
  "purchases",
  "purchase_lines",
  "document_series",
  "invoices",
  "invoice_lines",
  "invoice_line_sources",
  "source_line_usage",
  "payment_obligations",
  "deliveries",
  "delivery_lines",
  "sale_line_delivery_totals",
  "goods_receipts",
  "goods_receipt_lines",
  "purchase_line_receipt_totals",
  "returns",
  "return_lines",
  "sale_line_return_totals",
  "purchase_line_return_totals",
  "notes",
  "note_lines",
  "invoice_line_credit_totals",
  "fiscal_operations",
  "fiscal_settings",
];
const SALES_TABLES = ["quotes", "quote_lines", "quote_revisions", "sales", "sale_lines"];
const PURCHASE_TABLES = ["purchases", "purchase_lines"];

test("migrations: builds the billing schema from zero and is idempotent", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists billing cascade");

    assert.deepEqual((await runBillingMigrations(admin, { appliedBy: "migration-test" })).applied, [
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
    assert.deepEqual(
      (await runBillingMigrations(admin, { appliedBy: "migration-test" })).applied,
      [],
    );

    const ledger = await admin.query(
      "select version, name, checksum, applied_by from billing.schema_migrations order by version",
    );
    assert.deepEqual(
      ledger.rows.map((row) => [row.version, row.name, row.applied_by]),
      [
        ["0001", "init", "migration-test"],
        ["0002", "configuration", "migration-test"],
        ["0003", "quotes_sales", "migration-test"],
        ["0004", "purchases", "migration-test"],
        ["0005", "invoices_series", "migration-test"],
        ["0006", "invoice_issuance_obligations", "migration-test"],
        ["0007", "fulfillment", "migration-test"],
        ["0008", "goods_receipts", "migration-test"],
        ["0009", "returns_notes", "migration-test"],
        ["0010", "posting_jobs", "migration-test"],
        ["0011", "fiscal_operations", "migration-test"],
        ["0012", "warranty_facts", "migration-test"],
      ],
    );
    ledger.rows.forEach((row) => assert.match(row.checksum, /^[0-9a-f]{64}$/));

    const tables = await admin.query(
      `select table_name from information_schema.tables
       where table_schema = 'billing' order by table_name`,
    );
    assert.deepEqual(
      tables.rows.map((row) => row.table_name),
      [
        "accounting_mapping",
        "accounting_mapping_accounts",
        "deliveries",
        "delivery_lines",
        "document_series",
        "fiscal_operations",
        "fiscal_settings",
        "goods_receipt_lines",
        "goods_receipts",
        "idempotency_keys",
        "inbox_message",
        "invoice_line_credit_totals",
        "invoice_line_sources",
        "invoice_lines",
        "invoices",
        "note_lines",
        "notes",
        "outbox_delivery",
        "outbox_message",
        "payment_obligations",
        "posting_job_lines",
        "posting_jobs",
        "purchase_line_receipt_totals",
        "purchase_line_return_totals",
        "purchase_lines",
        "purchases",
        "quote_lines",
        "quote_revisions",
        "quotes",
        "return_lines",
        "returns",
        "rounding_policies",
        "sale_line_delivery_totals",
        "sale_line_return_totals",
        "sale_lines",
        "sales",
        "schema_migrations",
        "source_line_usage",
        "tax_definitions",
      ],
    );

    for (const table of BUSINESS_TABLES) {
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
      assert.equal(policy.rows.length, 1, `${table} tenant_isolation policy`);
      assert.match(policy.rows[0].qual, /current_setting/);
      assert.match(policy.rows[0].qual, /app\.company_id/);
      assert.match(policy.rows[0].with_check, /current_setting/);
      assert.match(policy.rows[0].with_check, /app\.company_id/);
    }

    const role = await admin.query(
      "select rolsuper, rolbypassrls from pg_roles where rolname = 'erp_outbox_coordinator'",
    );
    assert.equal(role.rows.length, 1);
    assert.equal(role.rows[0].rolsuper, false);
    assert.equal(role.rows[0].rolbypassrls, false);

    for (const table of ["outbox_message", "outbox_delivery"]) {
      const policy = await admin.query(
        `select roles::text as roles, qual, with_check from pg_policies
          where schemaname = 'billing' and tablename = $1
            and policyname = 'outbox_coordinator'`,
        [table],
      );
      assert.equal(policy.rows.length, 1, `${table} coordinator policy`);
      assert.match(policy.rows[0].roles, /erp_outbox_coordinator/);
      assert.match(policy.rows[0].qual, /true/);
      assert.match(policy.rows[0].with_check, /true/);
    }

    const idempotencyPk = await admin.query(
      `select a.attname from pg_index i
         join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
        where i.indrelid = 'billing.idempotency_keys'::regclass and i.indisprimary
        order by array_position(i.indkey, a.attnum)`,
    );
    assert.deepEqual(
      idempotencyPk.rows.map((row) => row.attname),
      ["company_id", "scope", "operation", "key"],
    );

    const outboxMessageConstraints = await admin.query(
      `select contype, pg_get_constraintdef(oid) as definition
         from pg_constraint where conrelid = 'billing.outbox_message'::regclass`,
    );
    assert.ok(
      outboxMessageConstraints.rows.some(
        (row) => row.contype === "p" && row.definition.includes("(company_id, producer, id)"),
      ),
    );
    assert.ok(
      outboxMessageConstraints.rows.some(
        (row) =>
          row.contype === "u" && row.definition.includes("(company_id, topic, idempotency_key)"),
      ),
    );
    assert.ok(
      outboxMessageConstraints.rows.some(
        (row) => row.contype === "c" && row.definition.includes("payloadVersion"),
      ),
    );

    const outboxDeliveryConstraints = await admin.query(
      `select contype, pg_get_constraintdef(oid) as definition
         from pg_constraint where conrelid = 'billing.outbox_delivery'::regclass`,
    );
    assert.ok(
      outboxDeliveryConstraints.rows.some(
        (row) =>
          row.contype === "f" &&
          row.definition.includes(
            "FOREIGN KEY (company_id, producer, message_id) REFERENCES billing.outbox_message(company_id, producer, id)",
          ),
      ),
    );
    assert.ok(
      outboxDeliveryConstraints.rows.some(
        (row) =>
          row.contype === "p" &&
          row.definition.includes("(company_id, producer, message_id, consumer)"),
      ),
    );

    const inboxPk = await admin.query(
      `select a.attname from pg_index i
         join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
        where i.indrelid = 'billing.inbox_message'::regclass and i.indisprimary
        order by array_position(i.indkey, a.attnum)`,
    );
    assert.deepEqual(
      inboxPk.rows.map((row) => row.attname),
      ["company_id", "producer", "consumer", "message_id"],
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
    assert.equal(files[0].down !== null, true);
    assert.equal(files[1].down !== null, true);
    assert.equal(files[2].down !== null, true);
    assert.equal(files[3].down !== null, true);
    assert.equal(files[4].down !== null, true);
    assert.equal(files[5].down !== null, true);
    assert.equal(files[6].down !== null, true);
    assert.equal(files[7].down !== null, true);
    assert.equal(files[8].down !== null, true);
    assert.equal(files[9].version, "0010");
    assert.equal(files[9].down !== null, true);
    assert.equal(files[10].version, "0011");
    assert.equal(files[10].down !== null, true);
    assert.equal(files[11].version, "0012");
    assert.equal(files[11].down !== null, true);
  } finally {
    await admin.end();
  }
});

test("migrations: down reverts cleanly and up recreates the schema", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists billing cascade");
    await runBillingMigrations(admin);

    assert.equal(await rollbackLastBillingMigration(admin), "0012");
    assert.equal(await rollbackLastBillingMigration(admin), "0011");
    for (const table of ["fiscal_operations", "fiscal_settings"]) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, null, `${table} was dropped`);
    }
    assert.equal(await rollbackLastBillingMigration(admin), "0010");
    for (const table of [
      "accounting_mapping",
      "accounting_mapping_accounts",
      "posting_jobs",
      "posting_job_lines",
    ]) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, null, `${table} was dropped`);
    }
    assert.equal(await rollbackLastBillingMigration(admin), "0009");
    for (const table of [
      "returns",
      "return_lines",
      "sale_line_return_totals",
      "purchase_line_return_totals",
      "notes",
      "note_lines",
      "invoice_line_credit_totals",
    ]) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, null, `${table} was dropped`);
    }
    assert.equal(await rollbackLastBillingMigration(admin), "0008");
    for (const table of ["goods_receipts", "goods_receipt_lines", "purchase_line_receipt_totals"]) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, null, `${table} was dropped`);
    }
    assert.equal(await rollbackLastBillingMigration(admin), "0007");
    for (const table of ["deliveries", "delivery_lines", "sale_line_delivery_totals"]) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, null, `${table} was dropped`);
    }
    assert.equal(await rollbackLastBillingMigration(admin), "0006");
    assert.equal(await rollbackLastBillingMigration(admin), "0005");
    assert.equal(await rollbackLastBillingMigration(admin), "0004");
    for (const table of PURCHASE_TABLES) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, null, `${table} was dropped`);
    }
    assert.equal(await rollbackLastBillingMigration(admin), "0003");
    for (const table of SALES_TABLES) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, null, `${table} was dropped`);
    }
    assert.equal(await rollbackLastBillingMigration(admin), "0002");
    for (const table of ["tax_definitions", "rounding_policies"]) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, null, `${table} was dropped`);
    }
    assert.equal(await rollbackLastBillingMigration(admin), "0001");
    for (const table of BUSINESS_TABLES) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, null, `${table} was dropped`);
    }
    const ledger = await admin.query(
      "select count(*)::int as count from billing.schema_migrations",
    );
    assert.equal(ledger.rows[0].count, 0);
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
    for (const table of [...BUSINESS_TABLES, "tax_definitions", "rounding_policies"]) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, `billing.${table}`);
    }
  } finally {
    await admin.end();
  }
});

test("migrations: checksum mismatch and missing applied versions are rejected", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists billing cascade");
    await runBillingMigrations(admin);
    await admin.query(
      "update billing.schema_migrations set checksum = repeat('0', 64) where version = '0001'",
    );

    await assert.rejects(runBillingMigrations(admin), (error) => {
      assert.ok(error instanceof BillingMigrationError);
      assert.equal(error.code, "MIGRATION_CHECKSUM_MISMATCH");
      assert.match(error.message, /0001/);
      return true;
    });

    await admin.query("delete from billing.schema_migrations");
    await admin.query(
      `insert into billing.schema_migrations (version, name, checksum, applied_by)
       values ('9999', 'ghost', repeat('a', 64), 'test')`,
    );
    await assert.rejects(runBillingMigrations(admin), (error) => {
      assert.ok(error instanceof BillingMigrationError);
      assert.equal(error.code, "MIGRATION_MISSING");
      assert.match(error.message, /9999/);
      return true;
    });
  } finally {
    await admin.end();
  }
});

test("migrations: two concurrent runners apply the migration once", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists billing cascade");
    const results = await Promise.all([
      runBillingMigrations(admin, { appliedBy: "left" }),
      runBillingMigrations(admin, { appliedBy: "right" }),
    ]);

    assert.deepEqual(results.flatMap((result) => result.applied).toSorted(), [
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
    const ledger = await admin.query(
      "select version from billing.schema_migrations order by version",
    );
    assert.deepEqual(
      ledger.rows.map((row) => row.version),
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
  } finally {
    await admin.end();
  }
});
