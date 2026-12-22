import test from "node:test";
import assert from "node:assert/strict";

import { InvoiceCommands, InvoiceError, SaleCommands } from "../../dist/index.js";
import { createFakeInvoicing } from "../support/invoice-fakes.mjs";
import { createFakePurchases } from "../support/purchase-fakes.mjs";
import { createFakeSales } from "../support/sales-fakes.mjs";
import { dec } from "../support/fixtures.mjs";
import { saleDto } from "../support/sales-app-fixtures.mjs";
import {
  assertDomainError,
  confirmedSale,
  createDraft,
  draftDto,
} from "../support/invoicing-app.mjs";

test("invoice commands: drafts allocate sequentially, validate consumed capacity, and update by revision", async () => {
  const sales = createFakeSales();
  const purchases = createFakePurchases();
  const invoicing = createFakeInvoicing();
  await confirmedSale(sales, "sale-1");

  const draft = await createDraft(invoicing, sales, purchases, draftDto());
  assert.equal(draft.status, "draft");
  assert.equal(draft.revision, 1);
  assert.equal(draft.seriesId, null);
  assert.equal(draft.lines[0].quantity.toDecimal(), "1");
  assert.equal(draft.lines[0].sources.length, 1);
  assert.equal(draft.lines[0].sources[0].sourceId, "sale-1");
  assert.equal(invoicing.usages.size, 0, "draft creation does not consume capacity");

  const overlappingDraft = await createDraft(
    invoicing,
    sales,
    purchases,
    draftDto({ id: "inv-full", quantity: dec("3") }),
  );
  assert.equal(overlappingDraft.lines[0].quantity.toDecimal(), "3");

  const consumed = await InvoiceCommands.consumeSourceCapacity(
    sales.saleReader,
    purchases.purchaseReader,
    invoicing.usageStore,
    [{ sourceType: "sale", sourceId: "sale-1", sourceLineId: "l1", quantity: dec("1") }],
  );
  assert.equal(consumed.length, 1);
  assert.equal(consumed[0].quantity.toDecimal(), "1");
  assert.equal(invoicing.usages.size, 1);

  await assert.rejects(
    () =>
      createDraft(invoicing, sales, purchases, draftDto({ id: "inv-over", quantity: dec("2.5") })),
    (error) => assertDomainError(error, "InvoiceSourceQuantityExceededError", InvoiceError),
  );

  const second = await createDraft(
    invoicing,
    sales,
    purchases,
    draftDto({ id: "inv-2", quantity: dec("2") }),
  );
  const updated = await InvoiceCommands.updateDraft(
    invoicing.invoiceReader,
    invoicing.invoiceWriter,
    sales.saleReader,
    purchases.purchaseReader,
    invoicing.documentSeriesReader,
    invoicing.usageStore,
    {
      invoiceId: second.id,
      expectedRevision: 1,
      ...draftDto({ id: second.id, quantity: dec("1.5") }),
    },
  );
  assert.equal(updated.revision, 2);
  assert.equal(updated.lines[0].quantity.toDecimal(), "1.5");
  await assert.rejects(
    () =>
      InvoiceCommands.updateDraft(
        invoicing.invoiceReader,
        invoicing.invoiceWriter,
        sales.saleReader,
        purchases.purchaseReader,
        invoicing.documentSeriesReader,
        invoicing.usageStore,
        {
          invoiceId: second.id,
          expectedRevision: updated.revision,
          ...draftDto({ id: second.id, quantity: dec("2.5") }),
        },
      ),
    (error) => assertDomainError(error, "InvoiceSourceQuantityExceededError", InvoiceError),
  );
  await assert.rejects(
    () =>
      InvoiceCommands.updateDraft(
        invoicing.invoiceReader,
        invoicing.invoiceWriter,
        sales.saleReader,
        purchases.purchaseReader,
        invoicing.documentSeriesReader,
        invoicing.usageStore,
        {
          invoiceId: second.id,
          expectedRevision: 1,
          ...draftDto({ id: second.id, quantity: dec("1") }),
        },
      ),
    (error) => assertDomainError(error, "InvoiceRevisionConflictError", InvoiceError),
  );

  await assert.rejects(
    () =>
      InvoiceCommands.consumeSourceCapacity(
        sales.saleReader,
        purchases.purchaseReader,
        invoicing.usageStore,
        [{ sourceType: "sale", sourceId: "sale-1", sourceLineId: "l1", quantity: dec("2.01") }],
      ),
    (error) => assertDomainError(error, "InvoiceSourceQuantityExceededError", InvoiceError),
  );
  const rest = await InvoiceCommands.consumeSourceCapacity(
    sales.saleReader,
    purchases.purchaseReader,
    invoicing.usageStore,
    [{ sourceType: "sale", sourceId: "sale-1", sourceLineId: "l1", quantity: dec("2") }],
  );
  assert.equal(rest[0].quantity.toDecimal(), "2");
});

test("invoice commands: reject invalid source states, direction and missing source lines", async () => {
  const sales = createFakeSales();
  const purchases = createFakePurchases();
  const invoicing = createFakeInvoicing();
  await SaleCommands.create(sales.saleWriter, saleDto({ id: "sale-draft" }));
  const confirmed = await confirmedSale(sales, "sale-confirmed");
  const cancelled = await confirmedSale(sales, "sale-cancelled");
  const confirmedCancelled = await SaleCommands.cancel(sales.saleReader, sales.saleWriter, {
    saleId: cancelled.id,
    expectedRevision: cancelled.revision,
  });
  assert.equal(confirmedCancelled.status, "cancelled");

  await assert.rejects(
    () => createDraft(invoicing, sales, purchases, draftDto({ sourceId: "sale-draft" })),
    (error) => assertDomainError(error, "InvoiceSourceNotConfirmedError", InvoiceError),
  );
  await assert.rejects(
    () => createDraft(invoicing, sales, purchases, draftDto({ sourceId: "sale-cancelled" })),
    (error) => assertDomainError(error, "InvoiceSourceNotConfirmedError", InvoiceError),
  );
  await assert.rejects(
    () => createDraft(invoicing, sales, purchases, draftDto({ sourceId: "missing" })),
    (error) => assertDomainError(error, "InvoiceSourceNotFoundError", InvoiceError),
  );
  await assert.rejects(
    () =>
      createDraft(
        invoicing,
        sales,
        purchases,
        draftDto({ sourceId: confirmed.id, sourceLineId: "missing-line" }),
      ),
    (error) => assertDomainError(error, "InvoiceSourceLineNotFoundError", InvoiceError),
  );
  await assert.rejects(
    () =>
      createDraft(
        invoicing,
        sales,
        purchases,
        draftDto({ sourceType: "purchase", sourceId: confirmed.id }),
      ),
    (error) => assertDomainError(error, "InvoiceSourceDirectionMismatchError", InvoiceError),
  );
});
