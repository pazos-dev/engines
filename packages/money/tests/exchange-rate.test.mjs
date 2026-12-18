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

test("ExchangeRate.convert: converts into the target currency with one rounding at the target scale", () => {
  const jpy = Currency.create("JPY", 0);
  const usdToUyu = rate(usd, uyu, "41.25");
  const converted = usdToUyu.convert(money("10.00", usd));

  assert.equal(converted.currency.equals(uyu), true);
  assert.equal(converted.toDecimal(), "412.50");
  assert.ok(Object.isFrozen(converted));

  const usdToJpy = rate(usd, jpy, "150");
  const inJpy = usdToJpy.convert(money("10.00", usd));

  assert.equal(inJpy.currency.equals(jpy), true);
  assert.equal(inJpy.toDecimal(), "1500");

  const jpyToUsd = rate(jpy, usd, "0.0067");
  const backInUsd = jpyToUsd.convert(Money.fromDecimal("1500", jpy));

  assert.equal(backInUsd.currency.equals(usd), true);
  assert.equal(backInUsd.toDecimal(), "10.05");

  // Negative amounts keep the sign symmetric and the mode resolves the fraction once.
  assert.equal(usdToUyu.convert(money("-10.00", usd)).toDecimal(), "-412.50");
});

test("ExchangeRate.convert: rounds once in the target scale and never pre-rounds in the source scale", () => {
  const jpy = Currency.create("JPY", 0);
  // Exact result: 3.00 USD * 0.4999 = 1.4997 JPY. Rounding at the source scale first would round
  // 149.97 USD cents up to 150 and land on 2 JPY; the single rounding at the target scale answers 1.
  const usdToJpy = rate(usd, jpy, "0.4999");

  assert.equal(usdToJpy.convert(money("3.00", usd)).toDecimal(), "1");
  assert.equal(usdToJpy.convert(money("-3.00", usd)).toDecimal(), "-1");

  // Exact result: 0.01 USD * 50 = 0.5 JPY, a tie each mode resolves differently.
  const half = rate(usd, jpy, "50");
  const cent = money("0.01", usd);

  assert.equal(half.convert(cent).toDecimal(), "1");
  assert.equal(half.convert(cent, "HALF_UP").toDecimal(), "1");
  assert.equal(half.convert(cent, "HALF_EVEN").toDecimal(), "0");
  assert.equal(half.convert(cent, "DOWN").toDecimal(), "0");
});

test("ExchangeRate.convert: rejects a wrong operand, a mismatched currency and an unknown mode", () => {
  const usdToUyu = rate(usd, uyu, "41.25");

  for (const value of [{ minorUnits: "1000", currency: usd }, "10.00", 10.25, null, undefined]) {
    assert.throws(() => usdToUyu.convert(value), assertMoneyError("INVALID_MONEY"));
  }

  // The currency must be the rate's source, including its scale: ABC/2 is not ABC/4.
  assert.throws(() => usdToUyu.convert(money("10.00", uyu)), assertMoneyError("CURRENCY_MISMATCH"));
  const own = Currency.create("ABC", 2);
  const ownWide = Currency.create("ABC", 4);
  assert.throws(
    () => rate(own, uyu, "2").convert(Money.fromDecimal("10.0000", ownWide)),
    assertMoneyError("CURRENCY_MISMATCH"),
  );

  assert.throws(
    () => usdToUyu.convert(money("10.00", usd), "CEILING"),
    assertMoneyError("INVALID_ROUNDING_MODE"),
  );

  // A rejected conversion leaves the amount and the rate unchanged.
  const amount = money("10.00", usd);
  const before = amount.toJSON();
  assert.throws(
    () => usdToUyu.convert(amount, "CEILING"),
    assertMoneyError("INVALID_ROUNDING_MODE"),
  );
  assert.deepEqual(amount.toJSON(), before);
  assert.equal(usdToUyu.factor.toDecimal(), "41.25");
});
