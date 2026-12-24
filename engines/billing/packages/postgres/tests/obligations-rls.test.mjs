import test from "node:test";
import assert from "node:assert/strict";

import { ObligationQueries } from "@pazos-dev/billing-core";

import { appRole, withDatabase } from "./support/database.mjs";
import { databaseFor, scope } from "./support/configuration.mjs";
import {
  confirmedSale,
  createDraft,
  invoiceDraft,
  issueInvoice,
  registerSeries,
} from "./support/invoicing.mjs";
import { dec } from "./support/sales.mjs";

const NEW_TABLES = ["payment_obligations"];

test("obligations RLS: isolates tenants, denies empty scope, rejects cross-tenant writes, FKs and mutations", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const db = databaseFor(app);
      const a = scope("company-a");
      const b = scope("company-b");
      await confirmedSale(db, a, "sale-shared", { price: "10.00", quantity: dec("1") });
      await confirmedSale(db, b, "sale-shared", { price: "20.00" });
      await confirmedSale(db, b, "sale-b-only", { partyId: "party-b" });
      await registerSeries(db, a, { id: "series-a", seriesCode: "A" });
      await registerSeries(db, b, { id: "series-b", seriesCode: "B" });
      await createDraft(
        db,
        a,
        invoiceDraft({ id: "inv-shared", sourceId: "sale-shared", quantity: dec("1") }),
      );
      await createDraft(
        db,
        b,
        invoiceDraft({ id: "inv-shared", sourceId: "sale-shared", quantity: dec("1") }),
      );
      await createDraft(
        db,
        b,
        invoiceDraft({
          id: "b-only",
          sourceId: "sale-b-only",
          counterparty: { partyId: "party-b", name: "B" },
          quantity: dec("1"),
        }),
      );
      await issueInvoice(db, a, "inv-shared", {
        idempotencyKey: "a-issue",
        paymentPlan: {
          installments: [{ dueDate: "2026-04-01" }, { dueDate: "2026-05-01" }],
        },
      });
      await issueInvoice(db, b, "inv-shared", {
        idempotencyKey: "b-issue",
        paymentPlan: { dueDate: "2026-04-01" },
      });
      await issueInvoice(db, b, "b-only", {
        idempotencyKey: "b-only-issue",
        paymentPlan: { dueDate: "2026-05-01" },
      });

      const obligationsA = await db.unitOfWork.run(a, () =>
        ObligationQueries.listByInvoice(db.obligationReader, "inv-shared"),
      );
      const obligationsB = await db.unitOfWork.run(b, () =>
        ObligationQueries.listByInvoice(db.obligationReader, "inv-shared"),
      );
      assert.equal(obligationsA.length, 2);
      assert.equal(obligationsB.length, 1);
      assert.equal(obligationsA[0].partyId, "party-1");
      assert.equal(obligationsB[0].partyId, "party-1");
      assert.notEqual(
        obligationsA.reduce((sum, entry) => sum + entry.amount.minorUnits, 0n),
        obligationsB[0].amount.minorUnits,
      );
      const foreignObligations = await db.unitOfWork.run(a, () =>
        ObligationQueries.listByInvoice(db.obligationReader, "b-only"),
      );
      assert.equal(foreignObligations.length, 0);
      const pageB = await db.unitOfWork.run(b, () =>
        ObligationQueries.list(db.obligationReader, { limit: 10 }),
      );
      assert.deepEqual(
        pageB.items.map((entry) => entry.id),
        ["b-only#1", "inv-shared#1"],
      );
      const firstPageA = await db.unitOfWork.run(a, () =>
        ObligationQueries.list(db.obligationReader, { limit: 1, invoiceId: "inv-shared" }),
      );
      assert.deepEqual(
        firstPageA.items.map((entry) => entry.id),
        ["inv-shared#1"],
      );
      assert.equal(firstPageA.nextCursor, "inv-shared#1");
      const secondPageA = await db.unitOfWork.run(a, () =>
        ObligationQueries.list(db.obligationReader, {
          limit: 1,
          after: firstPageA.nextCursor,
          invoiceId: "inv-shared",
        }),
      );
      assert.deepEqual(
        secondPageA.items.map((entry) => entry.id),
        ["inv-shared#2"],
      );
      assert.equal(secondPageA.nextCursor, null);

      const probe = await app.connect();
      try {
        for (const table of NEW_TABLES) {
          const counted = await probe.query(`select count(*)::int as count from billing.${table}`);
          assert.equal(counted.rows[0].count, 0, `${table} without context`);
        }
        await assert.rejects(
          probe.query(
            `insert into billing.payment_obligations
               (company_id, id, invoice_id, direction, party_id, currency_code, currency_scale,
                amount_minor, due_date, kind, sequence)
             values ('company-a', 'inv-shared#9', 'inv-shared', 'receivable', 'party-1',
                     'UYU', 2, 100, '2026-04-01', 'invoice', 9)`,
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
              `insert into billing.payment_obligations
                 (company_id, id, invoice_id, direction, party_id, currency_code, currency_scale,
                  amount_minor, due_date, kind, sequence)
               values ('company-b', 'b-only#9', 'b-only', 'receivable', 'party-b',
                       'UYU', 2, 100, '2026-04-01', 'invoice', 9)`,
            ),
          ),
        (error) => error.code === "42501",
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.payment_obligations
                 (company_id, id, invoice_id, direction, party_id, currency_code, currency_scale,
                  amount_minor, due_date, kind, sequence)
               values ('company-a', 'b-only#9', 'b-only', 'receivable', 'party-b',
                       'UYU', 2, 100, '2026-04-01', 'invoice', 9)`,
            ),
          ),
        (error) => error.code === "23503",
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.payment_obligations
                 (company_id, id, invoice_id, direction, party_id, currency_code, currency_scale,
                  amount_minor, due_date, kind, sequence)
               values ('company-a', 'inv-shared#8', 'inv-shared', 'receivable', 'party-1',
                       'UYU', 2, 0, '2026-04-01', 'invoice', 8)`,
            ),
          ),
        (error) => error.code === "23514",
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.payment_obligations
                 (company_id, id, invoice_id, direction, party_id, currency_code, currency_scale,
                  amount_minor, due_date, kind, sequence)
               values ('company-a', 'inv-shared#8', 'inv-shared', 'invalid', 'party-1',
                       'UYU', 2, 100, '2026-04-01', 'invoice', 8)`,
            ),
          ),
        (error) => error.code === "23514",
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `update billing.payment_obligations set amount_minor = 999
                where company_id = 'company-a' and id = 'inv-shared#1'`,
            ),
          ),
        (error) => error.code === "23514",
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `delete from billing.payment_obligations
                where company_id = 'company-a' and id = 'inv-shared#1'`,
            ),
          ),
        (error) => error.code === "23514",
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `update billing.invoices set counterparty = '{}'::jsonb
                where company_id = 'company-a' and id = 'inv-shared'`,
            ),
          ),
        (error) => error.code === "23514",
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.invoice_lines
                 (company_id, invoice_id, line_id, position, kind, quantity, line_data)
               values ('company-a', 'inv-shared', 'late', 0, 'service', 1, '{}'::jsonb)`,
            ),
          ),
        (error) => error.code === "23514",
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              "delete from billing.invoices where company_id = 'company-a' and id = 'inv-shared'",
            ),
          ),
        (error) => error.code === "23514",
      );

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
    { appOptions: { max: 4 } },
  );
});
