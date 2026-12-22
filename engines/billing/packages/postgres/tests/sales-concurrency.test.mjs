import test from "node:test";
import assert from "node:assert/strict";

import {
  QuoteCommands,
  QuoteError,
  QuoteQueries,
  SaleCommands,
  SaleError,
} from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { quoteDto, saleDto } from "./support/sales.mjs";

const NOW = new Date("2026-01-15T00:00:00.000Z");
const UNTIL = new Date("2026-02-01T00:00:00.000Z");

test("sales postgres: optimistic revision conflicts keep one winner and one row set", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const created = await db.unitOfWork.run(a, () =>
      QuoteCommands.create(db.quoteWriter, quoteDto({ id: "q-concurrent" })),
    );
    const results = await Promise.allSettled([
      db.unitOfWork.run(a, () =>
        QuoteCommands.update(db.quoteReader, db.quoteWriter, {
          quoteId: created.id,
          expectedRevision: 1,
          ...quoteDto({ id: created.id, price: "11.00" }),
        }),
      ),
      db.unitOfWork.run(a, () =>
        QuoteCommands.update(db.quoteReader, db.quoteWriter, {
          quoteId: created.id,
          expectedRevision: 1,
          ...quoteDto({ id: created.id, price: "12.00" }),
        }),
      ),
    ]);
    const fulfilled = results.filter((entry) => entry.status === "fulfilled");
    const rejected = results.filter((entry) => entry.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.ok(rejected[0].reason instanceof QuoteError);
    assert.equal(rejected[0].reason.name, "QuoteRevisionConflictError");
    const stored = await db.unitOfWork.run(a, () => QuoteQueries.get(db.quoteReader, created.id));
    assert.equal(stored.revision, 2);
    assert.equal(
      stored.calculation.totals.total.toDecimal(),
      fulfilled[0].value.calculation.totals.total.toDecimal(),
    );
    const lineCount = await admin.query(
      "select count(*)::int as count from billing.quote_lines where quote_id = $1",
      [created.id],
    );
    assert.equal(lineCount.rows[0].count, 1);

    const sale = await db.unitOfWork.run(a, () =>
      SaleCommands.create(db.saleWriter, saleDto({ id: "s-concurrent" })),
    );
    const saleResults = await Promise.allSettled([
      db.unitOfWork.run(a, () =>
        SaleCommands.update(db.saleReader, db.saleWriter, {
          saleId: sale.id,
          expectedRevision: 1,
          ...saleDto({ id: sale.id, price: "21.00" }),
        }),
      ),
      db.unitOfWork.run(a, () =>
        SaleCommands.update(db.saleReader, db.saleWriter, {
          saleId: sale.id,
          expectedRevision: 1,
          ...saleDto({ id: sale.id, price: "22.00" }),
        }),
      ),
    ]);
    assert.equal(saleResults.filter((entry) => entry.status === "fulfilled").length, 1);
    const saleLoss = saleResults.find((entry) => entry.status === "rejected");
    assert.ok(saleLoss.reason instanceof SaleError);
    assert.equal(saleLoss.reason.name, "SaleRevisionConflictError");
  });
});

test("sales postgres: concurrent convertQuote creates one sale and replays idempotently", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const accepted = async (id) => {
      const created = await db.unitOfWork.run(a, () =>
        QuoteCommands.create(db.quoteWriter, quoteDto({ id, validUntil: UNTIL })),
      );
      const sent = await db.unitOfWork.run(a, () =>
        QuoteCommands.send(db.quoteReader, db.quoteWriter, {
          quoteId: id,
          expectedRevision: created.revision,
        }),
      );
      return db.unitOfWork.run(a, () =>
        QuoteCommands.accept(db.quoteReader, db.quoteWriter, {
          quoteId: id,
          expectedRevision: sent.revision,
          now: NOW,
        }),
      );
    };
    const convert = (quoteId, saleId, idempotencyKey) =>
      db.unitOfWork.run(a, () =>
        QuoteCommands.convert(db.quoteReader, db.saleReader, db.saleWriter, db.idempotency, {
          quoteId,
          saleId,
          ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
        }),
      );

    await accepted("q-same");
    const pair = await Promise.all([convert("q-same", "s-same-1"), convert("q-same", "s-same-1")]);
    assert.equal(pair[0].id, "s-same-1");
    assert.equal(pair[1].id, "s-same-1");
    const sameCount = await admin.query(
      "select count(*)::int as count from billing.sales where quote_id = 'q-same'",
    );
    assert.equal(sameCount.rows[0].count, 1);

    await accepted("q-different");
    const race = await Promise.allSettled([
      convert("q-different", "s-diff-a"),
      convert("q-different", "s-diff-b"),
    ]);
    assert.equal(race.filter((entry) => entry.status === "fulfilled").length, 1);
    const loser = race.find((entry) => entry.status === "rejected");
    assert.ok(loser.reason instanceof QuoteError);
    assert.equal(loser.reason.name, "QuoteAlreadyConvertedError");
    const diffCount = await admin.query(
      "select count(*)::int as count from billing.sales where quote_id = 'q-different'",
    );
    assert.equal(diffCount.rows[0].count, 1);

    await accepted("q-idem");
    const first = await convert("q-idem", "s-idem", "key-1");
    const replay = await convert("q-idem", "s-idem", "key-1");
    assert.equal(replay.id, first.id);
    const unkeyed = await convert("q-idem", "s-idem");
    assert.equal(unkeyed.id, first.id);
    const idemCount = await admin.query(
      "select count(*)::int as count from billing.sales where quote_id = 'q-idem'",
    );
    assert.equal(idemCount.rows[0].count, 1);
  });
});
