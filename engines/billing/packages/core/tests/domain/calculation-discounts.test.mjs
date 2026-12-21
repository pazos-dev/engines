import test from "node:test";
import assert from "node:assert/strict";

import {
  CommercialCalculation,
  CommercialCalculationError,
  RoundingPolicy,
} from "../../dist/index.js";
import {
  USD,
  amount,
  assertDomainError,
  dec,
  referencePrice,
  serviceLine,
} from "../support/fixtures.mjs";

function calculate(lines, options = {}) {
  return CommercialCalculation.calculate({
    currency: amount("0").currency,
    roundingPolicy: new RoundingPolicy(
      options.policy ?? { mode: "HALF_UP", taxTiming: "per-line" },
    ),
    globalDiscount: options.globalDiscount,
    lines,
  });
}

function line(price, quantity, overrides = {}) {
  return serviceLine(price, {
    quantity: dec(quantity),
    unitPrice: referencePrice(amount(price)),
    ...overrides,
  });
}

function minor(value) {
  return value.minorUnits;
}

test("discounts: line amount and rate reduce line net before global discount", () => {
  const result = calculate([
    line("10.00", "1", { lineDiscount: { kind: "amount", amount: amount("1.50") } }),
    line("5.00", "2", { lineDiscount: { kind: "rate", rate: dec("0.10") } }),
  ]);

  assert.deepEqual(
    result.lines.map((entry) => [
      minor(entry.gross),
      minor(entry.lineDiscount),
      minor(entry.lineNet),
      minor(entry.discounted),
      minor(entry.total),
    ]),
    [
      [1000n, 150n, 850n, 850n, 850n],
      [1000n, 100n, 900n, 900n, 900n],
    ],
  );
  assert.deepEqual(
    [
      minor(result.totals.gross),
      minor(result.totals.lineDiscounts),
      minor(result.totals.lineNet),
      minor(result.totals.globalDiscount),
      minor(result.totals.discounted),
      minor(result.totals.net),
      minor(result.totals.taxes),
      minor(result.totals.total),
    ],
    [2000n, 250n, 1750n, 0n, 1750n, 1750n, 0n, 1750n],
  );
});

test("discounts: global amount is allocated by line net with kernel tie-break", () => {
  const result = calculate([line("1.00", "1"), line("2.00", "1"), line("3.00", "1")], {
    globalDiscount: { kind: "amount", amount: amount("0.01") },
  });

  assert.deepEqual(
    result.lines.map((entry) => minor(entry.globalDiscount)),
    [0n, 0n, 1n],
  );
  assert.deepEqual(
    result.lines.map((entry) => minor(entry.discounted)),
    [100n, 200n, 299n],
  );
  assert.deepEqual(minor(result.totals.globalDiscount), 1n);
  assert.deepEqual(minor(result.totals.discounted), 599n);
  assert.equal(
    result.totals.globalDiscount.minorUnits,
    result.lines.reduce((sum, l) => sum + l.globalDiscount.minorUnits, 0n),
  );
});

test("discounts: global rate rounds once over total net then allocates exactly", () => {
  const result = calculate([line("1.00", "1"), line("2.00", "1"), line("3.00", "1")], {
    globalDiscount: { kind: "rate", rate: dec("0.10") },
  });

  assert.deepEqual(
    result.lines.map((entry) => minor(entry.globalDiscount)),
    [10n, 20n, 30n],
  );
  assert.deepEqual(
    result.lines.map((entry) => minor(entry.discounted)),
    [90n, 180n, 270n],
  );
  assert.deepEqual(minor(result.totals.globalDiscount), 60n);
  assert.deepEqual(minor(result.totals.discounted), 540n);
});

test("discounts: zero-net lines receive no allocation and still conserve the total", () => {
  const result = calculate([line("0.00", "1"), line("1.00", "1")], {
    globalDiscount: { kind: "amount", amount: amount("0.10") },
  });

  assert.deepEqual(
    result.lines.map((entry) => minor(entry.globalDiscount)),
    [0n, 10n],
  );
  assert.deepEqual(
    result.lines.map((entry) => minor(entry.discounted)),
    [0n, 90n],
  );
  assert.equal(result.totals.discounted.minorUnits, 90n);
});

test("discounts: line discount rate uses the rounding policy mode", () => {
  const inputLine = line("0.50", "1", { lineDiscount: { kind: "rate", rate: dec("0.21") } });

  const expected = new Map([
    ["HALF_UP", 11n],
    ["HALF_EVEN", 10n],
    ["DOWN", 10n],
  ]);
  for (const [mode, discount] of expected) {
    const result = calculate([inputLine], { policy: { mode, taxTiming: "per-line" } });
    assert.equal(result.lines[0].lineDiscount.minorUnits, discount, mode);
    assert.equal(result.lines[0].lineNet.minorUnits, 50n - discount, mode);
  }
});

test("discounts: rejects invalid discounts, currencies and global excess", () => {
  const cases = [
    () =>
      calculate([line("1.00", "1", { lineDiscount: { kind: "amount", amount: amount("1.01") } })]),
    () =>
      calculate([
        line("1.00", "1", { lineDiscount: { kind: "amount", amount: amount("0.10", USD) } }),
      ]),
    () => calculate([line("1.00", "1", { lineDiscount: { kind: "rate", rate: dec("1.01") } })]),
    () => calculate([line("1.00", "1", { lineDiscount: { kind: "rate", rate: dec("-0.01") } })]),
    () =>
      calculate([line("1.00", "1")], {
        globalDiscount: { kind: "amount", amount: amount("1.01") },
      }),
    () => calculate([line("1.00", "1")], { globalDiscount: { kind: "rate", rate: dec("1.5") } }),
    () => calculate([line("1.00", "1")], { globalDiscount: { kind: "other" } }),
  ];

  for (const run of cases) {
    assert.throws(run, (error) =>
      assertDomainError(error, "InvalidCommercialDiscountError", CommercialCalculationError),
    );
  }
});
