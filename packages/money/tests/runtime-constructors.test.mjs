import test from "node:test";
import assert from "node:assert/strict";

import { Currency, Decimal, ExchangeRate, Money, MoneyError } from "../dist/index.js";

// TypeScript erases `private constructor`: sin guarda de runtime, JavaScript puede saltarse las
// fabricas y crear instancias invalidas con `new`. Cada valor rechaza la invocacion directa con su
// error de concepto.
function assertConceptError(code) {
  return (error) => {
    assert.ok(error instanceof MoneyError, `expected MoneyError, got ${error?.name}`);
    assert.equal(error.code, code);
    return true;
  };
}

test("RC01: Currency cannot be constructed directly from JavaScript", () => {
  assert.throws(() => new Currency("UYU", 2), assertConceptError("INVALID_CURRENCY"));
  assert.throws(() => new Currency("ABC", 9), assertConceptError("INVALID_CURRENCY"));
  assert.throws(
    () => new Currency("UYU", 2, Symbol("fake")),
    assertConceptError("INVALID_CURRENCY"),
  );
});

test("RC02: Decimal cannot be constructed directly from JavaScript", () => {
  assert.throws(() => new Decimal(21n, 2), assertConceptError("INVALID_DECIMAL"));
  assert.throws(() => new Decimal(1n, 99), assertConceptError("INVALID_DECIMAL"));
  assert.throws(() => new Decimal(21n, 2, Symbol("fake")), assertConceptError("INVALID_DECIMAL"));
});

test("RC03: Money cannot be constructed directly from JavaScript", () => {
  const uyu = Currency.create("UYU", 2);

  assert.throws(() => new Money(1025n, uyu), assertConceptError("INVALID_MONEY"));
  assert.throws(() => new Money(1.5, "UYU"), assertConceptError("INVALID_MONEY"));
  assert.throws(() => new Money(1025n, uyu, Symbol("fake")), assertConceptError("INVALID_MONEY"));
});

test("RC04: ExchangeRate cannot be constructed directly from JavaScript", () => {
  const uyu = Currency.create("UYU", 2);
  const usd = Currency.create("USD", 2);
  const factor = Decimal.fromDecimal("41.25");

  assert.throws(
    () => new ExchangeRate(uyu, usd, factor),
    assertConceptError("INVALID_EXCHANGE_RATE"),
  );
  assert.throws(
    () => new ExchangeRate(uyu, usd, factor, Symbol("fake")),
    assertConceptError("INVALID_EXCHANGE_RATE"),
  );
});

test("RC05: the documented factories still build valid instances", () => {
  const uyu = Currency.create("UYU", 2);
  const amount = Money.fromDecimal("10.25", uyu);
  const rate = ExchangeRate.create({
    from: uyu,
    to: Currency.create("USD", 2),
    factor: Decimal.fromDecimal("0.025"),
  });

  assert.equal(uyu.toJSON().code, "UYU");
  assert.equal(Decimal.fromDecimal("1.50").toDecimal(), "1.50");
  assert.equal(amount.toDecimal(), "10.25");
  assert.equal(rate.factor.toDecimal(), "0.025");
  assert.equal(Object.isFrozen(amount), true);
  assert.equal(Object.isFrozen(uyu), true);
});
