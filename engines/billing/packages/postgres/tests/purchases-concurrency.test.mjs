import test from "node:test";
import assert from "node:assert/strict";

import {
  PurchaseCommands,
  PurchaseError,
  QuoteCommands,
  QuoteError,
} from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { purchaseDto, purchaseQuoteDto } from "./support/purchases.mjs";

const NOW = new Date("2026-01-15T00:00:00.000Z");

test("purchases postgres: optimistic revision conflicts keep one winner and one row set", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const created = await db.unitOfWork.run(a, () =>
      PurchaseCommands.create(db.purchaseWriter, purchaseDto({ id: "p-concurrent" })),
    );
    const results = await Promise.allSettled([
      db.unitOfWork.run(a, () =>
        PurchaseCommands.update(db.purchaseReader, db.purchaseWriter, {
          purchaseId: created.id,
          expectedRevision: 1,
          ...purchaseDto({ id: created.id, price: "11.00" }),
        }),
      ),
      db.unitOfWork.run(a, () =>
        PurchaseCommands.update(db.purchaseReader, db.purchaseWriter, {
          purchaseId: created.id,
          expectedRevision: 1,
          ...purchaseDto({ id: created.id, price: "12.00" }),
        }),
      ),
    ]);
    assert.equal(results.filter((entry) => entry.status === "fulfilled").length, 1);
    const loser = results.find((entry) => entry.status === "rejected");
    assert.ok(loser.reason instanceof PurchaseError);
    assert.equal(loser.reason.name, "PurchaseRevisionConflictError");
    const stored = await db.unitOfWork
      .run(a, () =>
        PurchaseCommands.update(db.purchaseReader, db.purchaseWriter, {
          purchaseId: "missing-purchase",
          expectedRevision: 1,
          ...purchaseDto({ id: "missing-purchase" }),
        }),
      )
      .catch((error) => error);
    assert.equal(stored.name, "PurchaseNotFoundError");
    const current = await admin.query(
      "select revision from billing.purchases where id = 'p-concurrent'",
    );
    assert.equal(current.rows[0].revision, 2);
    const lineCount = await admin.query(
      "select count(*)::int as count from billing.purchase_lines where purchase_id = $1",
      [created.id],
    );
    assert.equal(lineCount.rows[0].count, 1);
  });
});

test("purchases postgres: concurrent purchase quote conversion creates one purchase and replays", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const accepted = async (id) => {
      const created = await db.unitOfWork.run(a, () =>
        QuoteCommands.create(db.quoteWriter, purchaseQuoteDto({ id })),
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
    const convert = (quoteId, purchaseId, idempotencyKey) =>
      db.unitOfWork.run(a, () =>
        PurchaseCommands.convertQuote(
          db.quoteReader,
          db.purchaseReader,
          db.purchaseWriter,
          db.idempotency,
          {
            quoteId,
            purchaseId,
            ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
          },
        ),
      );

    await accepted("q-same");
    const pair = await Promise.all([convert("q-same", "p-same-1"), convert("q-same", "p-same-1")]);
    assert.equal(pair[0].id, "p-same-1");
    assert.equal(pair[1].id, "p-same-1");
    const sameCount = await admin.query(
      "select count(*)::int as count from billing.purchases where quote_id = 'q-same'",
    );
    assert.equal(sameCount.rows[0].count, 1);

    await accepted("q-different");
    const race = await Promise.allSettled([
      convert("q-different", "p-diff-a"),
      convert("q-different", "p-diff-b"),
    ]);
    assert.equal(race.filter((entry) => entry.status === "fulfilled").length, 1);
    const loser = race.find((entry) => entry.status === "rejected");
    assert.ok(loser.reason instanceof QuoteError);
    assert.equal(loser.reason.name, "QuoteAlreadyConvertedError");
    const diffCount = await admin.query(
      "select count(*)::int as count from billing.purchases where quote_id = 'q-different'",
    );
    assert.equal(diffCount.rows[0].count, 1);

    await accepted("q-idem");
    const first = await convert("q-idem", "p-idem", "key-1");
    const replay = await convert("q-idem", "p-idem", "key-1");
    assert.equal(replay.id, first.id);
    const unkeyed = await convert("q-idem", "p-idem");
    assert.equal(unkeyed.id, first.id);
    const idemCount = await admin.query(
      "select count(*)::int as count from billing.purchases where quote_id = 'q-idem'",
    );
    assert.equal(idemCount.rows[0].count, 1);
  });
});
