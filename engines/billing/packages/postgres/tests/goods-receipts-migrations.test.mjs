import test from "node:test";
import assert from "node:assert/strict";

import {
  loadBillingMigrations,
  rollbackLastBillingMigration,
  runBillingMigrations,
} from "../dist/index.js";
import { adminUrl, poolFor } from "./support/database.mjs";

const GOODS_RECEIPT_TABLES = [
  "goods_receipts",
  "goods_receipt_lines",
  "purchase_line_receipt_totals",
];

test("goods receipts migrations: 0008 creates constrained receipts and RLS, and rolls back", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists billing cascade");
    const applied = await runBillingMigrations(admin);
    assert.deepEqual(applied.applied, [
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
    const files = loadBillingMigrations();
    assert.equal(files[7].version, "0008");
    assert.equal(files[7].down !== null, true);

    for (const table of GOODS_RECEIPT_TABLES) {
      const pk = await admin.query(
        `select a.attname from pg_index i
           join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
          where i.indrelid = $1::regclass and i.indisprimary
          order by array_position(i.indkey, a.attnum)`,
        [`billing.${table}`],
      );
      assert.equal(pk.rows[0].attname, "company_id", `${table} PK starts with company_id`);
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
      assert.match(policy.rows[0].with_check, /current_setting/);
    }

    const receiptFks = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint where conrelid = 'billing.goods_receipts'::regclass and contype = 'f'`,
    );
    assert.ok(
      receiptFks.rows.some((row) =>
        row.definition.includes(
          "FOREIGN KEY (company_id, purchase_id) REFERENCES billing.purchases(company_id, id)",
        ),
      ),
    );
    assert.ok(
      receiptFks.rows.some((row) =>
        row.definition.includes(
          "FOREIGN KEY (company_id, invoice_id) REFERENCES billing.invoices(company_id, id)",
        ),
      ),
    );
    const lineFks = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint where conrelid = 'billing.goods_receipt_lines'::regclass and contype = 'f'`,
    );
    assert.ok(
      lineFks.rows.some((row) =>
        row.definition.includes(
          "FOREIGN KEY (company_id, receipt_id, purchase_id) REFERENCES billing.goods_receipts(company_id, id, purchase_id)",
        ),
      ),
    );
    assert.ok(
      lineFks.rows.some((row) =>
        row.definition.includes(
          "FOREIGN KEY (company_id, purchase_id, purchase_line_id) REFERENCES billing.purchase_lines(company_id, purchase_id, line_id)",
        ),
      ),
    );
    const lineChecks = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint where conrelid = 'billing.goods_receipt_lines'::regclass and contype = 'c'`,
    );
    assert.ok(lineChecks.rows.some((row) => /quantity >/.test(row.definition)));
    assert.ok(lineChecks.rows.some((row) => /trunc\(quantity\)/.test(row.definition)));
    assert.ok(lineChecks.rows.some((row) => /warehouse_id/.test(row.definition)));
    assert.ok(lineChecks.rows.some((row) => /lots/.test(row.definition)));
    const totalFks = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint where conrelid = 'billing.purchase_line_receipt_totals'::regclass and contype = 'f'`,
    );
    assert.ok(
      totalFks.rows.some((row) =>
        row.definition.includes(
          "FOREIGN KEY (company_id, purchase_id, purchase_line_id) REFERENCES billing.purchase_lines(company_id, purchase_id, line_id)",
        ),
      ),
    );

    assert.equal(await rollbackLastBillingMigration(admin), "0012");
    assert.equal(await rollbackLastBillingMigration(admin), "0011");
    assert.equal(await rollbackLastBillingMigration(admin), "0010");
    assert.equal(await rollbackLastBillingMigration(admin), "0009");
    assert.equal(await rollbackLastBillingMigration(admin), "0008");
    for (const table of GOODS_RECEIPT_TABLES) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, null, `${table} dropped`);
    }
    assert.deepEqual((await runBillingMigrations(admin)).applied, [
      "0008",
      "0009",
      "0010",
      "0011",
      "0012",
    ]);
    for (const table of GOODS_RECEIPT_TABLES) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, `billing.${table}`);
    }
  } finally {
    await admin.end();
  }
});
