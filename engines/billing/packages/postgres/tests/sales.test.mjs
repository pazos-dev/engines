import test from "node:test";
import assert from "node:assert/strict";

import {
  QuoteCommands,
  QuoteQueries,
  RoundingPolicy,
  RoundingPolicySetting,
  SaleCommands,
  SaleQueries,
} from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { dec, line, manualLine, money, quoteDto, saleDto } from "./support/sales.mjs";

const NOW = new Date("2026-01-15T00:00:00.000Z");
const UNTIL = new Date("2026-02-01T00:00:00.000Z");

function vat() {
  return {
    status: "taxed",
    definition: {
      taxDefinitionId: "vat-21",
      code: "IVA21",
      name: "IVA 21%",
      rate: dec("0.21"),
      purchaseTreatment: "credit",
    },
  };
}

test("sales postgres: quote lifecycle, history, conversion and snapshots round-trip", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const globalDiscount = { kind: "amount", amount: money("0.50") };

    const created = await db.unitOfWork.run(a, () =>
      QuoteCommands.create(
        db.quoteWriter,
        quoteDto({
          id: "q-life",
          validUntil: UNTIL,
          globalDiscount,
          lines: [manualLine("9.00", "10.00", { taxes: [vat()] })],
        }),
      ),
    );
    const sent = await db.unitOfWork.run(a, () =>
      QuoteCommands.send(db.quoteReader, db.quoteWriter, {
        quoteId: created.id,
        expectedRevision: created.revision,
      }),
    );
    const rejected = await db.unitOfWork.run(a, () =>
      QuoteCommands.reject(db.quoteReader, db.quoteWriter, {
        quoteId: sent.id,
        expectedRevision: sent.revision,
      }),
    );
    const revised = await db.unitOfWork.run(a, () =>
      QuoteCommands.revise(db.quoteReader, db.quoteWriter, {
        quoteId: rejected.id,
        expectedRevision: rejected.revision,
      }),
    );
    const sentAgain = await db.unitOfWork.run(a, () =>
      QuoteCommands.send(db.quoteReader, db.quoteWriter, {
        quoteId: revised.id,
        expectedRevision: revised.revision,
      }),
    );
    const accepted = await db.unitOfWork.run(a, () =>
      QuoteCommands.accept(db.quoteReader, db.quoteWriter, {
        quoteId: sentAgain.id,
        expectedRevision: sentAgain.revision,
        now: NOW,
      }),
    );

    const archived = await db.unitOfWork.run(a, () =>
      QuoteQueries.getRevision(db.quoteReader, "q-life", rejected.revision),
    );
    assert.equal(archived.status, "rejected");
    assert.equal(archived.calculation.totals.total.toDecimal(), "10.29");
    const history = await db.unitOfWork.run(a, () =>
      QuoteQueries.listRevisions(db.quoteReader, "q-life"),
    );
    assert.deepEqual(
      history.map((entry) => entry.revision),
      [rejected.revision],
    );

    const sale = await db.unitOfWork.run(a, () =>
      QuoteCommands.convert(db.quoteReader, db.saleReader, db.saleWriter, db.idempotency, {
        quoteId: accepted.id,
        saleId: "s-life",
      }),
    );
    assert.equal(sale.quoteId, "q-life");
    assert.equal(sale.calculation.totals.total.toDecimal(), "10.29");
    const price = sale.calculation.lines[0].price;
    assert.equal(price.applied.toDecimal(), "9.00");
    assert.equal(price.override.referencePrice.toDecimal(), "10.00");
    assert.equal(price.override.actorId, "actor-1");
    assert.equal(price.override.reason, "negotiated");
    assert.equal(sale.calculation.lines[0].taxes[0].rate.toDecimal(), "0.21");

    const confirmed = await db.unitOfWork.run(a, () =>
      SaleCommands.confirm(db.saleReader, db.saleWriter, db.roundingPolicies, {
        saleId: sale.id,
        expectedRevision: sale.revision,
      }),
    );
    assert.equal(confirmed.status, "confirmed");
    assert.equal(confirmed.roundingPolicy.mode, "HALF_UP");

    const roundTrip = await db.unitOfWork.run(a, () => QuoteQueries.get(db.quoteReader, "q-life"));
    assert.equal(roundTrip.status, "accepted");
    assert.equal(roundTrip.calculation.totals.total.toDecimal(), "10.29");
    assert.equal(roundTrip.lines[0].calculation.price.override.reason, "negotiated");
    const saleRoundTrip = await db.unitOfWork.run(a, () =>
      SaleQueries.get(db.saleReader, "s-life"),
    );
    assert.equal(saleRoundTrip.status, "confirmed");
    assert.equal(saleRoundTrip.calculation.totals.total.toDecimal(), "10.29");
    const foundSale = await db.unitOfWork.run(a, () => db.saleReader.findByQuoteId("q-life"));
    assert.equal(foundSale.id, "s-life");

    const counts = await admin.query(
      `select
         (select count(*)::int from billing.quotes where company_id = 'company-a') as quotes,
         (select count(*)::int from billing.quote_lines where company_id = 'company-a') as quote_lines,
         (select count(*)::int from billing.quote_revisions where company_id = 'company-a') as revisions,
         (select count(*)::int from billing.sales where company_id = 'company-a') as sales,
         (select count(*)::int from billing.sale_lines where company_id = 'company-a') as sale_lines`,
    );
    assert.deepEqual(counts.rows[0], {
      quotes: 1,
      quote_lines: 1,
      revisions: 1,
      sales: 1,
      sale_lines: 1,
    });
    const stored = await admin.query(
      `select q.snapshot->>'status' as status,
              s.quote_id as quote_id,
              s.calculation->'totals'->'total'->>'minorUnits' as total_minor
         from billing.quote_revisions q, billing.sales s
        where q.company_id = 'company-a' and s.company_id = 'company-a'`,
    );
    assert.deepEqual(stored.rows[0], {
      status: "rejected",
      quote_id: "q-life",
      total_minor: "1029",
    });
  });
});

test("sales postgres: direct sale confirms with stored document-type policy", async () => {
  await withDatabase(async ({ app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await db.unitOfWork.run(a, () =>
      db.roundingPolicies.set(
        new RoundingPolicySetting(
          "sale",
          new RoundingPolicy({ mode: "DOWN", taxTiming: "per-tax" }),
        ),
      ),
    );
    const created = await db.unitOfWork.run(a, () =>
      SaleCommands.create(db.saleWriter, saleDto({ id: "s-direct", lines: [line("9.99")] })),
    );
    assert.equal(created.quoteId, null);
    const confirmed = await db.unitOfWork.run(a, () =>
      SaleCommands.confirm(db.saleReader, db.saleWriter, db.roundingPolicies, {
        saleId: created.id,
        expectedRevision: created.revision,
      }),
    );
    assert.equal(confirmed.roundingPolicy.mode, "DOWN");
    assert.equal(confirmed.roundingPolicy.taxTiming, "per-tax");
    const closed = await db.unitOfWork.run(a, () =>
      SaleCommands.close(db.saleReader, db.saleWriter, {
        saleId: confirmed.id,
        expectedRevision: confirmed.revision,
      }),
    );
    assert.equal(closed.status, "closed");
  });
});

test("sales postgres: keyset lists order deterministically and filter by status/party", async () => {
  await withDatabase(async ({ app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await db.unitOfWork.run(a, async () => {
      await QuoteCommands.create(db.quoteWriter, quoteDto({ id: "q-1", partyId: "p1" }));
      const q2 = await QuoteCommands.create(db.quoteWriter, quoteDto({ id: "q-2", partyId: "p1" }));
      await QuoteCommands.send(db.quoteReader, db.quoteWriter, {
        quoteId: q2.id,
        expectedRevision: q2.revision,
      });
      await QuoteCommands.create(
        db.quoteWriter,
        quoteDto({ id: "q-3", direction: "purchase", partyId: "p2" }),
      );
      await QuoteCommands.create(db.quoteWriter, quoteDto({ id: "q-4", partyId: "p2" }));
      await SaleCommands.create(db.saleWriter, saleDto({ id: "s-1", partyId: "p1" }));
      const s2 = await SaleCommands.create(db.saleWriter, saleDto({ id: "s-2", partyId: "p2" }));
      await SaleCommands.confirm(db.saleReader, db.saleWriter, db.roundingPolicies, {
        saleId: s2.id,
        expectedRevision: s2.revision,
      });
      await SaleCommands.create(db.saleWriter, saleDto({ id: "s-3", partyId: "p1" }));
    });

    const first = await db.unitOfWork.run(a, () => QuoteQueries.list(db.quoteReader, { limit: 2 }));
    assert.deepEqual(
      first.items.map((entry) => entry.id),
      ["q-1", "q-2"],
    );
    assert.equal(first.nextCursor, "q-2");
    const second = await db.unitOfWork.run(a, () =>
      QuoteQueries.list(db.quoteReader, { limit: 2, after: first.nextCursor }),
    );
    assert.deepEqual(
      second.items.map((entry) => entry.id),
      ["q-3", "q-4"],
    );
    assert.equal(second.nextCursor, null);
    const purchases = await db.unitOfWork.run(a, () =>
      QuoteQueries.list(db.quoteReader, { limit: 10, direction: "purchase" }),
    );
    assert.deepEqual(
      purchases.items.map((entry) => entry.id),
      ["q-3"],
    );
    const sent = await db.unitOfWork.run(a, () =>
      QuoteQueries.list(db.quoteReader, { limit: 10, status: "sent" }),
    );
    assert.deepEqual(
      sent.items.map((entry) => entry.id),
      ["q-2"],
    );
    const p2 = await db.unitOfWork.run(a, () =>
      QuoteQueries.list(db.quoteReader, { limit: 10, partyId: "p2" }),
    );
    assert.deepEqual(
      p2.items.map((entry) => entry.id),
      ["q-3", "q-4"],
    );

    const sales = await db.unitOfWork.run(a, () => SaleQueries.list(db.saleReader, { limit: 2 }));
    assert.deepEqual(
      sales.items.map((entry) => entry.id),
      ["s-1", "s-2"],
    );
    const salesNext = await db.unitOfWork.run(a, () =>
      SaleQueries.list(db.saleReader, { limit: 2, after: sales.nextCursor }),
    );
    assert.deepEqual(
      salesNext.items.map((entry) => entry.id),
      ["s-3"],
    );
    const confirmed = await db.unitOfWork.run(a, () =>
      SaleQueries.list(db.saleReader, { limit: 10, status: "confirmed" }),
    );
    assert.deepEqual(
      confirmed.items.map((entry) => entry.id),
      ["s-2"],
    );
  });
});
