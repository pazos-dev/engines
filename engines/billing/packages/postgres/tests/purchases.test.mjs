import test from "node:test";
import assert from "node:assert/strict";

import {
  PurchaseCommands,
  PurchaseQueries,
  QuoteCommands,
  RoundingPolicy,
  RoundingPolicySetting,
} from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import {
  dec,
  manualPurchaseLine,
  money,
  purchaseDto,
  purchaseLine,
  purchaseQuoteDto,
} from "./support/purchases.mjs";

const NOW = new Date("2026-01-15T00:00:00.000Z");

function costTax() {
  return {
    status: "taxed",
    definition: {
      taxDefinitionId: "perception-2",
      code: "PERC2",
      name: "Percepcion 2%",
      rate: dec("0.02"),
      purchaseTreatment: "cost",
    },
  };
}

test("purchases postgres: purchase quote conversion, confirmation and cost breakdown round-trip", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const created = await db.unitOfWork.run(a, () =>
      QuoteCommands.create(
        db.quoteWriter,
        purchaseQuoteDto({
          id: "q-purchase-life",
          roundingPolicy: new RoundingPolicy({ mode: "HALF_EVEN", taxTiming: "per-tax" }),
        }),
      ),
    );
    const sent = await db.unitOfWork.run(a, () =>
      QuoteCommands.send(db.quoteReader, db.quoteWriter, {
        quoteId: created.id,
        expectedRevision: created.revision,
      }),
    );
    const accepted = await db.unitOfWork.run(a, () =>
      QuoteCommands.accept(db.quoteReader, db.quoteWriter, {
        quoteId: sent.id,
        expectedRevision: sent.revision,
        now: NOW,
      }),
    );
    const converted = await db.unitOfWork.run(a, () =>
      PurchaseCommands.convertQuote(
        db.quoteReader,
        db.purchaseReader,
        db.purchaseWriter,
        db.idempotency,
        {
          quoteId: accepted.id,
          purchaseId: "p-life",
        },
      ),
    );
    assert.equal(converted.status, "draft");
    assert.equal(converted.quoteId, "q-purchase-life");
    assert.equal(converted.roundingPolicy.mode, "HALF_EVEN");
    assert.equal(converted.calculation.totals.total.toDecimal(), "10.00");

    const confirmed = await db.unitOfWork.run(a, () =>
      PurchaseCommands.confirm(db.purchaseReader, db.purchaseWriter, db.roundingPolicies, {
        purchaseId: converted.id,
        expectedRevision: converted.revision,
      }),
    );
    assert.equal(confirmed.status, "confirmed");
    assert.equal(confirmed.roundingPolicy.mode, "HALF_EVEN");
    assert.equal(confirmed.roundingPolicy.taxTiming, "per-tax");
    const closed = await db.unitOfWork.run(a, () =>
      PurchaseCommands.close(db.purchaseReader, db.purchaseWriter, {
        purchaseId: confirmed.id,
        expectedRevision: confirmed.revision,
      }),
    );
    assert.equal(closed.status, "closed");

    const roundTrip = await db.unitOfWork.run(a, () =>
      PurchaseQueries.get(db.purchaseReader, "p-life"),
    );
    assert.equal(roundTrip.status, "closed");
    assert.equal(roundTrip.quoteId, "q-purchase-life");
    assert.equal(roundTrip.calculation.totals.total.toDecimal(), "10.00");
    assert.equal(roundTrip.costBreakdown.totals.cost.toDecimal(), "10.00");
    assert.equal(roundTrip.lines[0].chargeKind, null);

    const stored = await admin.query(
      `select p.quote_id,
              p.cost_breakdown->'totals'->'cost'->>'minorUnits' as cost_minor,
              p.cost_components::text as components,
              l.line_data->>'kind' as line_kind
         from billing.purchases p
         join billing.purchase_lines l
           on l.company_id = p.company_id and l.purchase_id = p.id
        where p.company_id = 'company-a' and p.id = 'p-life'`,
    );
    assert.equal(stored.rows.length, 1);
    assert.equal(stored.rows[0].quote_id, "q-purchase-life");
    assert.equal(stored.rows[0].cost_minor, "1000");
    assert.equal(stored.rows[0].components, "[]");
    assert.equal(stored.rows[0].line_kind, "product");
    const counts = await admin.query(
      `select
         (select count(*)::int from billing.purchases where company_id = 'company-a') as purchases,
         (select count(*)::int from billing.purchase_lines where company_id = 'company-a') as lines`,
    );
    assert.deepEqual(counts.rows[0], { purchases: 1, lines: 1 });
  });
});

test("purchases postgres: direct purchase keeps negotiated price, cost components and stored policy", async () => {
  await withDatabase(async ({ app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await db.unitOfWork.run(a, () =>
      db.roundingPolicies.set(
        new RoundingPolicySetting(
          "purchase",
          new RoundingPolicy({ mode: "DOWN", taxTiming: "per-tax" }),
        ),
      ),
    );
    const created = await db.unitOfWork.run(a, () =>
      PurchaseCommands.create(
        db.purchaseWriter,
        purchaseDto({
          id: "p-direct",
          costComponents: [
            { kind: "freight", amount: money("1.00") },
            { kind: "insurance", amount: money("0.02"), lineId: "l2" },
          ],
          lines: [
            manualPurchaseLine("2.00", "2.50", {
              lineId: "l1",
              quantity: dec("3"),
              taxes: [costTax()],
            }),
            purchaseLine("3.00", { lineId: "l2" }),
            purchaseLine("1.00", {
              lineId: "l3",
              kind: "charge",
              description: "Supplier perception",
              chargeKind: "perception",
            }),
          ],
        }),
      ),
    );
    assert.equal(created.quoteId, null);
    assert.equal(created.calculation.totals.total.toDecimal(), "10.12");
    assert.equal(created.costBreakdown.totals.recoverableTaxes.toDecimal(), "0.00");
    assert.equal(created.costBreakdown.totals.nonRecoverableTaxes.toDecimal(), "0.12");
    assert.equal(created.costBreakdown.totals.costComponents.toDecimal(), "1.02");
    assert.equal(created.costBreakdown.totals.cost.toDecimal(), "11.14");
    assert.equal(created.lines[2].chargeKind, "perception");
    const confirmed = await db.unitOfWork.run(a, () =>
      PurchaseCommands.confirm(db.purchaseReader, db.purchaseWriter, db.roundingPolicies, {
        purchaseId: created.id,
        expectedRevision: created.revision,
      }),
    );
    assert.equal(confirmed.roundingPolicy.mode, "DOWN");
    assert.equal(confirmed.roundingPolicy.taxTiming, "per-tax");

    const roundTrip = await db.unitOfWork.run(a, () =>
      PurchaseQueries.get(db.purchaseReader, "p-direct"),
    );
    assert.equal(roundTrip.status, "confirmed");
    assert.equal(roundTrip.calculation.lines[0].price.override.actorId, "buyer-1");
    assert.equal(roundTrip.calculation.lines[0].price.override.reason, "negotiated");
    assert.equal(roundTrip.calculation.lines[0].price.override.referencePrice.toDecimal(), "2.50");
    assert.equal(roundTrip.costBreakdown.lines[0].costComponents.toDecimal(), "0.67");
    assert.equal(roundTrip.costBreakdown.lines[1].costComponents.toDecimal(), "0.35");
    assert.equal(roundTrip.costBreakdown.lines[2].costComponents.toDecimal(), "0.00");
    assert.equal(roundTrip.costBreakdown.lines[0].cost.toDecimal(), "6.79");
    assert.equal(roundTrip.costBreakdown.lines[1].cost.toDecimal(), "3.35");
    assert.equal(roundTrip.costBreakdown.lines[2].cost.toDecimal(), "1.00");
    assert.equal(roundTrip.lines[2].chargeKind, "perception");
    assert.equal(roundTrip.costComponents.length, 2);
  });
});

test("purchases postgres: keyset lists order deterministically and filter by status/party", async () => {
  await withDatabase(async ({ app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await db.unitOfWork.run(a, async () => {
      await PurchaseCommands.create(db.purchaseWriter, purchaseDto({ id: "p-1", partyId: "s1" }));
      const p2 = await PurchaseCommands.create(
        db.purchaseWriter,
        purchaseDto({ id: "p-2", partyId: "s2" }),
      );
      await PurchaseCommands.confirm(db.purchaseReader, db.purchaseWriter, db.roundingPolicies, {
        purchaseId: p2.id,
        expectedRevision: p2.revision,
      });
      await PurchaseCommands.create(db.purchaseWriter, purchaseDto({ id: "p-3", partyId: "s1" }));
    });
    const first = await db.unitOfWork.run(a, () =>
      PurchaseQueries.list(db.purchaseReader, { limit: 2 }),
    );
    assert.deepEqual(
      first.items.map((entry) => entry.id),
      ["p-1", "p-2"],
    );
    assert.equal(first.nextCursor, "p-2");
    const second = await db.unitOfWork.run(a, () =>
      PurchaseQueries.list(db.purchaseReader, { limit: 2, after: first.nextCursor }),
    );
    assert.deepEqual(
      second.items.map((entry) => entry.id),
      ["p-3"],
    );
    assert.equal(second.nextCursor, null);
    const confirmed = await db.unitOfWork.run(a, () =>
      PurchaseQueries.list(db.purchaseReader, { limit: 10, status: "confirmed" }),
    );
    assert.deepEqual(
      confirmed.items.map((entry) => entry.id),
      ["p-2"],
    );
    const byParty = await db.unitOfWork.run(a, () =>
      PurchaseQueries.list(db.purchaseReader, { limit: 10, partyId: "s1" }),
    );
    assert.deepEqual(
      byParty.items.map((entry) => entry.id),
      ["p-1", "p-3"],
    );
  });
});
