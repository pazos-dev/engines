import test from "node:test";
import assert from "node:assert/strict";

import { QuoteCommands, QuoteQueries, SaleCommands, SaleQueries } from "@pazos-dev/billing-core";

import { appRole, withDatabase } from "./support/database.mjs";
import { databaseFor, scope } from "./support/configuration.mjs";
import { quoteDto, saleDto } from "./support/sales.mjs";

const NEW_TABLES = ["quotes", "quote_lines", "quote_revisions", "sales", "sale_lines"];

test("sales RLS: isolates companies, denies empty scope, rejects cross-tenant writes and FKs", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const db = databaseFor(app);
      const a = scope("company-a");
      const b = scope("company-b");

      await db.unitOfWork.run(a, async () => {
        await QuoteCommands.create(db.quoteWriter, quoteDto({ id: "shared", price: "10.00" }));
        await SaleCommands.create(db.saleWriter, saleDto({ id: "sale-shared", price: "10.00" }));
      });
      await db.unitOfWork.run(b, async () => {
        await QuoteCommands.create(db.quoteWriter, quoteDto({ id: "shared", price: "20.00" }));
        await QuoteCommands.create(db.quoteWriter, quoteDto({ id: "b-quote", price: "30.00" }));
        await SaleCommands.create(db.saleWriter, saleDto({ id: "sale-shared", price: "20.00" }));
      });

      const quoteA = await db.unitOfWork.run(a, () => QuoteQueries.get(db.quoteReader, "shared"));
      const quoteB = await db.unitOfWork.run(b, () => QuoteQueries.get(db.quoteReader, "shared"));
      assert.equal(quoteA.calculation.totals.total.toDecimal(), "10.00");
      assert.equal(quoteB.calculation.totals.total.toDecimal(), "20.00");
      const saleA = await db.unitOfWork.run(a, () => SaleQueries.get(db.saleReader, "sale-shared"));
      const saleB = await db.unitOfWork.run(b, () => SaleQueries.get(db.saleReader, "sale-shared"));
      assert.equal(saleA.calculation.totals.total.toDecimal(), "10.00");
      assert.equal(saleB.calculation.totals.total.toDecimal(), "20.00");

      const listA = await db.unitOfWork.run(a, () =>
        QuoteQueries.list(db.quoteReader, { limit: 10 }),
      );
      assert.deepEqual(
        listA.items.map((entry) => entry.id),
        ["shared"],
      );
      const listB = await db.unitOfWork.run(b, () =>
        QuoteQueries.list(db.quoteReader, { limit: 10 }),
      );
      assert.deepEqual(
        listB.items.map((entry) => entry.id),
        ["b-quote", "shared"],
      );
      assert.equal(
        await db.unitOfWork.run(a, () => QuoteQueries.get(db.quoteReader, "b-quote")),
        null,
      );
      const salesA = await db.unitOfWork.run(a, () =>
        SaleQueries.list(db.saleReader, { limit: 10 }),
      );
      assert.deepEqual(
        salesA.items.map((entry) => entry.id),
        ["sale-shared"],
      );

      const probe = await app.connect();
      try {
        for (const table of NEW_TABLES) {
          const counted = await probe.query(`select count(*)::int as count from billing.${table}`);
          assert.equal(counted.rows[0].count, 0, `${table} without context`);
        }
        await assert.rejects(
          probe.query(
            `insert into billing.quotes
               (company_id, id, direction, status, revision, party_id, counterparty,
                currency_code, currency_scale, prices_include_taxes, rounding_mode,
                tax_timing, calculation)
             values ('company-a', 'no-scope', 'sale', 'draft', 1, 'p', '{}'::jsonb,
                     'UYU', 2, false, 'HALF_UP', 'per-line', '{}'::jsonb)`,
          ),
          (error) => error.code === "42501",
        );
      } finally {
        probe.release();
      }

      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.sales
                 (company_id, id, status, revision, party_id, counterparty, currency_code,
                  currency_scale, prices_include_taxes, rounding_mode, tax_timing, calculation)
               values ('company-b', 'cross-company', 'draft', 1, 'p', '{}'::jsonb,
                       'UYU', 2, false, 'HALF_UP', 'per-line', '{}'::jsonb)`,
            ),
          ),
        (error) => error.code === "42501",
      );

      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.quote_lines
                 (company_id, quote_id, line_id, position, kind, quantity, line_data)
               values ('company-a', 'b-quote', 'cross-line', 0, 'service', 1, '{}'::jsonb)`,
            ),
          ),
        (error) => error.code === "23503",
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.sales
                 (company_id, id, quote_id, status, revision, party_id, counterparty,
                  currency_code, currency_scale, prices_include_taxes, rounding_mode,
                  tax_timing, calculation)
               values ('company-a', 'cross-sale', 'b-quote', 'draft', 1, 'p', '{}'::jsonb,
                       'UYU', 2, false, 'HALF_UP', 'per-line', '{}'::jsonb)`,
            ),
          ),
        (error) => error.code === "23503",
      );

      await assert.rejects(
        () =>
          db.unitOfWork.run(a, async () => {
            await QuoteCommands.create(db.quoteWriter, quoteDto({ id: "rolled-back" }));
            throw new Error("rollback quote");
          }),
        /rollback quote/,
      );
      const afterRollback = await db.unitOfWork.run(b, () =>
        QuoteQueries.list(db.quoteReader, { limit: 10 }),
      );
      assert.deepEqual(
        afterRollback.items.map((entry) => entry.id),
        ["b-quote", "shared"],
      );
      const afterRollbackAgainA = await db.unitOfWork.run(a, () =>
        QuoteQueries.get(db.quoteReader, "rolled-back"),
      );
      assert.equal(afterRollbackAgainA, null);

      const role = await admin.query(
        "select rolsuper, rolbypassrls from pg_roles where rolname = $1",
        [appRole],
      );
      assert.equal(role.rows[0].rolsuper, false);
      assert.equal(role.rows[0].rolbypassrls, false);
      for (const table of NEW_TABLES) {
        const owner = await admin.query(
          "select tableowner from pg_tables where schemaname = 'billing' and tablename = $1",
          [table],
        );
        assert.notEqual(owner.rows[0].tableowner, appRole);
      }
    },
    { appOptions: { max: 1 } },
  );
});
