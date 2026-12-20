import test from "node:test";
import assert from "node:assert/strict";
import { money } from "@pazos-dev/money";
import { DomainError, Offer, OfferError, PricingError, SellableId } from "../../dist/index.js";

const UYU = money.Currency.create("UYU", 2);

function amount(text = "25.00") {
  return money.Money.fromDecimal(text, UYU);
}

function instant(text) {
  return new Date(text);
}

function props(overrides = {}) {
  return {
    id: "offer-1",
    sellableId: SellableId.from("variant-1"),
    amount: amount(),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
    validTo: null,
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

test("Offer: creates an immutable open offer without a price list", () => {
  const offer = Offer.create(props({ validTo: undefined }));

  assert.equal(offer.id, "offer-1");
  assert.equal(offer.sellableId.equals(SellableId.from("variant-1")), true);
  assert.equal(offer.amount.equals(amount()), true);
  assert.equal(offer.currency.equals(UYU), true);
  assert.equal(offer.validFrom.getTime(), instant("2026-01-01T00:00:00.000Z").getTime());
  assert.equal(offer.validTo, undefined);
  assert.equal(offer.supersedesId, undefined);
  assert.equal(offer.isOpen, true);
  assert.equal("listId" in offer, false);
  assert.equal(Object.isFrozen(offer), true);
});

test("Offer: accepts zero amount, bounded windows and supersedesId", () => {
  const offer = Offer.create(
    props({
      amount: amount("0.00"),
      validTo: instant("2026-02-01T00:00:00.000Z"),
      supersedesId: "offer-0",
    }),
  );

  assert.equal(offer.amount.minorUnits, 0n);
  assert.equal(offer.validTo.getTime(), instant("2026-02-01T00:00:00.000Z").getTime());
  assert.equal(offer.supersedesId, "offer-0");
  assert.equal(offer.isOpen, false);
});

test("Offer: rejects negative amounts, invalid windows and malformed fields", () => {
  assert.throws(
    () => Offer.create(props({ amount: amount("-5.00") })),
    (error) => assertPricingError(error, OfferError, "NegativePriceError", "NEGATIVE_PRICE"),
  );

  const windowCases = [
    {
      validFrom: instant("2026-01-01T00:00:00.000Z"),
      validTo: instant("2026-01-01T00:00:00.000Z"),
    },
    {
      validFrom: instant("2026-01-02T00:00:00.000Z"),
      validTo: instant("2026-01-01T00:00:00.000Z"),
    },
    { validFrom: new Date("invalid"), validTo: null },
    { validFrom: instant("2026-01-01T00:00:00.000Z"), validTo: new Date("invalid") },
  ];
  for (const invalid of windowCases) {
    assert.throws(
      () => Offer.create(props(invalid)),
      (error) =>
        assertPricingError(
          error,
          OfferError,
          "InvalidValidityWindowError",
          "INVALID_VALIDITY_WINDOW",
        ),
    );
  }

  const fieldCases = [
    null,
    { id: "" },
    { id: " offer-1 " },
    { sellableId: "variant-1" },
    { amount: { minorUnits: 0n } },
  ];
  for (const overrides of fieldCases) {
    assert.throws(
      () => Offer.create(overrides === null ? null : props(overrides)),
      (error) => assertPricingError(error, OfferError, "InvalidOfferError", "INVALID_OFFER"),
    );
  }

  for (const overrides of [
    { supersedesId: "" },
    { supersedesId: 9 },
    { id: "offer-1", supersedesId: "offer-1" },
  ]) {
    assert.throws(
      () => Offer.create(props(overrides)),
      (error) =>
        assertPricingError(error, OfferError, "InvalidSupersedesError", "INVALID_SUPERSEDES"),
    );
  }
});

test("Offer: closes an open validity once and never moves it", () => {
  const offer = Offer.create(props());
  const closedAt = instant("2026-02-15T12:00:00.000Z");
  const closed = offer.close(closedAt);

  assert.equal(offer.isOpen, true);
  assert.equal(closed.isOpen, false);
  assert.equal(closed.validTo.getTime(), closedAt.getTime());
  assert.equal(closed.amount, offer.amount);
  assert.equal(closed.sellableId, offer.sellableId);

  assert.throws(
    () => closed.close(instant("2026-03-01T00:00:00.000Z")),
    (error) =>
      assertPricingError(
        error,
        OfferError,
        "ValidityAlreadyClosedError",
        "VALIDITY_ALREADY_CLOSED",
      ),
  );

  for (const invalid of [
    instant("2026-01-01T00:00:00.000Z"),
    instant("2025-12-31T23:59:59.999Z"),
    new Date("invalid"),
  ]) {
    assert.throws(
      () => offer.close(invalid),
      (error) =>
        assertPricingError(
          error,
          OfferError,
          "InvalidValidityWindowError",
          "INVALID_VALIDITY_WINDOW",
        ),
    );
  }
});
