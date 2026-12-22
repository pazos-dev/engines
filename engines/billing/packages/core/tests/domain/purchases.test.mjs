import test from "node:test";
import assert from "node:assert/strict";

import {
  Purchase,
  PurchaseError,
  PurchaseLine,
  RoundingPolicy,
  ValidityWindow,
} from "../../dist/index.js";
import { USD, UYU, amount, assertDomainError, dec, exchangeRate } from "../support/fixtures.mjs";
import { purchaseFields, purchaseLine, purchaseLineInput } from "../support/purchase-fixtures.mjs";

test("Purchase: draft revision, confirm freezes policy and controls close/cancel", () => {
  const draft = new Purchase(purchaseFields());
  assert.equal(draft.status, "draft");
  assert.equal(draft.revision, 1);
  assert.equal(draft.quoteId, null);
  assert.equal(Object.isFrozen(draft), true);

  const updated = draft.update(1, {
    counterparty: draft.counterparty,
    currency: UYU,
    pricesIncludeTaxes: false,
    roundingPolicy: draft.roundingPolicy,
    globalDiscount: null,
    costComponents: [],
    lines: [purchaseLine("20.00")],
  });
  assert.equal(updated.revision, 2);
  assert.equal(updated.calculation.totals.total.toDecimal(), "20.00");
  assert.throws(
    () =>
      draft.update(2, {
        counterparty: draft.counterparty,
        currency: UYU,
        pricesIncludeTaxes: false,
        roundingPolicy: draft.roundingPolicy,
        globalDiscount: null,
        costComponents: [],
        lines: draft.lines,
      }),
    (error) => assertDomainError(error, "PurchaseRevisionConflictError", PurchaseError),
  );

  const confirmed = updated.confirm(
    updated.revision,
    new RoundingPolicy({ mode: "HALF_EVEN", taxTiming: "per-tax" }),
  );
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.roundingPolicy.mode, "HALF_EVEN");
  assert.equal(confirmed.roundingPolicy.taxTiming, "per-tax");
  assert.throws(
    () =>
      confirmed.update(confirmed.revision, {
        counterparty: confirmed.counterparty,
        currency: UYU,
        pricesIncludeTaxes: false,
        roundingPolicy: confirmed.roundingPolicy,
        globalDiscount: null,
        costComponents: [],
        lines: confirmed.lines,
      }),
    (error) => assertDomainError(error, "InvalidPurchaseStateError", PurchaseError),
  );
  assert.throws(
    () => confirmed.confirm(confirmed.revision, new RoundingPolicy()),
    (error) => assertDomainError(error, "InvalidPurchaseStateError", PurchaseError),
  );
  assert.throws(
    () => confirmed.cancel(confirmed.revision, { receipts: 1, invoices: 0 }),
    (error) => assertDomainError(error, "PurchaseHasDownstreamEffectsError", PurchaseError),
  );
  assert.throws(
    () => confirmed.cancel(confirmed.revision, { receipts: 0, invoices: 1 }),
    (error) => assertDomainError(error, "PurchaseHasDownstreamEffectsError", PurchaseError),
  );

  const cancelled = confirmed.cancel(confirmed.revision);
  assert.equal(cancelled.status, "cancelled");
  const closed = confirmed.close(confirmed.revision);
  assert.equal(closed.status, "closed");
  assert.throws(
    () => closed.close(closed.revision),
    (error) => assertDomainError(error, "InvalidPurchaseStateError", PurchaseError),
  );
  assert.throws(
    () => closed.cancel(closed.revision),
    (error) => assertDomainError(error, "InvalidPurchaseStateError", PurchaseError),
  );

  const direct = new Purchase(purchaseFields({ id: "purchase-2", quoteId: "quote-9" }));
  assert.equal(direct.quoteId, "quote-9");
  const draftCancelled = direct.cancel(direct.revision);
  assert.equal(draftCancelled.status, "cancelled");
  assert.throws(
    () => new Purchase(purchaseFields({ id: "purchase-3", quoteId: " " })),
    (error) => assertDomainError(error, "InvalidPurchaseQuoteIdError", PurchaseError),
  );
  assert.throws(
    () => new Purchase(purchaseFields({ id: " ", quoteId: null })),
    (error) => assertDomainError(error, "InvalidPurchaseIdError", PurchaseError),
  );
});

test("Purchase: negotiated prices keep override trace and conversion snapshots", () => {
  const validity = new ValidityWindow({
    validFrom: new Date("2026-01-01T00:00:00.000Z"),
    validUntil: new Date("2026-02-01T00:00:00.000Z"),
  });
  const rate = exchangeRate(USD, UYU, "40.5");
  const purchase = new Purchase(
    purchaseFields({
      lines: [
        new PurchaseLine({
          lineId: "l1",
          kind: "product",
          sellableId: "prod-1",
          quantity: dec("2"),
          unitPrice: {
            kind: "reference",
            source: "offer",
            referenceId: "offer-1",
            validity,
            referencePrice: amount("10.00", USD),
            conversion: { exchangeRate: rate, source: "central", validity },
            priceOverride: { actorId: "buyer-1", reason: "negotiated" },
          },
        }),
        new PurchaseLine({
          lineId: "l2",
          kind: "manual-service",
          description: "Assembly",
          quantity: dec("1"),
          unitPrice: {
            kind: "manual",
            appliedPrice: amount("7.50"),
            referencePrice: amount("8.00"),
            priceOverride: { actorId: "buyer-2", reason: "deal" },
          },
        }),
      ],
    }),
  );
  const price = purchase.calculation.lines[0].price;
  assert.equal(price.reference.source, "offer");
  assert.equal(price.reference.referenceId, "offer-1");
  assert.equal(
    price.reference.validity.validUntil.toISOString(),
    validity.validUntil.toISOString(),
  );
  assert.equal(price.conversion.exchangeRate.factor.toDecimal(), "40.5");
  assert.equal(price.conversion.source, "central");
  assert.equal(price.sourceAmount.currency.code, "USD");
  assert.equal(price.applied.toDecimal(), "405.00");
  assert.equal(price.override.actorId, "buyer-1");
  assert.equal(price.override.reason, "negotiated");
  assert.equal(price.override.referencePrice.toDecimal(), "10.00");
  assert.equal(purchase.calculation.lines[1].price.override.actorId, "buyer-2");
  assert.equal(purchase.calculation.lines[1].price.applied.toDecimal(), "7.50");
  assert.equal(Object.isFrozen(purchase.lines[0]), true);
  assert.equal(Object.isFrozen(purchase.calculation.lines[0].price), true);

  assert.throws(
    () =>
      new PurchaseLine({
        ...purchaseLineInput("10.00", { kind: "service", sellableId: "svc-1" }),
        unitPrice: {
          kind: "manual",
          appliedPrice: amount("9.00"),
          priceOverride: undefined,
        },
      }),
    (error) => assertDomainError(error, "PriceOverrideRequiredError", PurchaseError),
  );
  assert.throws(
    () =>
      new PurchaseLine(
        purchaseLineInput("10.00", {
          lineId: "l1",
          kind: "service",
          sellableId: "svc-1",
          unitPrice: {
            kind: "reference",
            source: "list",
            referencePrice: amount("10.00"),
            appliedPrice: amount("9.00"),
          },
        }),
      ),
    (error) => assertDomainError(error, "PriceOverrideRequiredError", PurchaseError),
  );
});
