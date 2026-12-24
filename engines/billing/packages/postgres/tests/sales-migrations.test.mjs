import test from "node:test";
import assert from "node:assert/strict";

import { runBillingMigrations } from "../dist/index.js";
import { adminUrl, poolFor } from "./support/database.mjs";

const SALES_TABLES = ["quotes", "quote_lines", "quote_revisions", "sales", "sale_lines"];

test("sales migrations: 0003 creates constrained sales tables with partial unique and RLS", async () => {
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
        where schemaname = 'billing' and indexname = 'sales_quote_unique'`,
    );
    assert.equal(quoteUnique.rows.length, 1);
    assert.match(quoteUnique.rows[0].indexdef, /UNIQUE INDEX/);
    assert.match(quoteUnique.rows[0].indexdef, /company_id, quote_id/);
    assert.match(quoteUnique.rows[0].indexdef, /WHERE \(quote_id IS NOT NULL\)/);

    const salesFks = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint where conrelid = 'billing.sales'::regclass and contype = 'f'`,
    );
    assert.ok(
      salesFks.rows.some((row) =>
        row.definition.includes(
          "FOREIGN KEY (company_id, quote_id) REFERENCES billing.quotes(company_id, id)",
        ),
      ),
    );
    for (const [table, parent] of [
      ["quote_lines", "quotes"],
      ["quote_revisions", "quotes"],
      ["sale_lines", "sales"],
    ]) {
      const fks = await admin.query(
        `select pg_get_constraintdef(oid) as definition
           from pg_constraint where conrelid = $1::regclass and contype = 'f'`,
        [`billing.${table}`],
      );
      assert.ok(
        fks.rows.some((row) =>
          row.definition.includes(`REFERENCES billing.${parent}(company_id, id)`),
        ),
        `${table} composite FK to ${parent}`,
      );
    }
    for (const table of SALES_TABLES) {
      const pk = await admin.query(
        `select a.attname from pg_index i
           join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
          where i.indrelid = $1::regclass and i.indisprimary
          order by array_position(i.indkey, a.attnum)`,
        [`billing.${table}`],
      );
      assert.equal(pk.rows[0].attname, "company_id", `${table} PK starts with company_id`);
    }
    for (const table of SALES_TABLES) {
      const rls = await admin.query(
        `select c.relrowsecurity, c.relforcerowsecurity
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'billing' and c.relname = $1`,
        [table],
      );
      assert.equal(rls.rows[0].relrowsecurity, true, `${table} RLS enabled`);
      assert.equal(rls.rows[0].relforcerowsecurity, true, `${table} RLS forced`);
    }
  } finally {
    await admin.end();
  }
});
