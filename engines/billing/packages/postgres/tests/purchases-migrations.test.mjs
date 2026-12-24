import test from "node:test";
import assert from "node:assert/strict";

import { rollbackLastBillingMigration, runBillingMigrations } from "../dist/index.js";
import { adminUrl, poolFor } from "./support/database.mjs";

const PURCHASE_TABLES = ["purchases", "purchase_lines"];

test("purchases migrations: 0004 creates constrained purchase tables with partial unique and RLS", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists billing cascade");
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
    const quoteUnique = await admin.query(
      `select indexdef from pg_indexes
        where schemaname = 'billing' and indexname = 'purchases_quote_unique'`,
    );
    assert.equal(quoteUnique.rows.length, 1);
    assert.match(quoteUnique.rows[0].indexdef, /UNIQUE INDEX/);
    assert.match(quoteUnique.rows[0].indexdef, /company_id, quote_id/);
    assert.match(quoteUnique.rows[0].indexdef, /WHERE \(quote_id IS NOT NULL\)/);

    const purchaseFks = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint where conrelid = 'billing.purchases'::regclass and contype = 'f'`,
    );
    assert.ok(
      purchaseFks.rows.some((row) =>
        row.definition.includes(
          "FOREIGN KEY (company_id, quote_id) REFERENCES billing.quotes(company_id, id)",
        ),
      ),
    );
    const lineFks = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint where conrelid = 'billing.purchase_lines'::regclass and contype = 'f'`,
    );
    assert.ok(
      lineFks.rows.some((row) =>
        row.definition.includes(
          "FOREIGN KEY (company_id, purchase_id) REFERENCES billing.purchases(company_id, id)",
        ),
      ),
    );
    for (const table of PURCHASE_TABLES) {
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
    }

    assert.equal(await rollbackLastBillingMigration(admin), "0012");
    assert.equal(await rollbackLastBillingMigration(admin), "0011");
    assert.equal(await rollbackLastBillingMigration(admin), "0010");
    assert.equal(await rollbackLastBillingMigration(admin), "0009");
    assert.equal(await rollbackLastBillingMigration(admin), "0008");
    assert.equal(await rollbackLastBillingMigration(admin), "0007");
    assert.equal(await rollbackLastBillingMigration(admin), "0006");
    assert.equal(await rollbackLastBillingMigration(admin), "0005");
    assert.equal(await rollbackLastBillingMigration(admin), "0004");
    for (const table of PURCHASE_TABLES) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, null, `${table} was dropped`);
    }
    assert.deepEqual((await runBillingMigrations(admin)).applied, [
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
    for (const table of PURCHASE_TABLES) {
      const relation = await admin.query(`select to_regclass('billing.${table}') as name`);
      assert.equal(relation.rows[0].name, `billing.${table}`);
    }
  } finally {
    await admin.end();
  }
});
