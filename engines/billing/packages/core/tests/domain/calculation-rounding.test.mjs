import test from "node:test";
import assert from "node:assert/strict";

import { CommercialCalculation, RoundingPolicy } from "../../dist/index.js";
import { amount, dec, referencePrice, serviceLine, tax, taxed } from "../support/fixtures.mjs";

function policy(mode, taxTiming) {
  return new RoundingPolicy({ mode, taxTiming });
}

function calculate(lines, options = {}) {
  return CommercialCalculation.calculate({
    currency: amount("0").currency,
    pricesIncludeTaxes: options.pricesIncludeTaxes ?? false,
    roundingPolicy: options.roundingPolicy ?? policy("HALF_UP", "per-line"),
    lines,
  });
}

const VAT21 = tax("tax-iva-21", "0.21");

function line(price, extra = {}) {
  return serviceLine(price, {
    unitPrice: referencePrice(amount(price)),
    taxes: extra.taxes ?? [taxed(VAT21)],
    ...extra,
  });
}

function minor(moneyValue) {
  return moneyValue.minorUnits;
}

test("rounding: exclusive taxes apply mode per-line and sum base per tax in per-tax", () => {
  const lines = [line("0.50"), line("0.50")];

  const halfUpLine = calculate(lines, {
    roundingPolicy: policy("HALF_UP", "per-line"),
  });
  assert.deepEqual(
    halfUpLine.lines.map((entry) => minor(entry.taxes[0].amount)),
    [11n, 11n],
  );
  assert.deepEqual(minor(halfUpLine.totals.net), 100n);
  assert.deepEqual(minor(halfUpLine.totals.taxes), 22n);
  assert.deepEqual(minor(halfUpLine.totals.total), 122n);

  const halfEvenLine = calculate(lines, {
    roundingPolicy: policy("HALF_EVEN", "per-line"),
  });
  assert.deepEqual(
    halfEvenLine.lines.map((entry) => minor(entry.taxes[0].amount)),
    [10n, 10n],
  );
  assert.deepEqual(minor(halfEvenLine.totals.taxes), 20n);
  assert.deepEqual(minor(halfEvenLine.totals.total), 120n);

  const downLine = calculate(lines, {
    roundingPolicy: policy("DOWN", "per-line"),
  });
  assert.deepEqual(
    downLine.lines.map((entry) => minor(entry.taxes[0].amount)),
    [10n, 10n],
  );
  assert.deepEqual(minor(downLine.totals.taxes), 20n);

  for (const mode of ["HALF_UP", "HALF_EVEN", "DOWN"]) {
    const perTax = calculate(lines, { roundingPolicy: policy(mode, "per-tax") });
    assert.deepEqual(
      perTax.lines.map((entry) => minor(entry.taxes[0].amount)),
      [11n, 10n],
      `${mode} per-tax allocation tie-break`,
    );
    assert.deepEqual(minor(perTax.totals.net), 100n);
    assert.deepEqual(minor(perTax.totals.taxes), 21n, `${mode} per-tax multiplied once`);
    assert.deepEqual(minor(perTax.totals.total), 121n);
    assert.equal(perTax.totals.total.minorUnits, perTax.totals.net.minorUnits + 21n);
  }
});

test("rounding: inclusive taxes decompose included amount and apply mode per-line and per-tax", () => {
  const hundred = tax("tax-full", "1");
  const lines = [
    serviceLine("0.01", { taxes: [taxed(hundred)], unitPrice: referencePrice(amount("0.01")) }),
    serviceLine("0.01", { taxes: [taxed(hundred)], unitPrice: referencePrice(amount("0.01")) }),
  ];

  const halfUpLine = calculate(lines, {
    pricesIncludeTaxes: true,
    roundingPolicy: policy("HALF_UP", "per-line"),
  });
  assert.deepEqual(
    halfUpLine.lines.map((entry) => [minor(entry.net), minor(entry.totalTax)]),
    [
      [0n, 1n],
      [0n, 1n],
    ],
  );
  assert.deepEqual(minor(halfUpLine.totals.net), 0n);
  assert.deepEqual(minor(halfUpLine.totals.taxes), 2n);
  assert.deepEqual(minor(halfUpLine.totals.total), 2n);

  for (const mode of ["HALF_EVEN", "DOWN"]) {
    const perLine = calculate(lines, {
      pricesIncludeTaxes: true,
      roundingPolicy: policy(mode, "per-line"),
    });
    assert.deepEqual(
      perLine.lines.map((entry) => [minor(entry.net), minor(entry.totalTax)]),
      [
        [1n, 0n],
        [1n, 0n],
      ],
      `${mode} per-line`,
    );
    assert.deepEqual(minor(perLine.totals.taxes), 0n);
    assert.deepEqual(minor(perLine.totals.total), 2n);
  }

  const halfUpPerTax = calculate(lines, {
    pricesIncludeTaxes: true,
    roundingPolicy: policy("HALF_UP", "per-tax"),
  });
  assert.deepEqual(
    halfUpPerTax.lines.map((entry) => [minor(entry.net), minor(entry.totalTax)]),
    [
      [0n, 1n],
      [1n, 0n],
    ],
  );
  assert.deepEqual(minor(halfUpPerTax.totals.taxes), 1n);
  assert.deepEqual(minor(halfUpPerTax.totals.total), 2n);
  assert.equal(
    halfUpPerTax.totals.total.minorUnits,
    halfUpPerTax.totals.net.minorUnits + halfUpPerTax.totals.taxes.minorUnits,
  );

  for (const mode of ["HALF_EVEN", "DOWN"]) {
    const perTax = calculate(lines, {
      pricesIncludeTaxes: true,
      roundingPolicy: policy(mode, "per-tax"),
    });
    assert.deepEqual(
      perTax.lines.map((entry) => [minor(entry.net), minor(entry.totalTax)]),
      [
        [0n, 1n],
        [1n, 0n],
      ],
      `${mode} per-tax`,
    );
    assert.deepEqual(minor(perTax.totals.taxes), 1n);
    assert.deepEqual(minor(perTax.totals.total), 2n);
  }
});

test("rounding: per-line and per-tax differ when two lines round differently", () => {
  const lines = [line("0.55"), line("0.55")];

  const perLine = calculate(lines, { roundingPolicy: policy("HALF_UP", "per-line") });
  assert.deepEqual(
    perLine.lines.map((entry) => minor(entry.totalTax)),
    [12n, 12n],
  );
  assert.deepEqual(minor(perLine.totals.taxes), 24n);

  const perTax = calculate(lines, { roundingPolicy: policy("HALF_UP", "per-tax") });
  assert.deepEqual(
    perTax.lines.map((entry) => minor(entry.totalTax)),
    [12n, 11n],
  );
  assert.deepEqual(minor(perTax.totals.taxes), 23n);
  assert.equal(perTax.taxSummary[0].base.minorUnits, 110n);
  assert.equal(perTax.taxSummary[0].amount.minorUnits, 23n);
});

test("rounding: default policy is HALF_UP per-line when omitted", () => {
  const result = CommercialCalculation.calculate({
    currency: amount("0").currency,
    lines: [line("0.50")],
  });

  assert.equal(result.roundingPolicy.mode, "HALF_UP");
  assert.equal(result.roundingPolicy.taxTiming, "per-line");
  assert.equal(result.lines[0].totalTax.minorUnits, 11n);
  assert.equal(dec("0.21").equals(VAT21.rate), true);
});
