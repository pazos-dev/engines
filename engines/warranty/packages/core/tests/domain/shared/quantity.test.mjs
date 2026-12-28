import test from "node:test";
import assert from "node:assert/strict";
import { Decimal } from "@pazos-dev/money";
import { DomainError, Quantity, QuantityError } from "../../../dist/internal.js";

function assertQuantityError(error, name) {
  assert.ok(error instanceof QuantityError, `expected QuantityError, got ${error?.name}`);
  assert.ok(error instanceof DomainError, `expected DomainError, got ${error?.name}`);
  assert.equal(error.name, name);
  return true;
}

test("Quantity: parses exact positive decimals and compares by value", () => {
  const quantity = Quantity.fromDecimal("2.50");

  assert.equal(quantity.toDecimal(), "2.50");
  assert.equal(quantity.toString(), "2.50");
  assert.equal(quantity.toJSON(), "2.50");
  assert.equal(quantity.equals(Quantity.fromDecimal("2.5")), true);
  assert.equal(quantity.equals(Quantity.fromDecimal("2.51")), false);
  assert.equal(quantity.compare(Quantity.fromDecimal("2.5")), 0);
  assert.equal(quantity.compare(Quantity.fromDecimal("2.5001")), -1);
  assert.equal(Quantity.fromDecimal("3").compare(quantity), 1);
  assert.equal(Object.isFrozen(quantity), true);
});

test("Quantity: wraps Decimal values and exposes the exact unit quantity", () => {
  const fromValue = Quantity.fromValue(Decimal.fromDecimal("1.0"));
  const unit = Quantity.one();

  assert.equal(fromValue.toDecimal(), "1.0");
  assert.equal(fromValue.isOne, true);
  assert.equal(unit.isOne, true);
  assert.equal(unit.toDecimal(), "1");
  assert.equal(unit.equals(Quantity.fromDecimal("1.00")), true);
  assert.equal(Quantity.fromDecimal("1.00").isOne, true);
  assert.equal(Quantity.fromDecimal("2").isOne, false);
  assert.equal(Object.isFrozen(unit), true);
});

test("Quantity: rejects zero and negative quantities as non-positive", () => {
  for (const invalid of ["0", "0.00", "-1", "-0.01"]) {
    assert.throws(
      () => Quantity.fromDecimal(invalid),
      (error) => assertQuantityError(error, "NonPositiveQuantityError"),
      invalid,
    );
  }

  for (const value of [Decimal.fromDecimal("0"), Decimal.fromDecimal("-1.5")]) {
    assert.throws(
      () => Quantity.fromValue(value),
      (error) => assertQuantityError(error, "NonPositiveQuantityError"),
      value.toDecimal(),
    );
  }
});

test("Quantity: rejects invalid literals and never coerces floats or numbers", () => {
  const invalidLiterals = [
    "",
    " 1",
    "1 ",
    "1,5",
    "1e2",
    "+1",
    "01",
    "1.1234567890123",
    0.1,
    1,
    null,
    undefined,
    {},
  ];

  for (const invalid of invalidLiterals) {
    assert.throws(
      () => Quantity.fromDecimal(invalid),
      (error) => assertQuantityError(error, "InvalidQuantityError"),
      JSON.stringify(invalid),
    );
  }

  for (const invalid of [1, "1", null, undefined]) {
    assert.throws(
      () => Quantity.fromValue(invalid),
      (error) => assertQuantityError(error, "InvalidQuantityError"),
    );
  }
});
