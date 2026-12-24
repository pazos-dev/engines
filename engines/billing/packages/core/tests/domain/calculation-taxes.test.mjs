import test from "node:test";
import assert from "node:assert/strict";

import {
  CommercialCalculation,
  CommercialCalculationError,
  RoundingPolicy,
} from "../../dist/index.js";
import {
  amount,
  assertDomainError,
  dec,
  exempt,
  notSubject,
  referencePrice,
  serviceLine,
  tax,
  taxed,
} from "../support/fixtures.mjs";

function calculate(lines, options = {}) {
  return CommercialCalculation.calculate({
    currency: amount("0").currency,
    pricesIncludeTaxes: options.pricesIncludeTaxes ?? false,
    roundingPolicy:
      options.roundingPolicy ?? new RoundingPolicy({ mode: "HALF_UP", taxTiming: "per-line" }),
    lines,
  });
}

function withTax(price, applications, options = {}) {
  return serviceLine(price, {
    unitPrice: referencePrice(amount(price)),
    taxes: applications,
    ...options,
  });
}

function minor(value) {
  return value.minorUnits;
}

test("taxes: exclusive prices add each tax on the full net base", () => {
  const vat = tax("vat-21", "0.21");
  const other = tax("other-10", "0.10", { purchaseTreatment: "cost" });
  const result = calculate([withTax("1.00", [taxed(vat), taxed(other)])]);

  const line = result.lines[0];
  assert.deepEqual(
    line.taxes.map((entry) => [entry.taxDefinitionId, minor(entry.base), minor(entry.amount)]),
    [
      ["vat-21", 100n, 21n],
      ["other-10", 100n, 10n],
    ],
  );
  assert.equal(line.net.minorUnits, 100n);
  assert.equal(line.totalTax.minorUnits, 31n);
  assert.equal(line.total.minorUnits, 131n);
  assert.equal(line.taxes[0].purchaseTreatment, "credit");
  assert.equal(line.taxes[1].purchaseTreatment, "cost");
  assert.equal(result.totals.total.minorUnits, 131n);
});

test("taxes: inclusive additive prices decompose to base plus taxes", () => {
  const vat = tax("vat-21", "0.21");
  const other = tax("other-10", "0.10");

  const single = calculate([withTax("1.21", [taxed(vat)])], { pricesIncludeTaxes: true });
  assert.equal(single.lines[0].taxes[0].amount.minorUnits, 21n);
  assert.equal(single.lines[0].taxes[0].base.minorUnits, 100n);
  assert.equal(single.lines[0].net.minorUnits, 100n);
  assert.equal(single.lines[0].total.minorUnits, 121n);
  assert.equal(single.totals.taxes.minorUnits, 21n);
  assert.equal(single.totals.total.minorUnits, 121n);

  const multiple = calculate([withTax("1.31", [taxed(vat), taxed(other)])], {
    pricesIncludeTaxes: true,
  });
  assert.deepEqual(
    multiple.lines[0].taxes.map((entry) => minor(entry.amount)),
    [21n, 10n],
  );
  assert.deepEqual(
    multiple.lines[0].taxes.map((entry) => minor(entry.base)),
    [100n, 100n],
  );
  assert.equal(multiple.lines[0].net.minorUnits, 100n);
  assert.equal(multiple.lines[0].total.minorUnits, 131n);

  const rounded = calculate([withTax("1.00", [taxed(vat)])], { pricesIncludeTaxes: true });
  assert.equal(rounded.lines[0].taxes[0].amount.minorUnits, 17n);
  assert.equal(rounded.lines[0].net.minorUnits, 83n);
  assert.equal(rounded.lines[0].total.minorUnits, 100n);
  assert.equal(rounded.totals.total.minorUnits, 100n);
});

test("taxes: taxed zero rate, exempt and not-subject are explicitly distinct", () => {
  const zero = tax("vat-zero", "0");
  const exemptDef = tax("vat-exempt", "0.21");
  const notSubjectDef = tax("not-subject", "0");

  const result = calculate([
    withTax("1.00", [taxed(zero)], { lineId: "zero" }),
    withTax("1.00", [exempt(exemptDef)], { lineId: "exempt" }),
    withTax("1.00", [notSubject(notSubjectDef)], { lineId: "not-subject" }),
  ]);

  assert.deepEqual(
    result.lines.map((entry) => [
      entry.lineId,
      entry.taxes[0].status,
      minor(entry.totalTax),
      minor(entry.net),
    ]),
    [
      ["zero", "taxed", 0n, 100n],
      ["exempt", "exempt", 0n, 100n],
      ["not-subject", "notSubject", 0n, 100n],
    ],
  );
  assert.equal(result.totals.net.minorUnits, 300n);
  assert.equal(result.totals.taxes.minorUnits, 0n);
  assert.equal(result.totals.total.minorUnits, 300n);
  assert.deepEqual(
    result.taxSummary.map((entry) => [entry.taxDefinitionId, entry.status, minor(entry.amount)]),
    [
      ["not-subject", "notSubject", 0n],
      ["vat-exempt", "exempt", 0n],
      ["vat-zero", "taxed", 0n],
    ],
  );
});

test("taxes: per-tax sums base per definition before multiplying once", () => {
  const vat = tax("vat-21", "0.21");
  const lines = [withTax("0.55", [taxed(vat)]), withTax("0.55", [taxed(vat)])];
  const result = calculate(lines, {
    roundingPolicy: new RoundingPolicy({ mode: "HALF_UP", taxTiming: "per-tax" }),
  });

  assert.deepEqual(
    result.lines.map((entry) => minor(entry.totalTax)),
    [12n, 11n],
  );
  const summary = result.taxSummary.find((entry) => entry.taxDefinitionId === "vat-21");
  assert.equal(summary.base.minorUnits, 110n);
  assert.equal(summary.amount.minorUnits, 23n);
  assert.equal(result.totals.taxes.minorUnits, 23n);
  assert.equal(result.totals.total.minorUnits, 133n);
});

test("taxes: rejects inconsistent definitions, duplicates, invalid rates and excessive inclusive taxes", () => {
  const vat = tax("vat-21", "0.21");
  const duplicate = withTax("1.00", [taxed(vat), taxed(vat)]);
  assert.throws(
    () => calculate([duplicate]),
    (error) => assertDomainError(error, "InvalidTaxApplicationError", CommercialCalculationError),
  );

  const inconsistentA = tax("vat-21", "0.21", { name: "IVA 21" });
  const inconsistentB = tax("vat-21", "0.10", { name: "IVA 21" });
  const inconsistent = [
    withTax("1.00", [taxed(inconsistentA)]),
    withTax("1.00", [taxed(inconsistentB)]),
  ];
  assert.throws(
    () => calculate(inconsistent),
    (error) =>
      assertDomainError(error, "InconsistentTaxDefinitionError", CommercialCalculationError),
  );

  for (const rate of ["-0.01", "not-decimal"]) {
    const invalid = { ...vat, rate: rate === "not-decimal" ? rate : dec(rate) };
    assert.throws(
      () => calculate([withTax("1.00", [taxed(invalid)])]),
      (error) => assertDomainError(error, "InvalidTaxApplicationError", CommercialCalculationError),
      rate,
    );
  }

  const fullA = tax("full-a", "1");
  const fullB = tax("full-b", "1");
  const fullC = tax("full-c", "1");
  const excessive = withTax("0.02", [taxed(fullA), taxed(fullB), taxed(fullC)]);
  assert.throws(
    () => calculate([excessive], { pricesIncludeTaxes: true }),
    (error) =>
      assertDomainError(error, "InclusiveTaxesExceedAmountError", CommercialCalculationError),
  );
});
