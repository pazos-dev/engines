import test from "node:test";
import assert from "node:assert/strict";
import * as kernel from "@pazos-dev/money";
import {
  Currency,
  DEFAULT_ROUNDING_MODE,
  ExchangeRate,
  ISO_4217_PUBLISHED,
  Money,
  MoneyError,
  MoneyFactor,
  listIsoCurrencies,
  listIsoCurrenciesWithoutMinorUnit,
} from "../../../../dist/index.js";

test("kernel parity: catalog, currency, error and rounding symbols are the kernel's own", () => {
  assert.equal(Currency, kernel.Currency);
  assert.equal(MoneyError, kernel.MoneyError);
  assert.equal(DEFAULT_ROUNDING_MODE, kernel.DEFAULT_ROUNDING_MODE);
  assert.equal(ISO_4217_PUBLISHED, kernel.ISO_4217_PUBLISHED);
  assert.equal(listIsoCurrencies, kernel.listIsoCurrencies);
  assert.equal(listIsoCurrenciesWithoutMinorUnit, kernel.listIsoCurrenciesWithoutMinorUnit);
});

test("kernel parity: MoneyFactor wraps the kernel Decimal and keeps INVALID_FACTOR", () => {
  const decimal = kernel.Decimal.fromDecimal("0.21");
  const factor = MoneyFactor.fromDecimal("0.21");

  assert.equal(factor.numerator, decimal.coefficient);
  assert.equal(factor.denominator, 10n ** BigInt(decimal.scale));
  assert.equal(factor.toDecimal(), decimal.toDecimal());

  for (const rejected of ["0.1234567890123", 0.21, "1e-3", " 0.21"]) {
    assert.throws(
      () => MoneyFactor.fromDecimal(rejected),
      (error) => {
        assert.ok(error instanceof MoneyError);
        assert.equal(error.name, "MoneyError");
        assert.equal(error.code, "INVALID_FACTOR");
        return true;
      },
      String(rejected),
    );
  }
});

test("kernel parity: Money and ExchangeRate keep the Contabilidad MoneyFactor API", () => {
  const usd = Currency.create("USD", 2);
  const uyu = Currency.create("UYU", 2);
  const factor = MoneyFactor.fromDecimal("41.25");
  const rate = ExchangeRate.create({ from: usd, to: uyu, factor });

  assert.equal(rate.factor, factor);
  assert.equal(rate.factor.numerator, 4125n);
  assert.equal(rate.factor.denominator, 100n);
  assert.deepEqual(rate.toJSON(), {
    from: usd.toJSON(),
    to: uyu.toJSON(),
    factor: "41.25",
  });
  assert.equal(ExchangeRate.create({ from: usd, to: uyu, factor }).equals(rate), true);

  const amount = Money.fromDecimal("100.00", usd);
  assert.equal(amount.multiply(MoneyFactor.fromDecimal("0.21")).toDecimal(), "21.00");

  // El contrato público de Contabilidad es MoneyFactor: el factor del kernel no se acepta directo.
  assert.throws(
    () => amount.multiply(kernel.Decimal.fromDecimal("0.21")),
    (error) => {
      assert.equal(error.code, "INVALID_MONEY");
      return true;
    },
  );
  assert.throws(
    () => ExchangeRate.create({ from: usd, to: uyu, factor: kernel.Decimal.fromDecimal("41.25") }),
    (error) => {
      assert.equal(error.code, "INVALID_EXCHANGE_RATE");
      return true;
    },
  );
});

test("baseline behavior: Money.allocate keeps working above the kernel's 10 000 cap", () => {
  const usd = Currency.create("USD", 2);
  const total = Money.fromMinorUnits(10_001n, usd);
  const weights = Array.from({ length: 10_001 }, () => 1n);

  const shares = total.allocate(weights);
  assert.equal(shares.length, 10_001);
  assert.equal(
    shares.reduce((sum, share) => sum + share.minorUnits, 0n),
    10_001n,
  );

  const equalParts = total.allocate(10_001);
  assert.equal(equalParts.length, 10_001);
  assert.equal(
    equalParts.every((part) => part.minorUnits === 1n),
    true,
  );
});

test("contract: MoneyError keeps the seven stable Contabilidad codes", async () => {
  const { readFileSync } = await import("node:fs");
  const declaration = readFileSync(
    new URL("../../../../dist/core/domain/shared/money/money-errors.d.ts", import.meta.url),
    "utf8",
  );

  for (const code of [
    "INVALID_CURRENCY",
    "INVALID_MONEY",
    "CURRENCY_MISMATCH",
    "INVALID_FACTOR",
    "DIVISION_BY_ZERO",
    "INVALID_ROUNDING_MODE",
    "INVALID_EXCHANGE_RATE",
  ]) {
    assert.ok(
      new RegExp(`["']${code}["']`).test(declaration),
      `money-errors.d.ts must declare ${code}`,
    );
  }
  assert.equal(
    /["']INVALID_DECIMAL["']/.test(declaration),
    false,
    "INVALID_DECIMAL must not be part of the Contabilidad error contract",
  );
  assert.equal(MoneyError, kernel.MoneyError);
});
