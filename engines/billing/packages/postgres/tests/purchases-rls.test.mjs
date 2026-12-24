import test from "node:test";
import assert from "node:assert/strict";

import { PurchaseCommands, PurchaseQueries, QuoteCommands } from "@pazos-dev/billing-core";

import { appRole, withDatabase } from "./support/database.mjs";
import { databaseFor, scope } from "./support/configuration.mjs";
import { purchaseDto, purchaseQuoteDto } from "./support/purchases.mjs";

const NEW_TABLES = ["purchases", "purchase_lines"];

test("purchases RLS: isolates companies, denies empty scope, rejects cross-tenant writes and FKs", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const db = databaseFor(app);
      const a = scope("company-a");
      const b = scope("company-b");

      await db.unitOfWork.run(a, () => {
        return PurchaseCommands.create(
          db.purchaseWriter,
          purchaseDto({ id: "shared", price: "10.00" }),
        );
      });
      await db.unitOfWork.run(b, async () => {
        await PurchaseCommands.create(
          db.purchaseWriter,
          purchaseDto({ id: "shared", price: "20.00" }),
        );
        await PurchaseCommands.create(
          db.purchaseWriter,
          purchaseDto({ id: "b-purchase", price: "30.00" }),
        );
        await QuoteCommands.create(db.quoteWriter, purchaseQuoteDto({ id: "b-quote" }));
      });

      const purchaseA = await db.unitOfWork.run(a, () =>
        PurchaseQueries.get(db.purchaseReader, "shared"),
      );
      const purchaseB = await db.unitOfWork.run(b, () =>
        PurchaseQueries.get(db.purchaseReader, "shared"),
      );
      assert.equal(purchaseA.calculation.totals.total.toDecimal(), "10.00");
      assert.equal(purchaseB.calculation.totals.total.toDecimal(), "20.00");
      const listA = await db.unitOfWork.run(a, () =>
        PurchaseQueries.list(db.purchaseReader, { limit: 10 }),
      );
      assert.deepEqual(
        listA.items.map((entry) => entry.id),
        ["shared"],
      );
      const listB = await db.unitOfWork.run(b, () =>
        PurchaseQueries.list(db.purchaseReader, { limit: 10 }),
      );
      assert.deepEqual(
        listB.items.map((entry) => entry.id),
        ["b-purchase", "shared"],
      );
      assert.equal(
        await db.unitOfWork.run(a, () => PurchaseQueries.get(db.purchaseReader, "b-purchase")),
        null,
      );

      const probe = await app.connect();
      try {
        for (const table of NEW_TABLES) {
          const counted = await probe.query(`select count(*)::int as count from billing.${table}`);
          assert.equal(counted.rows[0].count, 0, `${table} without context`);
        }
        await assert.rejects(
          probe.query(
            `insert into billing.purchases
               (company_id, id, status, revision, party_id, counterparty, currency_code,
                currency_scale, prices_include_taxes, rounding_mode, tax_timing,
                cost_components, calculation, cost_breakdown)
             values ('company-a', 'no-scope', 'draft', 1, 'p', '{}'::jsonb,
                     'UYU', 2, false, 'HALF_UP', 'per-line', '[]'::jsonb, '{}'::jsonb, '{}'::jsonb)`,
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
              `insert into billing.purchases
                 (company_id, id, status, revision, party_id, counterparty, currency_code,
                  currency_scale, prices_include_taxes, rounding_mode, tax_timing,
                  cost_components, calculation, cost_breakdown)
               values ('company-b', 'cross-company', 'draft', 1, 'p', '{}'::jsonb,
                       'UYU', 2, false, 'HALF_UP', 'per-line', '[]'::jsonb, '{}'::jsonb, '{}'::jsonb)`,
            ),
          ),
        (error) => error.code === "42501",
      );

      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.purchase_lines
                 (company_id, purchase_id, line_id, position, kind, quantity, line_data)
               values ('company-a', 'b-purchase', 'cross-line', 0, 'product', 1, '{}'::jsonb)`,
            ),
          ),
        (error) => error.code === "23503",
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.purchases
                 (company_id, id, quote_id, status, revision, party_id, counterparty, currency_code,
                  currency_scale, prices_include_taxes, rounding_mode, tax_timing,
                  cost_components, calculation, cost_breakdown)
               values ('company-a', 'cross-purchase', 'b-quote', 'draft', 1, 'p', '{}'::jsonb,
                       'UYU', 2, false, 'HALF_UP', 'per-line', '[]'::jsonb, '{}'::jsonb, '{}'::jsonb)`,
            ),
          ),
        (error) => error.code === "23503",
      );

      await assert.rejects(
        () =>
          db.unitOfWork.run(a, async () => {
            await PurchaseCommands.create(db.purchaseWriter, purchaseDto({ id: "rolled-back" }));
            throw new Error("rollback purchase");
          }),
        /rollback purchase/,
      );
      const afterRollback = await db.unitOfWork.run(b, () =>
        PurchaseQueries.list(db.purchaseReader, { limit: 10 }),
      );
      assert.deepEqual(
        afterRollback.items.map((entry) => entry.id),
        ["b-purchase", "shared"],
      );
      const afterRollbackA = await db.unitOfWork.run(a, () =>
        PurchaseQueries.get(db.purchaseReader, "rolled-back"),
      );
      assert.equal(afterRollbackA, null);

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
