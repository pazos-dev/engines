import test from "node:test";
import assert from "node:assert/strict";
import { Decimal, ExchangeRate } from "@pazos-dev/money";
import {
  CostEntry,
  CostEntryError,
  CostEntryId,
  DomainError,
  MovementChronologyError,
  MovementChronologyRules,
  Quantity,
  SourceReference,
  UnitCost,
} from "../../../dist/index.js";
import { ARS, USD, articleId, money, warehouseId } from "../../support/fixtures.mjs";

function baseInput(overrides = {}) {
  return {
    id: CostEntryId.from("entry-1"),
    articleId: articleId(),
    warehouseId: warehouseId(),
    source: SourceReference.create({ kind: "purchase", referenceId: "invoice-1" }),
    quantity: Quantity.fromDecimal("10"),
    documentMoney: money("1000.00"),
    functionalCurrency: USD,
    occurredAt: "2026-01-01T00:00:00.000Z",
    recordedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

test("a cost entry in the functional currency stores the document money and derives unit cost", () => {
  const entry = CostEntry.create(baseInput());
  assert.equal(entry.id.value, "entry-1");
  assert.equal(entry.documentMoney.equals(money("1000.00")), true);
  assert.equal(entry.functionalMoney.equals(money("1000.00")), true);
  assert.equal(entry.exchangeRate, undefined);
  assert.equal(entry.unitCost.equals(UnitCost.fromDecimal("100")), true);
  assert.equal(entry.occurredAt.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(entry.recordedAt.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(
    entry.equals(CostEntry.create(baseInput({ quantity: Quantity.fromDecimal("5") }))),
    true,
  );
  assert.equal(Object.isFrozen(entry), true);

  const fractional = CostEntry.create(
    baseInput({ documentMoney: money("1.00"), quantity: Quantity.fromDecimal("3") }),
  );
  assert.equal(fractional.unitCost.toDecimal(), "0.333333333333");
});

test("DV3 converts foreign document currency with a frozen ExchangeRate and rejects missing or mismatched rates", () => {
  const rate = ExchangeRate.create({
    from: ARS,
    to: USD,
    factor: Decimal.fromDecimal("0.001"),
  });
  const entry = CostEntry.create(
    baseInput({
      documentMoney: money("100000.00", ARS),
      functionalCurrency: USD,
      exchangeRate: rate,
    }),
  );
  assert.equal(entry.documentMoney.equals(money("100000.00", ARS)), true);
  assert.equal(entry.functionalMoney.equals(money("100.00", USD)), true);
  assert.equal(entry.exchangeRate.factor.toDecimal(), "0.001");
  assert.equal(entry.exchangeRate.from.equals(ARS), true);
  assert.equal(entry.exchangeRate.to.equals(USD), true);
  assert.equal(entry.unitCost.equals(UnitCost.fromDecimal("10")), true);
  assert.equal(Object.isFrozen(entry.exchangeRate), true);

  assert.throws(
    () => CostEntry.create(baseInput({ documentMoney: money("100.00", ARS) })),
    (error) =>
      error instanceof DomainError &&
      error instanceof CostEntryError &&
      error.name === "MissingCostEntryExchangeRateError",
  );
  const reverse = ExchangeRate.create({
    from: USD,
    to: ARS,
    factor: Decimal.fromDecimal("1000"),
  });
  assert.throws(
    () =>
      CostEntry.create(
        baseInput({
          documentMoney: money("100.00", ARS),
          exchangeRate: reverse,
        }),
      ),
    (error) => error instanceof DomainError && error.name === "InvalidCostEntryExchangeRateError",
  );
  assert.throws(
    () => CostEntry.create(baseInput({ exchangeRate: rate })),
    (error) => error instanceof DomainError && error.name === "InvalidCostEntryExchangeRateError",
  );
});

test("a cost entry rejects negative money and invalid quantity, currency or dates", () => {
  assert.throws(
    () => CostEntry.create(baseInput({ documentMoney: money("-1.00") })),
    (error) => error instanceof DomainError && error.name === "NegativeCostEntryMoneyError",
  );
  assert.throws(
    () => CostEntry.create(baseInput({ quantity: "10" })),
    (error) => error instanceof DomainError && error.name === "InvalidCostEntryQuantityError",
  );
  assert.throws(
    () => CostEntry.create(baseInput({ functionalCurrency: "USD" })),
    (error) => error instanceof DomainError && error.name === "InvalidCostEntryCurrencyError",
  );
  assert.throws(
    () => CostEntry.create(baseInput({ occurredAt: "not-a-date" })),
    (error) => error instanceof DomainError && error.name === "InvalidCostEntryOccurredAtError",
  );
  assert.throws(
    () => CostEntry.create(baseInput({ recordedAt: "2026-01-01" })),
    (error) => error instanceof DomainError && error.name === "InvalidCostEntryRecordedAtError",
  );
});

test("DV2 rejects a movement dated before the last movement of the same article and warehouse", () => {
  const last = "2026-01-10T10:00:00.000Z";
  assert.doesNotThrow(() => MovementChronologyRules.assertNotRetroactive(undefined, last));
  assert.doesNotThrow(() => MovementChronologyRules.assertNotRetroactive(last, last));
  assert.doesNotThrow(() =>
    MovementChronologyRules.assertNotRetroactive(last, "2026-01-10T10:00:00.001Z"),
  );
  assert.throws(
    () => MovementChronologyRules.assertNotRetroactive(last, "2026-01-10T09:59:59.999Z"),
    (error) =>
      error instanceof DomainError &&
      error instanceof MovementChronologyError &&
      error.name === "RetroactiveMovementDateError",
  );
});
