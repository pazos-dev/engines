import test from "node:test";
import assert from "node:assert/strict";

import {
  DocumentSeriesCommands,
  DocumentSeriesError,
  DocumentSeriesQueries,
  InvoiceError,
  InvoiceQueries,
} from "../../dist/index.js";
import { createFakeInvoicing } from "../support/invoice-fakes.mjs";
import { createFakePurchases } from "../support/purchase-fakes.mjs";
import { createFakeSales } from "../support/sales-fakes.mjs";
import {
  assertDomainError,
  confirmedSale,
  createDraft,
  draftDto,
} from "../support/invoicing-app.mjs";

test("invoice queries and series commands: keyset pagination, filters and internal numbering", async () => {
  const sales = createFakeSales();
  const purchases = createFakePurchases();
  const invoicing = createFakeInvoicing();
  await confirmedSale(sales, "sale-1");
  await confirmedSale(sales, "sale-2", { partyId: "party-2" });

  const registered = await DocumentSeriesCommands.register(invoicing.documentSeriesWriter, {
    id: "series-1",
    documentType: "sale-invoice",
    seriesCode: "A",
    numbering: "internal",
    rangeFrom: 1,
    rangeTo: 2,
  });
  assert.equal(registered.active, true);
  assert.equal(registered.rangeTo, 2);
  assert.equal(
    (await DocumentSeriesQueries.get(invoicing.documentSeriesReader, "series-1")).seriesCode,
    "A",
  );
  assert.equal((await DocumentSeriesQueries.list(invoicing.documentSeriesReader)).length, 1);
  await assert.rejects(
    () =>
      DocumentSeriesCommands.register(invoicing.documentSeriesWriter, {
        id: "series-1",
        documentType: "sale-invoice",
        seriesCode: "B",
        numbering: "internal",
      }),
    (error) => assertDomainError(error, "DocumentSeriesAlreadyExistsError", DocumentSeriesError),
  );
  await assert.rejects(
    () =>
      DocumentSeriesCommands.register(invoicing.documentSeriesWriter, {
        id: "series-2",
        documentType: "sale-invoice",
        seriesCode: "A",
        numbering: "internal",
      }),
    (error) => assertDomainError(error, "DocumentSeriesCodeTakenError", DocumentSeriesError),
  );

  await DocumentSeriesCommands.register(invoicing.documentSeriesWriter, {
    id: "series-purchase",
    documentType: "purchase-invoice",
    seriesCode: "P",
    numbering: "external",
  });
  await assert.rejects(
    () =>
      DocumentSeriesCommands.assignNextNumber(invoicing.documentSeriesNumbering, "series-purchase"),
    (error) =>
      assertDomainError(error, "ExternalDocumentSeriesNumberingError", DocumentSeriesError),
  );
  const invoiceSeries = await createDraft(
    invoicing,
    sales,
    purchases,
    draftDto({ id: "inv-series", seriesId: "series-1" }),
  );
  assert.equal(invoiceSeries.seriesId, "series-1");
  await assert.rejects(
    () =>
      createDraft(
        invoicing,
        sales,
        purchases,
        draftDto({ id: "inv-series-bad", seriesId: "series-purchase" }),
      ),
    (error) => assertDomainError(error, "DocumentSeriesTypeMismatchError", DocumentSeriesError),
  );

  const deactivated = await DocumentSeriesCommands.setActive(
    invoicing.documentSeriesReader,
    invoicing.documentSeriesWriter,
    { seriesId: "series-1", active: false },
  );
  assert.equal(deactivated.active, false);
  await assert.rejects(
    () => DocumentSeriesCommands.assignNextNumber(invoicing.documentSeriesNumbering, "series-1"),
    (error) => assertDomainError(error, "DocumentSeriesInactiveError", DocumentSeriesError),
  );
  await DocumentSeriesCommands.setActive(
    invoicing.documentSeriesReader,
    invoicing.documentSeriesWriter,
    { seriesId: "series-1", active: true },
  );
  assert.equal(
    await DocumentSeriesCommands.assignNextNumber(invoicing.documentSeriesNumbering, "series-1"),
    1,
  );
  assert.equal(
    await DocumentSeriesCommands.assignNextNumber(invoicing.documentSeriesNumbering, "series-1"),
    2,
  );
  await assert.rejects(
    () => DocumentSeriesCommands.assignNextNumber(invoicing.documentSeriesNumbering, "series-1"),
    (error) => assertDomainError(error, "DocumentSeriesExhaustedError", DocumentSeriesError),
  );

  await createDraft(invoicing, sales, purchases, draftDto({ id: "inv-a" }));
  await createDraft(invoicing, sales, purchases, draftDto({ id: "inv-b" }));
  await createDraft(
    invoicing,
    sales,
    purchases,
    draftDto({ id: "inv-c", sourceId: "sale-2", counterparty: { partyId: "party-2", name: "B" } }),
  );
  const page = await InvoiceQueries.list(invoicing.invoiceReader, { limit: 2 });
  assert.deepEqual(
    page.items.map((entry) => entry.id),
    ["inv-a", "inv-b"],
  );
  assert.equal(page.nextCursor, "inv-b");
  const next = await InvoiceQueries.list(invoicing.invoiceReader, {
    limit: 2,
    after: page.nextCursor,
  });
  assert.deepEqual(
    next.items.map((entry) => entry.id),
    ["inv-c", "inv-series"],
  );
  assert.equal(next.nextCursor, null);
  const filtered = await InvoiceQueries.list(invoicing.invoiceReader, {
    limit: 10,
    partyId: "party-2",
    direction: "sale",
    status: "draft",
  });
  assert.deepEqual(
    filtered.items.map((entry) => entry.id),
    ["inv-c"],
  );
  assert.equal(await InvoiceQueries.get(invoicing.invoiceReader, "missing"), null);
  assert.equal((await InvoiceQueries.get(invoicing.invoiceReader, "inv-a")).id, "inv-a");
  await assert.rejects(
    () =>
      InvoiceQueries.list(invoicing.invoiceReader, {
        limit: 10,
        status: "cancelled",
      }),
    (error) => assertDomainError(error, "InvalidInvoiceFilterError", InvoiceError),
  );
});
