import test from "node:test";
import assert from "node:assert/strict";

import {
  DomainError,
  Quote,
  QuoteError,
  QuoteLine,
  RoundingPolicy,
  Sale,
  SaleError,
  SaleLine,
} from "../../dist/index.js";
import { UYU, amount, dec } from "../support/fixtures.mjs";
import {
  assertDomainError,
  lineInput,
  quoteFields,
  saleFields,
} from "../support/sales-fixtures.mjs";

test("Sale: confirms with policy, freezes snapshots and controls close/cancel", () => {
  const draft = new Sale(saleFields());
  assert.equal(draft.status, "draft");
  const updated = draft.update(1, {
    counterparty: draft.counterparty,
    currency: UYU,
    pricesIncludeTaxes: false,
    roundingPolicy: draft.roundingPolicy,
    globalDiscount: null,
    lines: draft.lines,
  });
  assert.equal(updated.revision, 2);
  assert.throws(
    () =>
      draft.update(2, {
        counterparty: draft.counterparty,
        currency: UYU,
        pricesIncludeTaxes: false,
        roundingPolicy: draft.roundingPolicy,
        globalDiscount: null,
        lines: draft.lines,
      }),
    (error) => assertDomainError(error, "SaleRevisionConflictError", SaleError),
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
        lines: confirmed.lines,
      }),
    (error) => assertDomainError(error, "InvalidSaleStateError", SaleError),
  );
  assert.throws(
    () => confirmed.confirm(confirmed.revision, new RoundingPolicy()),
    (error) => assertDomainError(error, "InvalidSaleStateError", SaleError),
  );
  assert.throws(
    () => confirmed.cancel(confirmed.revision, { invoices: 0, deliveries: 1 }),
    (error) => assertDomainError(error, "SaleHasDownstreamEffectsError", SaleError),
  );
  const cancelled = confirmed.cancel(confirmed.revision);
  assert.equal(cancelled.status, "cancelled");
  const closed = confirmed.close(confirmed.revision);
  assert.equal(closed.status, "closed");
  assert.throws(
    () => closed.close(closed.revision),
    (error) => assertDomainError(error, "InvalidSaleStateError", SaleError),
  );
  assert.throws(
    () => closed.cancel(closed.revision),
    (error) => assertDomainError(error, "InvalidSaleStateError", SaleError),
  );

  const direct = new Sale(saleFields({ id: "sale-2", quoteId: "quote-9" }));
  assert.equal(direct.quoteId, "quote-9");
  assert.throws(
    () => new Sale(saleFields({ id: "sale-3", quoteId: " " })),
    (error) => assertDomainError(error, "InvalidSaleQuoteIdError", SaleError),
  );
  assert.throws(
    () => new Sale(saleFields({ id: " ", quoteId: null })),
    (error) => assertDomainError(error, "InvalidSaleIdError", SaleError),
  );
});

test("Quote and Sale reject invalid line kinds, quantities and global discount shapes", () => {
  assert.throws(
    () =>
      new QuoteLine({
        lineId: "l1",
        kind: "charge",
        quantity: dec("1"),
        unitPrice: { kind: "reference", source: "list", referencePrice: amount("1.00") },
      }),
    (error) => assertDomainError(error, "InvalidQuoteLineError", QuoteError),
  );
  assert.throws(
    () =>
      new Quote(
        quoteFields({
          globalDiscount: { kind: "amount", amount: amount("99.00") },
        }),
      ),
    (error) => error instanceof DomainError,
  );
  assert.throws(
    () =>
      new Sale(
        saleFields({
          lines: [
            new SaleLine({
              lineId: "l1",
              kind: "service",
              sellableId: "svc",
              quantity: dec("0"),
              unitPrice: { kind: "reference", source: "list", referencePrice: amount("1.00") },
            }),
          ],
        }),
      ),
    (error) => error instanceof DomainError,
  );
  assert.throws(
    () =>
      new Quote(
        quoteFields({
          lines: [new QuoteLine(lineInput("1.00")), new QuoteLine(lineInput("2.00"))],
        }),
      ),
    (error) => assertDomainError(error, "InvalidQuoteLineError", QuoteError),
  );
});
