import test from "node:test";
import assert from "node:assert/strict";

import { Currency, Decimal, ExchangeRate, Money, MoneyError } from "../dist/index.js";

const uyu = Currency.create("UYU", 2);
const usd = Currency.create("USD", 2);

function money(text, currency = uyu) {
  return Money.fromDecimal(text, currency);
}

function rate(from, to, factor) {
  return ExchangeRate.create({ from, to, factor: Decimal.fromDecimal(factor) });
}

function assertMoneyError(code) {
  return (error) => {
    assert.ok(
      error instanceof MoneyError,
      `expected MoneyError, got ${error?.name}: ${error?.message}`,
    );
    assert.equal(error.code, code, error.message);
    return true;
  };
}

test("ExchangeRate: keeps the pair and the exact factor, never a floating point number", () => {
  const usdToUyu = rate(usd, uyu, "41.25");

  assert.equal(usdToUyu.from.code, "USD");
  assert.equal(usdToUyu.to.code, "UYU");
  assert.equal(usdToUyu.factor.coefficient, 4125n);
  assert.equal(usdToUyu.factor.scale, 2);
  assert.ok(Object.isFrozen(usdToUyu));

  assert.ok(usdToUyu.equals(rate(usd, uyu, "41.25")));
  // The decimal is a value, not its spelling: `41.25` and `41.250` are the same rate…
  assert.ok(usdToUyu.equals(rate(usd, uyu, "41.250")));
  // …and another pair or another value is another rate.
  assert.equal(usdToUyu.equals(rate(uyu, usd, "41.25")), false);
  assert.equal(usdToUyu.equals(rate(usd, uyu, "41.50")), false);
  assert.equal(usdToUyu.equals({ from: usd, to: uyu }), false);

  assert.deepEqual(usdToUyu.toJSON(), {
    from: { code: "USD", scale: 2 },
    to: { code: "UYU", scale: 2 },
    factor: "41.25",
  });
});

test("ExchangeRate: only an exact positive factor between two different currencies is a rate", () => {
  // The factor has to be a Decimal: a number, its text or a Money would each lose the exactness.
  for (const factor of [41.25, "41.25", 4125n, money("41.25"), null, undefined]) {
    assert.throws(
      () => ExchangeRate.create({ from: usd, to: uyu, factor }),
      assertMoneyError("INVALID_EXCHANGE_RATE"),
    );
  }

  // Zero and negative factors are not a rate: a pair of currencies is worth something.
  for (const factor of ["0", "-41.25", "-0.001"]) {
    assert.throws(
      () => ExchangeRate.create({ from: usd, to: uyu, factor: Decimal.fromDecimal(factor) }),
      assertMoneyError("INVALID_EXCHANGE_RATE"),
      `factor ${factor}`,
    );
  }

  // Both operands are currencies: a plain JSON shape or a code is not one.
  for (const side of ["from", "to"]) {
    for (const value of [{ code: "USD", scale: 2 }, "USD", null, undefined]) {
      assert.throws(
        () =>
          ExchangeRate.create({
            from: usd,
            to: uyu,
            [side]: value,
            factor: Decimal.fromDecimal("41.25"),
          }),
        assertMoneyError("INVALID_EXCHANGE_RATE"),
        `${side}: ${String(value)}`,
      );
    }
  }

  // A currency is not converted into itself, and the scale is part of the identity: ABC/2 and ABC/4 are two.
  assert.throws(
    () => ExchangeRate.create({ from: usd, to: usd, factor: Decimal.fromDecimal("1") }),
    assertMoneyError("INVALID_EXCHANGE_RATE"),
  );
  assert.ok(
    rate(Currency.create("ABC", 2), Currency.create("ABC", 4), "1").equals(
      ExchangeRate.create({
        from: Currency.create("ABC", 2),
        to: Currency.create("ABC", 4),
        factor: Decimal.fromDecimal("1"),
      }),
    ),
  );

  assert.throws(() => ExchangeRate.create(null), assertMoneyError("INVALID_EXCHANGE_RATE"));
});

test("ExchangeRate: the decimal factor rebuilds its literal and multiply rounds once at the end", () => {
  for (const literal of ["0.21", "-0.5", "3", "0.125", "0.210", "0", "12.345678901234"]) {
    assert.equal(Decimal.fromDecimal(literal).toDecimal(), literal, literal);
  }
  assert.equal(Decimal.fromDecimal("41.25").toDecimal(), "41.25");

  // Additive: the exact product still rounds once, at the end.
  assert.equal(money("100.00").multiply(Decimal.fromDecimal("0.21")).toDecimal(), "21.00");
});
