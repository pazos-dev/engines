import test from "node:test";
import assert from "node:assert/strict";

import { InvoiceQueries, DocumentSeriesQueries } from "@pazos-dev/billing-core";

import { appRole, withDatabase } from "./support/database.mjs";
import { databaseFor, scope } from "./support/configuration.mjs";
import {
  confirmedPurchase,
  confirmedSale,
  createDraft,
  invoiceDraft,
  registerSeries,
} from "./support/invoicing.mjs";
import { dec } from "./support/sales.mjs";

const NEW_TABLES = [
  "document_series",
  "invoices",
  "invoice_lines",
  "invoice_line_sources",
  "source_line_usage",
];

test("invoicing RLS: isolates tenants, denies empty scope, rejects cross-tenant writes and FKs", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const db = databaseFor(app);
      const a = scope("company-a");
      const b = scope("company-b");

      await confirmedSale(db, a, "sale-shared");
      await confirmedSale(db, b, "sale-shared");
      await confirmedPurchase(db, a, "purchase-1", { partyId: "supplier-1" });
      await confirmedPurchase(db, b, "purchase-1", { partyId: "supplier-1" });
      await registerSeries(db, a, { id: "series-shared", seriesCode: "A" });
      await registerSeries(db, b, { id: "series-shared", seriesCode: "A" });
      await registerSeries(db, b, { id: "series-b", seriesCode: "B" });

      const voucher = { typeCode: "CFE", series: "A", number: "0001" };
      await createDraft(
        db,
        a,
        invoiceDraft({
          id: "inv-shared",
          seriesId: "series-shared",
          sourceId: "sale-shared",
        }),
      );
      await createDraft(
        db,
        b,
        invoiceDraft({
          id: "inv-shared",
          seriesId: "series-shared",
          sourceId: "sale-shared",
        }),
      );
      await createDraft(
        db,
        a,
        invoiceDraft({
          id: "purchase-inv-a",
          direction: "purchase",
          supplierVoucher: voucher,
        }),
      );
      await createDraft(
        db,
        b,
        invoiceDraft({
          id: "purchase-inv-b",
          direction: "purchase",
          supplierVoucher: voucher,
        }),
      );
      await createDraft(
        db,
        b,
        invoiceDraft({
          id: "b-only-invoice",
          lines: [
            {
              lineId: "b-line",
              sources: [
                {
                  sourceType: "sale",
                  sourceId: "sale-shared",
                  sourceLineId: "l1",
                  quantity: dec("1"),
                },
              ],
            },
          ],
        }),
      );

      const invA = await db.unitOfWork.run(a, () =>
        InvoiceQueries.get(db.invoiceReader, "inv-shared"),
      );
      const invB = await db.unitOfWork.run(b, () =>
        InvoiceQueries.get(db.invoiceReader, "inv-shared"),
      );
      assert.equal(invA.lines[0].sources[0].sourceId, "sale-shared");
      assert.equal(invA.lines[0].net.toDecimal(), invB.lines[0].net.toDecimal());
      assert.equal(invA.totals.total.toDecimal(), invB.totals.total.toDecimal());

      const listA = await db.unitOfWork.run(a, () =>
        InvoiceQueries.list(db.invoiceReader, { limit: 10 }),
      );
      assert.deepEqual(
        listA.items.map((entry) => entry.id),
        ["inv-shared", "purchase-inv-a"],
      );
      const listB = await db.unitOfWork.run(b, () =>
        InvoiceQueries.list(db.invoiceReader, { limit: 10 }),
      );
      assert.deepEqual(
        listB.items.map((entry) => entry.id),
        ["b-only-invoice", "inv-shared", "purchase-inv-b"],
      );
      assert.equal(
        await db.unitOfWork.run(a, () => InvoiceQueries.get(db.invoiceReader, "purchase-inv-b")),
        null,
      );

      const seriesA = await db.unitOfWork.run(a, () =>
        DocumentSeriesQueries.list(db.documentSeriesReader),
      );
      assert.deepEqual(
        seriesA.map((entry) => entry.id),
        ["series-shared"],
      );
      assert.equal(
        await db.unitOfWork.run(a, () =>
          DocumentSeriesQueries.get(db.documentSeriesReader, "series-b"),
        ),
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
            `insert into billing.document_series
               (company_id, id, document_type, series_code, numbering, range_from, range_to,
                next_number, active)
             values ('company-a', 'no-scope', 'sale-invoice', 'Z', 'internal', 1, 10, 1, true)`,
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
              `insert into billing.document_series
                 (company_id, id, document_type, series_code, numbering, range_from, range_to,
                  next_number, active)
               values ('company-b', 'cross-series', 'sale-invoice', 'Z', 'internal', 1, 10, 1, true)`,
            ),
          ),
        (error) => error.code === "42501",
      );

      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.invoices
                 (company_id, id, direction, status, revision, party_id, counterparty,
                  currency_code, currency_scale, prices_include_taxes, issuer_snapshot, series_id)
               values ('company-a', 'cross-fk', 'sale', 'draft', 1, 'party-1', '{}'::jsonb,
                       'UYU', 2, false, '{}'::jsonb, 'series-b')`,
            ),
          ),
        (error) => error.code === "23503",
      );

      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.invoice_lines
                 (company_id, invoice_id, line_id, position, kind, quantity, line_data)
               values ('company-a', 'b-only-invoice', 'cross-line', 0, 'service', 1, '{}'::jsonb)`,
            ),
          ),
        (error) => error.code === "23503",
      );

      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.invoice_line_sources
                 (company_id, invoice_id, invoice_line_id, source_type, source_id,
                  source_line_id, quantity, allocation)
               values ('company-a', 'inv-shared', 'missing-line', 'sale', 'sale-shared', 'l1',
                       1, '{}'::jsonb)`,
            ),
          ),
        (error) => error.code === "23503",
      );

      await assert.rejects(
        () =>
          db.unitOfWork.run(a, async () => {
            await createDraft(db, a, invoiceDraft({ id: "rolled-back", sourceId: "sale-shared" }));
            throw new Error("rollback invoice");
          }),
        /rollback invoice/,
      );
      const afterRollback = await db.unitOfWork.run(b, () =>
        InvoiceQueries.get(db.invoiceReader, "rolled-back"),
      );
      assert.equal(afterRollback, null);
      const invAAfter = await db.unitOfWork.run(a, () =>
        InvoiceQueries.get(db.invoiceReader, "inv-shared"),
      );
      assert.equal(invAAfter.id, "inv-shared");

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
