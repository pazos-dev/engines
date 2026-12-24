import test from "node:test";
import assert from "node:assert/strict";

import {
  PartySnapshot,
  PartySnapshotError,
  Quote,
  QuoteError,
  QuoteLine,
} from "../../dist/index.js";
import { UYU, amount, dec } from "../support/fixtures.mjs";
import {
  NOW,
  VALID_UNTIL,
  assertDomainError,
  lineInput,
  party,
  quoteFields,
} from "../support/sales-fixtures.mjs";

test("PartySnapshot: trims text, freezes and rejects invalid fields", () => {
  const snapshot = party({ taxId: " 123 ", taxCondition: "responsable", address: " Av 1 " });
  assert.equal(snapshot.partyId, "party-1");
  assert.equal(snapshot.name, "ACME");
  assert.equal(snapshot.taxId, "123");
  assert.equal(snapshot.taxCondition, "responsable");
  assert.equal(snapshot.address, "Av 1");
  assert.equal(Object.isFrozen(snapshot), true);

  for (const [props, name] of [
    [{ partyId: " ", name: "A" }, "InvalidPartyIdError"],
    [{ partyId: "p", name: "" }, "InvalidPartyNameError"],
    [{ partyId: "p", name: "A", taxId: " " }, "InvalidPartyFieldError"],
  ]) {
    assert.throws(
      () => new PartySnapshot(props),
      (error) => assertDomainError(error, name, PartySnapshotError),
    );
  }
});

test("Quote: freezes calculation, preserves override trace and rejects missing override data", () => {
  const manual = {
    lineId: "l1",
    kind: "service",
    sellableId: "svc-1",
    quantity: dec("2"),
    unitPrice: {
      kind: "manual",
      appliedPrice: amount("9.00"),
      referencePrice: amount("10.00"),
      priceOverride: { actorId: " actor-1 ", reason: " negotiated " },
    },
  };
  const line = new QuoteLine(manual);
  const quote = new Quote(quoteFields({ lines: [line] }));
  const price = quote.calculation.lines[0].price;

  assert.equal(price.kind, "manual");
  assert.equal(price.applied.toDecimal(), "9.00");
  assert.equal(price.sourceAmount.toDecimal(), "9.00");
  assert.equal(price.override.source, "manual");
  assert.equal(price.override.referencePrice.toDecimal(), "10.00");
  assert.equal(price.override.actorId, "actor-1");
  assert.equal(price.override.reason, "negotiated");
  assert.equal(Object.isFrozen(quote), true);
  assert.equal(Object.isFrozen(quote.lines), true);
  assert.equal(Object.isFrozen(quote.calculation), true);
  assert.equal(Object.isFrozen(price), true);
  assert.equal(quote.calculation.totals.total.minorUnits, 1800n);

  const overriddenReference = new QuoteLine({
    lineId: "l2",
    kind: "service",
    sellableId: "svc-1",
    quantity: dec("1"),
    unitPrice: {
      kind: "reference",
      source: "list",
      referenceId: "list-1",
      referencePrice: amount("10.00"),
      appliedPrice: amount("8.50"),
      priceOverride: { actorId: "actor-2", reason: "promo" },
    },
  });
  const referenceQuote = new Quote(quoteFields({ lines: [overriddenReference] }));
  assert.equal(referenceQuote.calculation.lines[0].price.reference.source, "list");
  assert.equal(
    referenceQuote.calculation.lines[0].price.override.referencePrice.toDecimal(),
    "10.00",
  );
  assert.equal(referenceQuote.calculation.lines[0].price.applied.toDecimal(), "8.50");

  assert.throws(
    () =>
      new QuoteLine({
        lineId: "l3",
        kind: "service",
        sellableId: "svc-1",
        quantity: dec("1"),
        unitPrice: {
          kind: "reference",
          source: "list",
          referencePrice: amount("10.00"),
          appliedPrice: amount("9.00"),
        },
      }),
    (error) => assertDomainError(error, "PriceOverrideRequiredError", QuoteError),
  );
  assert.throws(
    () =>
      new QuoteLine({
        lineId: "l4",
        kind: "service",
        sellableId: "svc-1",
        quantity: dec("1"),
        unitPrice: {
          kind: "manual",
          appliedPrice: amount("9.00"),
          priceOverride: { actorId: " ", reason: "why" },
        },
      }),
    (error) => assertDomainError(error, "InvalidPriceOverrideError", QuoteError),
  );
  assert.throws(
    () => new Quote(quoteFields({ lines: [] })),
    (error) => assertDomainError(error, "InvalidQuoteLineError", QuoteError),
  );
});

test("Quote: enforces revision, transitions, expiry and revision preservation", () => {
  const draft = new Quote(quoteFields());
  assert.equal(draft.status, "draft");
  assert.equal(draft.revision, 1);

  const updated = draft.update(1, {
    counterparty: draft.counterparty,
    currency: UYU,
    pricesIncludeTaxes: false,
    validUntil: VALID_UNTIL,
    roundingPolicy: draft.roundingPolicy,
    globalDiscount: null,
    lines: [new QuoteLine(lineInput("12.00"))],
  });
  assert.equal(updated.revision, 2);
  assert.equal(updated.calculation.totals.total.minorUnits, 1200n);
  assert.throws(
    () =>
      draft.update(2, {
        counterparty: draft.counterparty,
        currency: UYU,
        pricesIncludeTaxes: false,
        validUntil: VALID_UNTIL,
        roundingPolicy: draft.roundingPolicy,
        globalDiscount: null,
        lines: draft.lines,
      }),
    (error) => assertDomainError(error, "QuoteRevisionConflictError", QuoteError),
  );

  const sent = updated.send(2);
  assert.equal(sent.status, "sent");
  assert.throws(
    () => updated.send(1),
    (error) => assertDomainError(error, "QuoteRevisionConflictError", QuoteError),
  );
  assert.throws(
    () => sent.send(2),
    (error) => assertDomainError(error, "QuoteRevisionConflictError", QuoteError),
  );
  assert.equal(updated.status, "draft");
  const accepted = sent.accept(sent.revision, NOW);
  assert.equal(accepted.status, "accepted");
  assert.throws(
    () => accepted.reject(accepted.revision),
    (error) => assertDomainError(error, "InvalidQuoteStateError", QuoteError),
  );
  assert.throws(
    () => accepted.cancel(accepted.revision),
    (error) => assertDomainError(error, "InvalidQuoteStateError", QuoteError),
  );

  const expiring = new Quote(quoteFields({ id: "quote-2", validUntil: NOW }));
  const sentExpiring = expiring.send(1);
  assert.throws(
    () => sentExpiring.accept(sentExpiring.revision, NOW),
    (error) => assertDomainError(error, "QuoteExpiredError", QuoteError),
  );
  assert.throws(
    () => sentExpiring.markExpired(sentExpiring.revision, new Date(NOW.getTime() - 1)),
    (error) => assertDomainError(error, "QuoteNotExpiredError", QuoteError),
  );
  const expired = sentExpiring.markExpired(sentExpiring.revision, NOW);
  assert.equal(expired.status, "expired");

  const revised = sent.revise(sent.revision);
  assert.equal(revised.status, "draft");
  assert.equal(revised.revision, sent.revision + 1);
  assert.equal(
    revised.calculation.totals.total.minorUnits,
    sent.calculation.totals.total.minorUnits,
  );
  assert.equal(revised.validUntil.toISOString(), VALID_UNTIL.toISOString());
  assert.throws(
    () => sent.revise(sent.revision + 5),
    (error) => assertDomainError(error, "QuoteRevisionConflictError", QuoteError),
  );
  assert.throws(
    () => accepted.revise(accepted.revision),
    (error) => assertDomainError(error, "InvalidQuoteStateError", QuoteError),
  );

  assert.equal(sent.cancel(sent.revision).status, "cancelled");
  assert.equal(draft.cancel(draft.revision).status, "cancelled");
  assert.throws(
    () => expired.reject(expired.revision),
    (error) => assertDomainError(error, "InvalidQuoteStateError", QuoteError),
  );
});
