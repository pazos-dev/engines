import test from "node:test";
import assert from "node:assert/strict";

import { InvoiceError, SourceLineUsage, SourceUsageAllocator } from "../../dist/index.js";
import { amount, dec } from "../support/fixtures.mjs";
import { sourceLineSnapshot, zeroUsage } from "../support/invoice-fixtures.mjs";

function assertDomainError(error, expectedName, ExpectedClass) {
  assert.ok(error instanceof ExpectedClass, `${expectedName}: wrong class ${error?.name}`);
  assert.equal(error.name, expectedName);
  return true;
}

test("source allocation: sequential partials sum exactly to the frozen source line amounts", () => {
  const source = sourceLineSnapshot();
  const sourceLine = source.calculation;

  const first = SourceUsageAllocator.allocate(source, zeroUsage(source), dec("1"));
  assert.equal(first.quantity.toDecimal(), "1");
  assert.equal(
    first.net.toDecimal(),
    sourceLine.net.allocate([1n, 2n])[0].toDecimal(),
    "first partial takes the q share of remaining net with weights [q, remainingAfter]",
  );
  assert.equal(
    first.lineDiscount.toDecimal(),
    sourceLine.lineDiscount.allocate([1n, 2n])[0].toDecimal(),
  );
  assert.equal(
    first.globalDiscount.toDecimal(),
    sourceLine.globalDiscount.allocate([1n, 2n])[0].toDecimal(),
  );
  assert.equal(
    first.taxes[0].base.toDecimal(),
    sourceLine.taxes[0].base.allocate([1n, 2n])[0].toDecimal(),
  );
  assert.equal(
    first.taxes[0].amount.toDecimal(),
    sourceLine.taxes[0].amount.allocate([1n, 2n])[0].toDecimal(),
  );
  assert.equal(first.total.toDecimal(), first.net.add(first.taxes[0].amount).toDecimal());

  let consumed = zeroUsage(source);
  const quantities = [dec("1"), dec("0.5"), dec("1.25"), dec("0.25")];
  for (const quantity of quantities) {
    const allocation = SourceUsageAllocator.allocate(source, consumed, quantity);
    assert.equal(allocation.quantity.equals(quantity), true);
    consumed = SourceUsageAllocator.apply(consumed, allocation);
  }

  assert.equal(consumed.quantity.equals(sourceLine.quantity), true);
  assert.equal(consumed.net.toDecimal(), sourceLine.net.toDecimal());
  assert.equal(consumed.lineDiscount.toDecimal(), sourceLine.lineDiscount.toDecimal());
  assert.equal(consumed.globalDiscount.toDecimal(), sourceLine.globalDiscount.toDecimal());
  assert.equal(consumed.taxes[0].base.toDecimal(), sourceLine.taxes[0].base.toDecimal());
  assert.equal(consumed.taxes[0].amount.toDecimal(), sourceLine.taxes[0].amount.toDecimal());
  assert.equal(consumed.totalTax.toDecimal(), sourceLine.totalTax.toDecimal());
  assert.equal(consumed.total.toDecimal(), sourceLine.total.toDecimal());

  const remaining = SourceLineUsage.zero(
    {
      sourceType: source.sourceType,
      sourceId: source.sourceId,
      sourceLineId: source.sourceLineId,
    },
    source.currency,
  );
  const exact = SourceUsageAllocator.allocate(source, remaining, sourceLine.quantity);
  assert.equal(exact.net.toDecimal(), sourceLine.net.toDecimal());
  assert.equal(exact.total.toDecimal(), sourceLine.total.toDecimal());
});

test("source allocation: over-consumption and invalid quantities are rejected with named errors", () => {
  const source = sourceLineSnapshot();
  const consumed = SourceUsageAllocator.apply(
    zeroUsage(source),
    SourceUsageAllocator.allocate(source, zeroUsage(source), dec("2.5")),
  );
  assert.throws(
    () => SourceUsageAllocator.allocate(source, consumed, dec("0.51")),
    (error) => assertDomainError(error, "InvoiceSourceQuantityExceededError", InvoiceError),
  );
  assert.throws(
    () => SourceUsageAllocator.allocate(source, zeroUsage(source), dec("0")),
    (error) => assertDomainError(error, "InvalidInvoiceQuantityError", InvoiceError),
  );
  assert.throws(
    () => SourceUsageAllocator.allocate(source, zeroUsage(source), dec("-1")),
    (error) => assertDomainError(error, "InvalidInvoiceQuantityError", InvoiceError),
  );
  const exact = SourceUsageAllocator.allocate(source, consumed, dec("0.5"));
  assert.equal(exact.quantity.toDecimal(), "0.5");
  assert.equal(exact.net.toDecimal(), amount("4.30").toDecimal());
});

test("source allocation: consumption cannot exceed an individual component of the frozen source", () => {
  const source = sourceLineSnapshot();
  const badUsage = new SourceLineUsage({
    sourceType: source.sourceType,
    sourceId: source.sourceId,
    sourceLineId: source.sourceLineId,
    currency: source.currency,
    quantity: dec("0.1"),
    lineDiscount: amount("999.00"),
    globalDiscount: amount("0"),
    net: amount("0"),
    taxes: [],
  });
  assert.throws(
    () => SourceUsageAllocator.allocate(source, badUsage, dec("0.1")),
    (error) => assertDomainError(error, "InvoiceSourceAmountExceededError", InvoiceError),
  );
});
