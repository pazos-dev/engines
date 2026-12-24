import test from "node:test";
import assert from "node:assert/strict";

import {
  QuoteCommands,
  QuoteError,
  QuoteQueries,
  RoundingPolicy,
  RoundingPolicySetting,
  SaleCommands,
  SaleError,
  SaleQueries,
} from "../../dist/index.js";
import { assertDomainError } from "../support/fixtures.mjs";
import { NOW, quoteDto, saleDto } from "../support/sales-app-fixtures.mjs";
import { createFakeSales } from "../support/sales-fakes.mjs";

test("quote commands: draft revision, send, accept and archived revision history", async () => {
  const fakes = createFakeSales();
  const created = await QuoteCommands.create(fakes.quoteWriter, quoteDto());
  assert.equal(created.status, "draft");
  assert.equal(created.revision, 1);
  assert.equal(created.calculation.totals.total.toDecimal(), "10.00");

  const updated = await QuoteCommands.update(fakes.quoteReader, fakes.quoteWriter, {
    quoteId: "quote-1",
    expectedRevision: 1,
    ...quoteDto({ price: "12.50" }),
  });
  assert.equal(updated.revision, 2);
  assert.equal(updated.calculation.totals.total.toDecimal(), "12.50");

  await assert.rejects(
    () =>
      QuoteCommands.update(fakes.quoteReader, fakes.quoteWriter, {
        quoteId: "quote-1",
        expectedRevision: 1,
        ...quoteDto({ price: "99.00" }),
      }),
    (error) => assertDomainError(error, "QuoteRevisionConflictError", QuoteError),
  );

  const sent = await QuoteCommands.send(fakes.quoteReader, fakes.quoteWriter, {
    quoteId: "quote-1",
    expectedRevision: 2,
  });
  assert.equal(sent.status, "sent");
  const rejected = await QuoteCommands.reject(fakes.quoteReader, fakes.quoteWriter, {
    quoteId: "quote-1",
    expectedRevision: sent.revision,
  });
  assert.equal(rejected.status, "rejected");
  const revised = await QuoteCommands.revise(fakes.quoteReader, fakes.quoteWriter, {
    quoteId: "quote-1",
    expectedRevision: rejected.revision,
  });
  assert.equal(revised.status, "draft");
  assert.equal(revised.revision, rejected.revision + 1);
  assert.equal(revised.calculation.totals.total.toDecimal(), "12.50");
  assert.equal(fakes.stats.quoteRevises, 1);

  const history = await QuoteQueries.listRevisions(fakes.quoteReader, "quote-1");
  assert.equal(history.length, 1);
  assert.equal(history[0].revision, rejected.revision);
  assert.equal(history[0].status, "rejected");
  const archived = await QuoteQueries.getRevision(fakes.quoteReader, "quote-1", rejected.revision);
  assert.equal(archived.status, "rejected");

  const sentAgain = await QuoteCommands.send(fakes.quoteReader, fakes.quoteWriter, {
    quoteId: "quote-1",
    expectedRevision: revised.revision,
  });
  const accepted = await QuoteCommands.accept(fakes.quoteReader, fakes.quoteWriter, {
    quoteId: "quote-1",
    expectedRevision: sentAgain.revision,
    now: NOW,
  });
  assert.equal(accepted.status, "accepted");

  const expiring = await QuoteCommands.create(
    fakes.quoteWriter,
    quoteDto({ id: "quote-2", validUntil: NOW }),
  );
  const sentExpiring = await QuoteCommands.send(fakes.quoteReader, fakes.quoteWriter, {
    quoteId: expiring.id,
    expectedRevision: expiring.revision,
  });
  await assert.rejects(
    () =>
      QuoteCommands.accept(fakes.quoteReader, fakes.quoteWriter, {
        quoteId: expiring.id,
        expectedRevision: sentExpiring.revision,
        now: NOW,
      }),
    (error) => assertDomainError(error, "QuoteExpiredError", QuoteError),
  );
  const expired = await QuoteCommands.markExpired(fakes.quoteReader, fakes.quoteWriter, {
    quoteId: expiring.id,
    expectedRevision: sentExpiring.revision,
    now: NOW,
  });
  assert.equal(expired.status, "expired");
  assert.equal(await QuoteQueries.get(fakes.quoteReader, "missing"), null);
});

test("sale commands: direct sale confirms with company policy, closes and cancels", async () => {
  const fakes = createFakeSales();
  await fakes.roundingPolicies.set(
    "sale",
    new RoundingPolicySetting("sale", new RoundingPolicy({ mode: "DOWN", taxTiming: "per-line" })),
  );
  const created = await SaleCommands.create(fakes.saleWriter, saleDto());
  assert.equal(created.quoteId, null);
  const updated = await SaleCommands.update(fakes.saleReader, fakes.saleWriter, {
    saleId: created.id,
    expectedRevision: created.revision,
    ...saleDto({ price: "7.25" }),
  });
  const confirmed = await SaleCommands.confirm(
    fakes.saleReader,
    fakes.saleWriter,
    fakes.roundingPolicies,
    { saleId: updated.id, expectedRevision: updated.revision },
  );
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.roundingPolicy.mode, "DOWN");
  assert.equal(confirmed.calculation.totals.total.toDecimal(), "7.25");
  await assert.rejects(
    () =>
      SaleCommands.update(fakes.saleReader, fakes.saleWriter, {
        saleId: confirmed.id,
        expectedRevision: confirmed.revision,
        ...saleDto({ price: "1.00" }),
      }),
    (error) => assertDomainError(error, "InvalidSaleStateError", SaleError),
  );
  const closed = await SaleCommands.close(fakes.saleReader, fakes.saleWriter, {
    saleId: confirmed.id,
    expectedRevision: confirmed.revision,
  });
  assert.equal(closed.status, "closed");
  const second = await SaleCommands.create(fakes.saleWriter, saleDto({ id: "sale-2" }));
  const cancelled = await SaleCommands.cancel(fakes.saleReader, fakes.saleWriter, {
    saleId: second.id,
    expectedRevision: second.revision,
  });
  assert.equal(cancelled.status, "cancelled");
  assert.equal((await SaleQueries.get(fakes.saleReader, "sale-2")).status, "cancelled");
});
