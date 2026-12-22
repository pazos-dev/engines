import test from "node:test";
import assert from "node:assert/strict";

import {
  IdempotencyError,
  PurchaseCommands,
  PurchaseError,
  PurchaseQueries,
  QuoteCommands,
  QuoteError,
  RoundingPolicy,
  RoundingPolicySetting,
} from "../../dist/index.js";
import { assertDomainError, amount, dec } from "../support/fixtures.mjs";
import { NOW, purchaseDto, purchaseLine, quoteDto } from "../support/purchase-app-fixtures.mjs";
import { createFakeSales } from "../support/sales-fakes.mjs";
import { createFakePurchases } from "../support/purchase-fakes.mjs";

function costTax(rate = "0.02", id = "perception-2") {
  return {
    status: "taxed",
    definition: {
      taxDefinitionId: id,
      code: id.toUpperCase(),
      name: `Tax ${id}`,
      rate: dec(rate),
      purchaseTreatment: "cost",
    },
  };
}

test("purchase commands: direct purchase uses purchase policy, edits draft, closes and cancels", async () => {
  const sales = createFakeSales();
  const purchases = createFakePurchases();
  await sales.roundingPolicies.set(
    "purchase",
    new RoundingPolicySetting(
      "purchase",
      new RoundingPolicy({ mode: "DOWN", taxTiming: "per-tax" }),
    ),
  );
  const created = await PurchaseCommands.create(
    purchases.purchaseWriter,
    purchaseDto({
      id: "p-1",
      costComponents: [{ kind: "freight", amount: amount("0.05") }],
      lines: [purchaseLine("10.00", { taxes: [costTax()] })],
    }),
  );
  assert.equal(created.status, "draft");
  assert.equal(created.revision, 1);
  assert.equal(created.quoteId, null);
  assert.equal(created.calculation.totals.total.toDecimal(), "10.20");
  assert.equal(created.costBreakdown.totals.cost.toDecimal(), "10.25");

  const updated = await PurchaseCommands.update(
    purchases.purchaseReader,
    purchases.purchaseWriter,
    { purchaseId: "p-1", expectedRevision: 1, ...purchaseDto({ id: "p-1", price: "12.00" }) },
  );
  assert.equal(updated.revision, 2);
  assert.equal(updated.calculation.totals.total.toDecimal(), "12.00");
  await assert.rejects(
    () =>
      PurchaseCommands.update(purchases.purchaseReader, purchases.purchaseWriter, {
        purchaseId: "p-1",
        expectedRevision: 1,
        ...purchaseDto({ id: "p-1", price: "99.00" }),
      }),
    (error) => assertDomainError(error, "PurchaseRevisionConflictError", PurchaseError),
  );

  const confirmed = await PurchaseCommands.confirm(
    purchases.purchaseReader,
    purchases.purchaseWriter,
    sales.roundingPolicies,
    { purchaseId: "p-1", expectedRevision: updated.revision },
  );
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.roundingPolicy.mode, "DOWN");
  assert.equal(confirmed.roundingPolicy.taxTiming, "per-tax");
  await assert.rejects(
    () =>
      PurchaseCommands.update(purchases.purchaseReader, purchases.purchaseWriter, {
        purchaseId: "p-1",
        expectedRevision: confirmed.revision,
        ...purchaseDto({ id: "p-1", price: "1.00" }),
      }),
    (error) => assertDomainError(error, "InvalidPurchaseStateError", PurchaseError),
  );

  const closed = await PurchaseCommands.close(purchases.purchaseReader, purchases.purchaseWriter, {
    purchaseId: "p-1",
    expectedRevision: confirmed.revision,
  });
  assert.equal(closed.status, "closed");
  const second = await PurchaseCommands.create(
    purchases.purchaseWriter,
    purchaseDto({ id: "p-2", partyId: "supplier-2" }),
  );
  const cancelled = await PurchaseCommands.cancel(
    purchases.purchaseReader,
    purchases.purchaseWriter,
    { purchaseId: "p-2", expectedRevision: second.revision },
  );
  assert.equal(cancelled.status, "cancelled");

  await PurchaseCommands.create(
    purchases.purchaseWriter,
    purchaseDto({ id: "p-3", partyId: "supplier-1" }),
  );
  const page = await PurchaseQueries.list(purchases.purchaseReader, { limit: 2 });
  assert.deepEqual(
    page.items.map((entry) => entry.id),
    ["p-1", "p-2"],
  );
  assert.equal(page.nextCursor, "p-2");
  const next = await PurchaseQueries.list(purchases.purchaseReader, {
    limit: 2,
    after: page.nextCursor,
  });
  assert.deepEqual(
    next.items.map((entry) => entry.id),
    ["p-3"],
  );
  assert.equal(next.nextCursor, null);
  const byStatus = await PurchaseQueries.list(purchases.purchaseReader, {
    limit: 10,
    status: "closed",
  });
  assert.deepEqual(
    byStatus.items.map((entry) => entry.id),
    ["p-1"],
  );
  const byParty = await PurchaseQueries.list(purchases.purchaseReader, {
    limit: 10,
    partyId: "supplier-2",
  });
  assert.deepEqual(
    byParty.items.map((entry) => entry.id),
    ["p-2"],
  );
  assert.equal(await PurchaseQueries.get(purchases.purchaseReader, "missing"), null);
  await assert.rejects(
    () => PurchaseQueries.list(purchases.purchaseReader, { limit: 10, status: "bogus" }),
    (error) => assertDomainError(error, "InvalidPurchaseFilterError", PurchaseError),
  );
});

test("purchase conversion: accepted purchase quote converts once and replays idempotently", async () => {
  const sales = createFakeSales();
  const purchases = createFakePurchases();
  const ready = async (id, direction = "purchase") => {
    const created = await QuoteCommands.create(
      sales.quoteWriter,
      quoteDto({
        id,
        direction,
        roundingPolicy: new RoundingPolicy({ mode: "HALF_EVEN" }),
        lines: [
          purchaseLine("10.00", {
            unitPrice: {
              kind: "manual",
              appliedPrice: amount("9.00"),
              referencePrice: amount("10.00"),
              priceOverride: { actorId: "buyer-1", reason: "negotiated" },
            },
            taxes: [costTax("0.02", "perception-2")],
          }),
        ],
      }),
    );
    const sent = await QuoteCommands.send(sales.quoteReader, sales.quoteWriter, {
      quoteId: id,
      expectedRevision: created.revision,
    });
    return QuoteCommands.accept(sales.quoteReader, sales.quoteWriter, {
      quoteId: id,
      expectedRevision: sent.revision,
      now: NOW,
    });
  };
  const accepted = await ready("q-purchase");
  const purchase = await PurchaseCommands.convertQuote(
    sales.quoteReader,
    purchases.purchaseReader,
    purchases.purchaseWriter,
    sales.idempotency,
    { quoteId: accepted.id, purchaseId: "purchase-1" },
  );
  assert.equal(purchase.status, "draft");
  assert.equal(purchase.quoteId, "q-purchase");
  assert.equal(purchase.roundingPolicy.mode, "HALF_EVEN");
  assert.equal(purchase.calculation.totals.total.toDecimal(), "9.18");
  assert.equal(purchase.calculation.lines[0].price.override.actorId, "buyer-1");
  assert.equal(purchase.calculation.lines[0].price.override.reason, "negotiated");
  assert.equal(purchase.calculation.lines[0].price.override.referencePrice.toDecimal(), "10.00");
  assert.equal(purchase.calculation.lines[0].taxes[0].purchaseTreatment, "cost");
  assert.equal(purchase.costBreakdown.totals.nonRecoverableTaxes.toDecimal(), "0.18");
  assert.equal(purchase.costBreakdown.totals.cost.toDecimal(), "9.18");

  const inserts = purchases.stats.purchaseInserts;
  const replay = await PurchaseCommands.convertQuote(
    sales.quoteReader,
    purchases.purchaseReader,
    purchases.purchaseWriter,
    sales.idempotency,
    { quoteId: accepted.id, purchaseId: "purchase-1", idempotencyKey: "key-1" },
  );
  assert.equal(replay.id, "purchase-1");
  assert.equal(purchases.stats.purchaseInserts, inserts);
  const replayKey = await PurchaseCommands.convertQuote(
    sales.quoteReader,
    purchases.purchaseReader,
    purchases.purchaseWriter,
    sales.idempotency,
    { quoteId: accepted.id, purchaseId: "purchase-1", idempotencyKey: "key-1" },
  );
  assert.equal(replayKey.id, "purchase-1");
  assert.equal(purchases.stats.purchaseInserts, inserts);
  await assert.rejects(
    () =>
      PurchaseCommands.convertQuote(
        sales.quoteReader,
        purchases.purchaseReader,
        purchases.purchaseWriter,
        sales.idempotency,
        { quoteId: accepted.id, purchaseId: "purchase-other" },
      ),
    (error) => assertDomainError(error, "QuoteAlreadyConvertedError", QuoteError),
  );
  await assert.rejects(
    () =>
      PurchaseCommands.convertQuote(
        sales.quoteReader,
        purchases.purchaseReader,
        purchases.purchaseWriter,
        sales.idempotency,
        { quoteId: accepted.id, purchaseId: "purchase-b", idempotencyKey: "key-1" },
      ),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
  );

  const saleQuote = await ready("q-sale", "sale");
  await assert.rejects(
    () =>
      PurchaseCommands.convertQuote(
        sales.quoteReader,
        purchases.purchaseReader,
        purchases.purchaseWriter,
        sales.idempotency,
        { quoteId: saleQuote.id, purchaseId: "purchase-x" },
      ),
    (error) => assertDomainError(error, "QuoteDirectionNotConvertibleError", QuoteError),
  );
  await assert.rejects(
    () =>
      PurchaseCommands.convertQuote(
        sales.quoteReader,
        purchases.purchaseReader,
        purchases.purchaseWriter,
        sales.idempotency,
        { quoteId: "missing-quote", purchaseId: "purchase-y" },
      ),
    (error) => assertDomainError(error, "QuoteNotFoundError", QuoteError),
  );
});
