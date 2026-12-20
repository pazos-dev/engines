import test from "node:test";
import assert from "node:assert/strict";
import { money } from "@pazos-dev/money";
import {
  DomainError,
  PriceEntry,
  PriceEntryError,
  PricingError,
  SellableId,
} from "../../dist/index.js";

const UYU = money.Currency.create("UYU", 2);
const USD = money.Currency.create("USD", 2);

function amount(text = "10.25", currency = UYU) {
  return money.Money.fromDecimal(text, currency);
}

function instant(text) {
  return new Date(text);
}

function props(overrides = {}) {
  return {
    id: "entry-1",
    listId: "list-1",
    sellableId: SellableId.from("variant-1"),
    amount: amount(),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
    validTo: null,
    origin: "list",
    ...overrides,
  };
}

function assertPricingError(error, ErrorClass, name, code) {
  assert.ok(error instanceof DomainError, `expected DomainError, got ${error?.name}`);
  assert.ok(error instanceof PricingError, `expected PricingError, got ${error?.name}`);
  assert.ok(error instanceof ErrorClass, `expected ${ErrorClass.name}, got ${error?.name}`);
  assert.equal(error.name, name);
  assert.equal(error.code, code);
  return true;
}

test("PriceEntry: creates an immutable open entry and keeps defensive UTC dates", () => {
  const validFrom = instant("2026-01-01T00:00:00.000Z");
  const entry = PriceEntry.create(props({ validFrom, validTo: undefined }));

  assert.equal(entry.id, "entry-1");
  assert.equal(entry.listId, "list-1");
  assert.equal(entry.sellableId.equals(SellableId.from("variant-1")), true);
  assert.equal(entry.amount.equals(amount()), true);
  assert.equal(entry.amount.currency.equals(UYU), true);
  assert.equal(entry.currency.equals(UYU), true);
  assert.equal(entry.origin, "list");
  assert.equal(entry.validFrom.getTime(), validFrom.getTime());
  assert.equal(entry.validTo, undefined);
  assert.equal(entry.supersedesId, undefined);
  assert.equal(entry.isOpen, true);
  assert.equal(Object.isFrozen(entry), true);

  validFrom.setUTCFullYear(2030);
  assert.equal(entry.validFrom.getUTCFullYear(), 2026);
  const returned = entry.validFrom;
  returned.setUTCFullYear(2031);
  assert.equal(entry.validFrom.getUTCFullYear(), 2026);
  assert.equal(entry.validTo, undefined);
});

test("PriceEntry: accepts a bounded manual entry with supersedesId and zero amount", () => {
  const entry = PriceEntry.create(
    props({
      id: "entry-2",
      origin: "manual",
      amount: amount("0.00", USD),
      validTo: instant("2026-02-01T00:00:00.000Z"),
      supersedesId: "entry-1",
    }),
  );

  assert.equal(entry.origin, "manual");
  assert.equal(entry.amount.minorUnits, 0n);
  assert.equal(entry.currency.equals(USD), true);
  assert.equal(entry.validTo.getTime(), instant("2026-02-01T00:00:00.000Z").getTime());
  assert.equal(entry.supersedesId, "entry-1");
  assert.equal(entry.isOpen, false);
});

test("PriceEntry: rejects negative amounts but accepts zero", () => {
  assert.throws(
    () => PriceEntry.create(props({ amount: amount("-0.01") })),
    (error) => assertPricingError(error, PriceEntryError, "NegativePriceError", "NEGATIVE_PRICE"),
  );
  assert.equal(PriceEntry.create(props({ amount: amount("0") })).amount.minorUnits, 0n);
});

test("PriceEntry: rejects invalid validity windows and instants", () => {
  const cases = [
    {
      validFrom: instant("2026-01-01T00:00:00.000Z"),
      validTo: instant("2026-01-01T00:00:00.000Z"),
    },
    {
      validFrom: instant("2026-01-02T00:00:00.000Z"),
      validTo: instant("2026-01-01T00:00:00.000Z"),
    },
    { validFrom: new Date("invalid"), validTo: null },
    {
      validFrom: instant("2026-01-01T00:00:00.000Z"),
      validTo: new Date("invalid"),
    },
    { validFrom: "2026-01-01T00:00:00.000Z", validTo: null },
    { validFrom: instant("2026-01-01T00:00:00.000Z"), validTo: 123 },
  ];

  for (const invalid of cases) {
    assert.throws(
      () => PriceEntry.create(props(invalid)),
      (error) =>
        assertPricingError(
          error,
          PriceEntryError,
          "InvalidValidityWindowError",
          "INVALID_VALIDITY_WINDOW",
        ),
      JSON.stringify(invalid),
    );
  }
});

test("PriceEntry: rejects malformed fields", () => {
  const cases = [
    { id: "" },
    { id: " entry-1 " },
    { listId: "" },
    { listId: " list-1 " },
    { sellableId: "variant-1" },
    { amount: { minorUnits: 0n } },
    { origin: "offer" },
  ];

  for (const overrides of cases) {
    assert.throws(
      () => PriceEntry.create(props(overrides)),
      (error) =>
        assertPricingError(error, PriceEntryError, "InvalidPriceEntryError", "INVALID_PRICE_ENTRY"),
      String(overrides.id ?? String(overrides.amount ?? "")),
    );
  }

  for (const overrides of [
    { supersedesId: "" },
    { supersedesId: 3 },
    { id: "entry-1", supersedesId: "entry-1" },
  ]) {
    assert.throws(
      () => PriceEntry.create(props(overrides)),
      (error) =>
        assertPricingError(error, PriceEntryError, "InvalidSupersedesError", "INVALID_SUPERSEDES"),
      JSON.stringify(overrides),
    );
  }

  assert.throws(
    () => PriceEntry.create(null),
    (error) =>
      assertPricingError(error, PriceEntryError, "InvalidPriceEntryError", "INVALID_PRICE_ENTRY"),
  );
});

test("PriceEntry: closes an open validity once without moving or reopening it", () => {
  const entry = PriceEntry.create(props());
  const closedAt = instant("2026-03-01T00:00:00.000Z");

  const closed = entry.close(closedAt);

  assert.equal(entry.isOpen, true);
  assert.equal(entry.validTo, undefined);
  assert.equal(closed.isOpen, false);
  assert.equal(closed.validTo.getTime(), closedAt.getTime());
  assert.equal(closed.id, entry.id);
  assert.equal(closed.listId, entry.listId);
  assert.equal(closed.sellableId, entry.sellableId);
  assert.equal(closed.amount, entry.amount);
  assert.equal(closed.origin, entry.origin);
  assert.equal(closed.supersedesId, entry.supersedesId);
  assert.equal(Object.isFrozen(closed), true);

  for (const at of [instant("2026-03-02T00:00:00.000Z"), instant("2026-02-01T00:00:00.000Z")]) {
    assert.throws(
      () => closed.close(at),
      (error) =>
        assertPricingError(
          error,
          PriceEntryError,
          "ValidityAlreadyClosedError",
          "VALIDITY_ALREADY_CLOSED",
        ),
    );
  }
  assert.equal(closed.validTo.getTime(), closedAt.getTime());
});

test("PriceEntry: closing requires a valid instant strictly after validFrom", () => {
  const entry = PriceEntry.create(props());

  for (const invalid of [
    instant("2026-01-01T00:00:00.000Z"),
    instant("2025-12-31T23:59:59.999Z"),
    new Date("invalid"),
    "2026-03-01T00:00:00.000Z",
  ]) {
    assert.throws(
      () => entry.close(invalid),
      (error) =>
        assertPricingError(
          error,
          PriceEntryError,
          "InvalidValidityWindowError",
          "INVALID_VALIDITY_WINDOW",
        ),
    );
  }
  assert.equal(entry.isOpen, true);
  assert.equal(entry.close(instant("2026-01-01T00:00:00.001Z")).isOpen, false);
});
