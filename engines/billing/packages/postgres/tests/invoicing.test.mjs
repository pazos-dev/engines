import test from "node:test";
import assert from "node:assert/strict";

import {
  DocumentSeriesCommands,
  DocumentSeriesQueries,
  InvoiceCommands,
  InvoiceError,
  InvoiceQueries,
} from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import {
  confirmedPurchase,
  confirmedSale,
  consume,
  createDraft,
  invoiceDraft,
  registerSeries,
} from "./support/invoicing.mjs";
import { dec } from "./support/sales.mjs";

test("invoicing postgres: drafts, series, updates, keyset queries and supplier voucher uniqueness", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await confirmedSale(db, a, "sale-1", { quantity: dec("3") });
    await confirmedSale(db, a, "sale-2", { partyId: "party-2", quantity: dec("2") });
    await confirmedPurchase(db, a, "purchase-1", { partyId: "supplier-1" });
    await confirmedPurchase(db, a, "purchase-2", { partyId: "supplier-2" });
    await registerSeries(db, a, {
      id: "series-1",
      seriesCode: "A",
      rangeFrom: 1,
      rangeTo: 2,
    });

    const first = await createDraft(
      db,
      a,
      invoiceDraft({
        id: "inv-1",
        seriesId: "series-1",
        issuerSnapshot: { taxId: "RUT-1", name: "Issuer SA", meta: { branch: "01" } },
        quantity: dec("1"),
      }),
    );
    assert.equal(first.id, "inv-1");
    assert.equal(first.status, "draft");
    assert.equal(first.revision, 1);
    assert.equal(first.seriesId, "series-1");
    assert.equal(first.issuerSnapshot.meta.branch, "01");
    assert.equal(Object.isFrozen(first.issuerSnapshot), true);
    assert.equal(Object.isFrozen(first.issuerSnapshot.meta), true);

    const updated = await db.unitOfWork.run(a, () =>
      InvoiceCommands.updateDraft(
        db.invoiceReader,
        db.invoiceWriter,
        db.saleReader,
        db.purchaseReader,
        db.documentSeriesReader,
        db.sourceUsageStore,
        {
          invoiceId: "inv-1",
          expectedRevision: 1,
          ...invoiceDraft({
            id: "inv-1",
            seriesId: "series-1",
            issuerSnapshot: { taxId: "RUT-1", name: "Issuer SA" },
            quantity: dec("1.5"),
          }),
        },
      ),
    );
    assert.equal(updated.revision, 2);
    assert.equal(updated.lines[0].quantity.toDecimal(), "1.5");
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          InvoiceCommands.updateDraft(
            db.invoiceReader,
            db.invoiceWriter,
            db.saleReader,
            db.purchaseReader,
            db.documentSeriesReader,
            db.sourceUsageStore,
            {
              invoiceId: "inv-1",
              expectedRevision: 1,
              ...invoiceDraft({ id: "inv-1", quantity: dec("1") }),
            },
          ),
        ),
      (error) => error instanceof InvoiceError && error.name === "InvoiceRevisionConflictError",
    );

    await consume(db, a, [
      { sourceType: "sale", sourceId: "sale-1", sourceLineId: "l1", quantity: dec("1") },
    ]);
    await assert.rejects(
      () => createDraft(db, a, invoiceDraft({ id: "inv-over", quantity: dec("2.5") })),
      (error) =>
        error instanceof InvoiceError && error.name === "InvoiceSourceQuantityExceededError",
    );
    const second = await createDraft(
      db,
      a,
      invoiceDraft({
        id: "inv-2",
        sourceType: "sale",
        sourceId: "sale-2",
        counterparty: { partyId: "party-2", name: "Party 2" },
        quantity: dec("2"),
      }),
    );
    assert.equal(second.lines[0].quantity.toDecimal(), "2");
    assert.equal(
      (
        await db.unitOfWork.run(a, () => InvoiceQueries.get(db.invoiceReader, "inv-1"))
      ).lines[0].quantity.toDecimal(),
      "1.5",
    );

    const voucher = { typeCode: "CFE", series: "A", number: "000123" };
    const purchaseA = await createDraft(
      db,
      a,
      invoiceDraft({
        id: "p-inv-1",
        direction: "purchase",
        supplierVoucher: voucher,
      }),
    );
    assert.equal(purchaseA.supplierVoucher.typeCode, "CFE");
    await assert.rejects(
      () =>
        createDraft(
          db,
          a,
          invoiceDraft({
            id: "p-inv-duplicate",
            direction: "purchase",
            supplierVoucher: voucher,
          }),
        ),
      (error) => error instanceof InvoiceError && error.name === "DuplicateSupplierVoucherError",
    );
    const otherSupplier = await createDraft(
      db,
      a,
      invoiceDraft({
        id: "p-inv-other-supplier",
        direction: "purchase",
        sourceId: "purchase-2",
        counterparty: { partyId: "supplier-2", name: "Supplier 2" },
        supplierVoucher: voucher,
      }),
    );
    assert.equal(otherSupplier.id, "p-inv-other-supplier");
    const voucherRows = await admin.query(
      `select count(*)::int as count from billing.invoices where supplier_voucher is not null`,
    );
    assert.equal(voucherRows.rows[0].count, 2);

    const page = await db.unitOfWork.run(a, () =>
      InvoiceQueries.list(db.invoiceReader, { limit: 2 }),
    );
    assert.deepEqual(
      page.items.map((entry) => entry.id),
      ["inv-1", "inv-2"],
    );
    assert.equal(page.nextCursor, "inv-2");
    const nextPage = await db.unitOfWork.run(a, () =>
      InvoiceQueries.list(db.invoiceReader, { limit: 3, after: page.nextCursor }),
    );
    assert.deepEqual(
      nextPage.items.map((entry) => entry.id),
      ["p-inv-1", "p-inv-other-supplier"],
    );
    assert.equal(nextPage.nextCursor, null);
    const filtered = await db.unitOfWork.run(a, () =>
      InvoiceQueries.list(db.invoiceReader, {
        limit: 10,
        direction: "purchase",
        partyId: "supplier-2",
      }),
    );
    assert.deepEqual(
      filtered.items.map((entry) => entry.id),
      ["p-inv-other-supplier"],
    );
    assert.equal(
      await db.unitOfWork.run(a, () => InvoiceQueries.get(db.invoiceReader, "missing")),
      null,
    );

    const seriesNumber = await db.unitOfWork.run(a, () =>
      DocumentSeriesCommands.assignNextNumber(db.documentSeriesNumbering, "series-1"),
    );
    assert.equal(seriesNumber, 1);
    const series = await db.unitOfWork.run(a, () =>
      DocumentSeriesQueries.get(db.documentSeriesReader, "series-1"),
    );
    assert.equal(series.rangeFrom, 1);
    assert.equal(series.rangeTo, 2);
  });
});
