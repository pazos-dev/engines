import test from "node:test";
import assert from "node:assert/strict";

import {
  DocumentSeries,
  DocumentSeriesError,
  InvoiceError,
  InvoiceLine,
  InvoiceLineSource,
  SourceUsageAllocator,
} from "../../dist/index.js";
import {
  allocatedLine,
  invoiceOf,
  lineSnapshotOf,
  sourceLineSnapshot,
  zeroUsage,
} from "../support/invoice-fixtures.mjs";

function assertDomainError(error, expectedName, ExpectedClass) {
  assert.ok(error instanceof ExpectedClass, `${expectedName}: wrong class ${error?.name}`);
  assert.equal(error.name, expectedName);
  return true;
}

test("invoice: drafts keep frozen issuer snapshot, optional series and optimistic revision", () => {
  const issuer = { taxId: "RUT-1", name: "Issuer SA", address: { city: "Montevideo" } };
  const invoice = invoiceOf({
    issuerSnapshot: issuer,
    seriesId: "series-1",
  });
  assert.equal(invoice.status, "draft");
  assert.equal(invoice.revision, 1);
  assert.equal(invoice.direction, "sale");
  assert.equal(invoice.seriesId, "series-1");
  assert.equal(invoice.issuerSnapshot.value.taxId, "RUT-1");
  assert.equal(Object.isFrozen(invoice.issuerSnapshot.value), true);
  assert.equal(Object.isFrozen(invoice.issuerSnapshot.value.address), true);
  assert.equal(Object.isFrozen(invoice), true);
  assert.equal(invoice.totals.total.toDecimal(), invoice.lines[0].total.toDecimal());

  const next = invoice.update(1, {
    counterparty: invoice.counterparty,
    currency: invoice.currency,
    pricesIncludeTaxes: invoice.pricesIncludeTaxes,
    issuerSnapshot: invoice.issuerSnapshot,
    seriesId: "series-2",
    supplierVoucher: null,
    lines: invoice.lines,
  });
  assert.equal(next.revision, 2);
  assert.equal(next.seriesId, "series-2");
  assert.equal(invoice.seriesId, "series-1");
  assert.throws(
    () =>
      next.update(1, {
        counterparty: invoice.counterparty,
        currency: invoice.currency,
        pricesIncludeTaxes: invoice.pricesIncludeTaxes,
        issuerSnapshot: invoice.issuerSnapshot,
        seriesId: null,
        supplierVoucher: null,
        lines: invoice.lines,
      }),
    (error) => assertDomainError(error, "InvoiceRevisionConflictError", InvoiceError),
  );
});

test("invoice: purchase requires a supplier voucher while sale rejects it", () => {
  const source = sourceLineSnapshot({ sourceType: "purchase", sourceId: "purchase-1" });
  const line = allocatedLine("il-1", [{ source }]);
  assert.throws(
    () => invoiceOf({ direction: "purchase", lines: [line] }),
    (error) => assertDomainError(error, "SupplierVoucherRequiredError", InvoiceError),
  );
  const purchase = invoiceOf({
    direction: "purchase",
    lines: [line],
    supplierVoucher: { typeCode: "CFE", series: "A", number: "000123" },
  });
  assert.equal(purchase.supplierVoucher.number, "000123");
  assert.equal(purchase.supplierVoucherIdentity().partyId, "party-1");
  assert.equal(purchase.supplierVoucherIdentity().typeCode, "CFE");
  assert.throws(
    () =>
      invoiceOf({
        direction: "sale",
        supplierVoucher: { typeCode: "CFE", series: "A", number: "000123" },
      }),
    (error) => assertDomainError(error, "UnexpectedSupplierVoucherError", InvoiceError),
  );
});

test("invoice line sources are N:M and reject source direction mismatches", () => {
  const first = sourceLineSnapshot({ sourceId: "sale-1", sourceLineId: "l1" });
  const second = sourceLineSnapshot({ sourceId: "sale-2", sourceLineId: "l7" });
  const line = new InvoiceLine({
    lineId: "il-merge",
    snapshot: lineSnapshotOf(first),
    sources: [
      new InvoiceLineSource(
        SourceUsageAllocator.allocate(first, zeroUsage(first), first.calculation.quantity),
      ),
      new InvoiceLineSource(
        SourceUsageAllocator.allocate(second, zeroUsage(second), second.calculation.quantity),
      ),
    ],
  });
  assert.equal(line.quantity.toDecimal(), "6");
  assert.equal(line.sources.length, 2);
  assert.equal(line.net.toDecimal(), first.calculation.net.add(second.calculation.net).toDecimal());

  const purchaseSource = sourceLineSnapshot({
    sourceType: "purchase",
    sourceId: "purchase-1",
    sourceLineId: "l1",
  });
  const purchaseLine = allocatedLine("il-p", [{ source: purchaseSource }]);
  assert.throws(
    () => invoiceOf({ direction: "sale", lines: [purchaseLine] }),
    (error) => assertDomainError(error, "InvoiceSourceDirectionMismatchError", InvoiceError),
  );
});

test("invoice: invalid status, lines and duplicate line ids are rejected", () => {
  assert.throws(
    () => invoiceOf({ status: "cancelled" }),
    (error) => assertDomainError(error, "InvalidInvoiceStatusError", InvoiceError),
  );
  assert.throws(
    () =>
      invoiceOf({
        status: "issued",
      }),
    (error) => assertDomainError(error, "InvalidInvoiceStatusError", InvoiceError),
  );
  const line = allocatedLine("il-1", [{ source: sourceLineSnapshot() }]);
  assert.throws(
    () => invoiceOf({ lines: [line, line] }),
    (error) => assertDomainError(error, "DuplicateInvoiceLineIdError", InvoiceError),
  );
  assert.throws(
    () => invoiceOf({ issuerSnapshot: null }),
    (error) => assertDomainError(error, "InvalidInvoiceIssuerSnapshotError", InvoiceError),
  );
  assert.throws(
    () => invoiceOf({ currency: {} }),
    (error) => assertDomainError(error, "InvalidInvoiceCurrencyError", InvoiceError),
  );
});

test("document series: validates types, numbering and numeric range defaults", () => {
  const internal = new DocumentSeries({
    id: "series-1",
    documentType: "sale-invoice",
    seriesCode: "A",
    numbering: "internal",
  });
  assert.equal(internal.rangeFrom, 1);
  assert.equal(internal.rangeTo, 999999999);
  assert.equal(internal.active, true);
  const inactive = internal.setActive(false);
  assert.equal(inactive.active, false);
  assert.equal(internal.active, true);
  assert.equal(Object.isFrozen(internal), true);

  const external = new DocumentSeries({
    id: "series-2",
    documentType: "purchase-invoice",
    seriesCode: "B",
    numbering: "external",
    rangeFrom: 1,
    rangeTo: 100,
    active: false,
  });
  assert.equal(external.numbering, "external");
  assert.equal(external.active, false);

  for (const documentType of [
    "sale-invoice",
    "sale-credit-note",
    "sale-debit-note",
    "purchase-invoice",
  ]) {
    assert.equal(
      new DocumentSeries({
        id: `s-${documentType}`,
        documentType,
        seriesCode: "A",
        numbering: "internal",
      }).documentType,
      documentType,
    );
  }

  assert.throws(
    () =>
      new DocumentSeries({
        id: "bad",
        documentType: "sale-quote",
        seriesCode: "A",
        numbering: "internal",
      }),
    (error) => assertDomainError(error, "InvalidDocumentSeriesTypeError", DocumentSeriesError),
  );
  assert.throws(
    () =>
      new DocumentSeries({
        id: "bad",
        documentType: "sale-invoice",
        seriesCode: "A",
        numbering: "internal",
        rangeFrom: 5,
        rangeTo: 4,
      }),
    (error) => assertDomainError(error, "InvalidDocumentSeriesRangeError", DocumentSeriesError),
  );
  assert.throws(
    () =>
      new DocumentSeries({
        id: "bad",
        documentType: "sale-invoice",
        seriesCode: "A",
        numbering: "internal",
        rangeTo: 1000000000,
      }),
    (error) => assertDomainError(error, "InvalidDocumentSeriesRangeError", DocumentSeriesError),
  );
});
