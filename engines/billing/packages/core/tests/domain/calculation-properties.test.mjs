import test from "node:test";
import assert from "node:assert/strict";

import { money } from "@pazos-dev/money";

import { CommercialCalculation, RoundingPolicy } from "../../dist/index.js";
import {
  amount,
  dec,
  referencePrice,
  serviceLine,
  tax,
  taxed,
  exempt,
  notSubject,
} from "../support/fixtures.mjs";

const UYU = amount("0").currency;
const MODES = ["HALF_UP", "HALF_EVEN", "DOWN"];
const TIMINGS = ["per-line", "per-tax"];
const RATES = ["0", "0.05", "0.10", "0.21"];
const STATUSES = ["taxed", "exempt", "notSubject"];

function createRandom(seed) {
  let state = BigInt(seed);
  const modulus = 1n << 64n;
  return (limit) => {
    state = (state * 6364136223846793005n + 1442695040888963407n) % modulus;
    return Number((state >> 32n) % BigInt(limit));
  };
}

function makeDefinitions() {
  return RATES.map((rate, index) =>
    tax(`def-${index}`, rate, {
      code: `TAX${index}`,
      name: `Tax ${index}`,
      purchaseTreatment: index % 2 === 0 ? "credit" : "cost",
    }),
  );
}

function applicationFor(status, definition) {
  if (status === "taxed") return taxed(definition);
  if (status === "exempt") return exempt(definition);
  return notSubject(definition);
}

function generateCase(random) {
  const definitions = makeDefinitions();
  const mode = MODES[random(MODES.length)];
  const taxTiming = TIMINGS[random(TIMINGS.length)];
  const pricesIncludeTaxes = random(2) === 0;
  const lineCount = 1 + random(4);
  const lines = [];

  for (let lineIndex = 0; lineIndex < lineCount; lineIndex += 1) {
    const cents = random(50_00 + 1);
    const quantity = ["1", "2", "3"][random(3)];
    const chosenCount = 1 + random(3);
    const chosen = new Set();
    const taxes = [];
    for (let attempt = 0; attempt < chosenCount; attempt += 1) {
      const defIndex = random(definitions.length);
      if (chosen.has(defIndex)) continue;
      chosen.add(defIndex);
      taxes.push(applicationFor(STATUSES[random(STATUSES.length)], definitions[defIndex]));
    }
    const lineDiscount =
      random(3) === 0
        ? { kind: "rate", rate: dec(["0.05", "0.10", "0.25"][random(3)]) }
        : undefined;
    lines.push(
      serviceLine("0.00", {
        lineId: `line-${lineIndex}`,
        quantity: dec(quantity),
        unitPrice: referencePrice(moneyMinor(cents)),
        lineDiscount,
        taxes,
      }),
    );
  }

  const globalDiscount =
    random(2) === 0 ? { kind: "rate", rate: dec(["0.01", "0.10", "0.25"][random(3)]) } : undefined;

  return {
    input: {
      currency: UYU,
      pricesIncludeTaxes,
      roundingPolicy: new RoundingPolicy({ mode, taxTiming }),
      globalDiscount,
      lines,
    },
    mode,
    taxTiming,
    pricesIncludeTaxes,
  };
}

function moneyMinor(value) {
  return money.Money.fromMinorUnits(BigInt(value), UYU);
}

test("properties: exact conservation and frozen snapshots across the rounding matrix", () => {
  const random = createRandom(20261220);

  for (let iteration = 0; iteration < 80; iteration += 1) {
    const generated = generateCase(random);
    const result = CommercialCalculation.calculate(generated.input);

    const lineTotals = result.lines.reduce(
      (sum, line) => ({
        gross: sum.gross + line.gross.minorUnits,
        lineDiscounts: sum.lineDiscounts + line.lineDiscount.minorUnits,
        lineNet: sum.lineNet + line.lineNet.minorUnits,
        globalDiscount: sum.globalDiscount + line.globalDiscount.minorUnits,
        discounted: sum.discounted + line.discounted.minorUnits,
        net: sum.net + line.net.minorUnits,
        taxes: sum.taxes + line.totalTax.minorUnits,
        total: sum.total + line.total.minorUnits,
      }),
      {
        gross: 0n,
        lineDiscounts: 0n,
        lineNet: 0n,
        globalDiscount: 0n,
        discounted: 0n,
        net: 0n,
        taxes: 0n,
        total: 0n,
      },
    );

    assert.equal(result.totals.gross.minorUnits, lineTotals.gross);
    assert.equal(result.totals.lineDiscounts.minorUnits, lineTotals.lineDiscounts);
    assert.equal(result.totals.lineNet.minorUnits, lineTotals.lineNet);
    assert.equal(result.totals.globalDiscount.minorUnits, lineTotals.globalDiscount);
    assert.equal(result.totals.discounted.minorUnits, lineTotals.discounted);
    assert.equal(result.totals.net.minorUnits, lineTotals.net);
    assert.equal(result.totals.taxes.minorUnits, lineTotals.taxes);
    assert.equal(result.totals.total.minorUnits, lineTotals.total);

    assert.equal(
      result.totals.total.minorUnits,
      result.totals.net.minorUnits + result.totals.taxes.minorUnits,
      `iteration ${iteration}: total = net + taxes`,
    );
    assert.equal(
      result.totals.discounted.minorUnits,
      result.totals.gross.minorUnits -
        result.totals.lineDiscounts.minorUnits -
        result.totals.globalDiscount.minorUnits,
      `iteration ${iteration}: discounted conservation`,
    );

    for (const line of result.lines) {
      assert.equal(line.lineNet.minorUnits, line.gross.minorUnits - line.lineDiscount.minorUnits);
      assert.equal(
        line.discounted.minorUnits,
        line.lineNet.minorUnits - line.globalDiscount.minorUnits,
      );
      assert.equal(
        line.totalTax.minorUnits,
        line.taxes.reduce((sum, t) => sum + t.amount.minorUnits, 0n),
      );
      assert.equal(line.total.minorUnits, line.net.minorUnits + line.totalTax.minorUnits);
      assert.ok(line.net.minorUnits >= 0n);
      assert.ok(line.totalTax.minorUnits >= 0n);
      if (generated.pricesIncludeTaxes) {
        assert.equal(line.total.minorUnits, line.discounted.minorUnits);
      } else {
        assert.equal(line.total.minorUnits, line.discounted.minorUnits + line.totalTax.minorUnits);
      }
    }

    const summaryTax = result.taxSummary.reduce((sum, entry) => sum + entry.amount.minorUnits, 0n);
    assert.equal(summaryTax, result.totals.taxes.minorUnits, `iteration ${iteration}: summary tax`);
    assert.equal(Object.isFrozen(result), true);
    assert.equal(Object.isFrozen(result.totals), true);
    assert.equal(Object.isFrozen(result.lines), true);
  }
});

test("properties: per-line exclusive taxes match an independent rational oracle", () => {
  const random = createRandom(99);
  for (let iteration = 0; iteration < 40; iteration += 1) {
    const generated = generateCase(random);
    const result = CommercialCalculation.calculate({
      ...generated.input,
      pricesIncludeTaxes: false,
      roundingPolicy: new RoundingPolicy({ mode: generated.mode, taxTiming: "per-line" }),
    });

    for (const line of result.lines) {
      for (const snapshot of line.taxes) {
        if (snapshot.status !== "taxed") {
          assert.equal(snapshot.amount.minorUnits, 0n);
          continue;
        }
        const coeff = snapshot.rate.coefficient;
        const scale = snapshot.rate.scale;
        const expected = independentRound(
          line.discounted.minorUnits * coeff,
          10n ** BigInt(scale),
          generated.mode,
        );
        assert.equal(snapshot.amount.minorUnits, expected, `iteration ${iteration}`);
      }
      assert.equal(line.net.minorUnits, line.discounted.minorUnits);
    }
  }
});

function independentRound(numerator, denominator, mode) {
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  if (mode === "DOWN" || remainder === 0n) return quotient;
  const twice = 2n * remainder;
  if (twice < denominator) return quotient;
  if (twice === denominator && mode === "HALF_EVEN" && quotient % 2n === 0n) return quotient;
  return quotient + 1n;
}
