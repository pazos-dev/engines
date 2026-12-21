import test from "node:test";
import assert from "node:assert/strict";

import { money } from "@pazos-dev/money";

import {
  CommercialCalculation,
  CommercialCalculationError,
  RoundingPolicy,
  ValidityWindow,
} from "../../dist/index.js";
import {
  USD,
  UYU,
  amount,
  assertDomainError,
  dec,
  exchangeRate,
  productLine,
  referencePrice,
  serviceLine,
  tax,
  taxed,
} from "../support/fixtures.mjs";

const MAX_BIGINT = 9_223_372_036_854_775_807n;

function validity(from, until = null) {
  return new ValidityWindow({
    validFrom: new Date(from),
    ...(until === null ? {} : { validUntil: new Date(until) }),
  });
}

function moneyFromMinor(value) {
  return money.Money.fromMinorUnits(value, UYU);
}

function calculate(line, options = {}) {
  return CommercialCalculation.calculate({
    currency: options.currency ?? UYU,
    pricesIncludeTaxes: options.pricesIncludeTaxes ?? false,
    roundingPolicy: options.roundingPolicy ?? new RoundingPolicy(),
    lines: [line],
  });
}

test("currency: foreign reference price converts with ExchangeRate and preserves provenance", () => {
  const rate = exchangeRate(USD, UYU, "40.5");
  const validityWindow = validity("2026-01-01T00:00:00.000Z", "2026-02-01T00:00:00.000Z");
  const line = serviceLine(amount("0.00"), {
    unitPrice: {
      kind: "reference",
      source: "offer",
      referenceId: "offer-9",
      validity: validityWindow,
      amount: amount("10.00", USD),
      override: null,
      conversion: { exchangeRate: rate, source: "central-bank", validity: validityWindow },
    },
  });

  const result = calculate(line);
  const snapshot = result.lines[0].price;

  assert.equal(snapshot.applied.toDecimal(), "405.00");
  assert.equal(snapshot.applied.currency.code, "UYU");
  assert.equal(snapshot.sourceAmount.toDecimal(), "10.00");
  assert.equal(snapshot.sourceAmount.currency.code, "USD");
  assert.equal(snapshot.kind, "reference");
  assert.deepEqual(
    [snapshot.reference.source, snapshot.reference.referenceId],
    ["offer", "offer-9"],
  );
  assert.equal(snapshot.reference.validity.validFrom.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(snapshot.conversion.exchangeRate.factor.toDecimal(), "40.5");
  assert.equal(snapshot.conversion.source, "central-bank");
  assert.equal(snapshot.conversion.validity.validUntil.toISOString(), "2026-02-01T00:00:00.000Z");
  assert.equal(result.totals.gross.minorUnits, 40500n);
});

test("currency: conversion rounding follows the frozen policy mode", () => {
  const rate = exchangeRate(USD, UYU, "40.005");
  const line = serviceLine(amount("0.00"), {
    unitPrice: {
      kind: "manual",
      amount: amount("1.00", USD),
      override: {
        source: "supplier",
        referencePrice: amount("0.90", USD),
        actorId: "actor-1",
        reason: "negotiated",
      },
      conversion: {
        exchangeRate: rate,
        source: "treasury",
        validity: validity("2026-01-01T00:00:00.000Z"),
      },
    },
  });

  const expected = new Map([
    ["HALF_UP", "40.01"],
    ["HALF_EVEN", "40.00"],
    ["DOWN", "40.00"],
  ]);
  for (const [mode, applied] of expected) {
    const result = calculate(line, {
      roundingPolicy: new RoundingPolicy({ mode, taxTiming: "per-line" }),
    });
    assert.equal(result.lines[0].price.applied.toDecimal(), applied, mode);
    assert.equal(result.lines[0].price.override.source, "supplier");
    assert.equal(result.lines[0].price.override.actorId, "actor-1");
    assert.equal(result.lines[0].price.override.reason, "negotiated");
    assert.equal(result.lines[0].price.override.referencePrice.toDecimal(), "0.90");
  }
});

test("currency: rejects unconverted foreign prices and mismatched exchange rates", () => {
  const foreignLine = serviceLine(amount("0.00"), {
    unitPrice: referencePrice(amount("10.00", USD)),
  });
  assert.throws(
    () => calculate(foreignLine),
    (error) => assertDomainError(error, "UnconvertedCurrencyError", CommercialCalculationError),
  );

  const wrongRate = exchangeRate(UYU, USD, "1.5");
  const line = serviceLine(amount("0.00"), {
    unitPrice: {
      kind: "reference",
      source: "list",
      referenceId: "list-1",
      amount: amount("1.00", USD),
      override: null,
      conversion: {
        exchangeRate: wrongRate,
        source: "bank",
        validity: validity("2026-01-01T00:00:00.000Z"),
      },
    },
  });
  assert.throws(
    () => calculate(line),
    (error) => assertDomainError(error, "InvalidCommercialPriceError", CommercialCalculationError),
  );
});

test("price snapshot: reference and manual overrides are preserved and deeply frozen", () => {
  const vat = tax("vat-21", "0.21");

  const referenceLine = serviceLine("2.00", {
    unitPrice: referencePrice(amount("2.00"), {
      source: "list",
      referenceId: "list-7",
      override: {
        source: "manager",
        referencePrice: amount("2.00"),
        actorId: "actor-7",
        reason: "volume discount",
      },
    }),
    taxes: [taxed(vat)],
  });
  const result = calculate(referenceLine);
  const snapshot = result.lines[0].price;

  assert.equal(snapshot.applied.toDecimal(), "2.00");
  assert.equal(snapshot.override.referencePrice.toDecimal(), "2.00");
  assert.equal(snapshot.override.source, "manager");
  assert.equal(snapshot.reference.source, "list");
  assert.equal(result.lines[0].total.minorUnits, 242n);

  const laterConfig = tax("vat-21", "0.50");
  assert.equal(result.lines[0].taxes[0].rate.toDecimal(), "0.21");
  assert.equal(laterConfig.rate.toDecimal(), "0.50");

  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.lines), true);
  assert.equal(Object.isFrozen(result.lines[0]), true);
  assert.equal(Object.isFrozen(result.lines[0].price), true);
  assert.equal(Object.isFrozen(result.lines[0].taxes), true);
  assert.equal(Object.isFrozen(result.lines[0].taxes[0]), true);
  assert.equal(Object.isFrozen(result.totals), true);
  assert.throws(() => {
    result.lines[0].net = amount("0.00");
  }, TypeError);
});

test("precision: rejects overflow, negative prices and invalid quantities without truncating", () => {
  const huge = amount("0.00");
  const overflowLine = serviceLine(huge, {
    quantity: dec("2"),
    unitPrice: referencePrice(
      // El kernel acepta cualquier bigint; el calculo debe rechazar el limite BIGINT de SQL.
      moneyFromMinor(MAX_BIGINT),
    ),
  });
  assert.throws(
    () => calculate(overflowLine),
    (error) => assertDomainError(error, "MoneyOverflowError", CommercialCalculationError),
  );

  const overLimit = serviceLine("1.00", {
    unitPrice: referencePrice(moneyFromMinor(MAX_BIGINT + 1n)),
  });
  assert.throws(
    () => calculate(overLimit),
    (error) => assertDomainError(error, "MoneyOverflowError", CommercialCalculationError),
  );

  assert.throws(
    () =>
      calculate(
        serviceLine("1.00", {
          quantity: dec("0"),
          unitPrice: referencePrice(amount("1.00")),
        }),
      ),
    (error) =>
      assertDomainError(error, "InvalidCommercialQuantityError", CommercialCalculationError),
  );

  assert.throws(
    () =>
      calculate(
        productLine("1.00", {
          quantity: dec("1.5"),
          unitPrice: referencePrice(amount("1.00")),
          stockEffect: { articleId: "art-1", warehouseId: "wh-1" },
        }),
      ),
    (error) =>
      assertDomainError(error, "InvalidCommercialQuantityError", CommercialCalculationError),
  );

  assert.throws(
    () =>
      calculate(
        productLine("1.00", {
          quantity: dec("9007199254740992"),
          unitPrice: referencePrice(amount("1.00")),
          stockEffect: { articleId: "art-1", warehouseId: "wh-1" },
        }),
      ),
    (error) =>
      assertDomainError(error, "InvalidCommercialQuantityError", CommercialCalculationError),
  );
});
