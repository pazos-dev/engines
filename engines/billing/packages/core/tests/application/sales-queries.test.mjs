import test from "node:test";
import assert from "node:assert/strict";

import {
  PaginationError,
  QuoteCommands,
  QuoteError,
  QuoteQueries,
  SaleCommands,
  SaleError,
  SaleQueries,
} from "../../dist/index.js";
import { canonicalJson, sha256Hex } from "../../dist/application/shared/idempotency/fingerprint.js";
import { UYU, amount, assertDomainError, dec } from "../support/fixtures.mjs";
import { createFakeSales } from "../support/sales-fakes.mjs";

function line(price = "10.00") {
  return {
    lineId: "l1",
    kind: "service",
    sellableId: "svc-1",
    quantity: dec("1"),
    unitPrice: { kind: "reference", source: "list", referencePrice: amount(price) },
  };
}

function quoteDto(id, direction, partyId, extra = {}) {
  return {
    id,
    direction,
    counterparty: { partyId, name: `Party ${partyId}` },
    currency: UYU,
    pricesIncludeTaxes: false,
    lines: [line()],
    ...extra,
  };
}

function saleDto(id, partyId, extra = {}) {
  return {
    id,
    counterparty: { partyId, name: `Party ${partyId}` },
    currency: UYU,
    pricesIncludeTaxes: false,
    lines: [line()],
    ...extra,
  };
}

test("quote queries: deterministic keyset pages, filters and cursor validation", async () => {
  const fakes = createFakeSales();
  await QuoteCommands.create(fakes.quoteWriter, quoteDto("q-1", "sale", "p1"));
  const q2 = await QuoteCommands.create(fakes.quoteWriter, quoteDto("q-2", "sale", "p1"));
  await QuoteCommands.create(fakes.quoteWriter, quoteDto("q-3", "purchase", "p2"));
  await QuoteCommands.create(fakes.quoteWriter, quoteDto("q-4", "sale", "p2"));
  await QuoteCommands.send(fakes.quoteReader, fakes.quoteWriter, {
    quoteId: q2.id,
    expectedRevision: q2.revision,
  });

  const first = await QuoteQueries.list(fakes.quoteReader, { limit: 2 });
  assert.deepEqual(
    first.items.map((quote) => quote.id),
    ["q-1", "q-2"],
  );
  assert.equal(first.nextCursor, "q-2");
  const second = await QuoteQueries.list(fakes.quoteReader, {
    limit: 2,
    after: first.nextCursor,
  });
  assert.deepEqual(
    second.items.map((quote) => quote.id),
    ["q-3", "q-4"],
  );
  assert.equal(second.nextCursor, null);

  const byParty = await QuoteQueries.list(fakes.quoteReader, { limit: 10, partyId: "p2" });
  assert.deepEqual(
    byParty.items.map((quote) => quote.id),
    ["q-3", "q-4"],
  );
  const byDirection = await QuoteQueries.list(fakes.quoteReader, {
    limit: 10,
    direction: "purchase",
  });
  assert.deepEqual(
    byDirection.items.map((quote) => quote.id),
    ["q-3"],
  );
  const byStatus = await QuoteQueries.list(fakes.quoteReader, { limit: 10, status: "sent" });
  assert.deepEqual(
    byStatus.items.map((quote) => quote.id),
    ["q-2"],
  );

  for (const limit of [0, 101, 1.5, "1"]) {
    await assert.rejects(
      () => QuoteQueries.list(fakes.quoteReader, { limit }),
      (error) => assertDomainError(error, "InvalidPageLimitError", PaginationError),
    );
  }
  await assert.rejects(
    () => QuoteQueries.list(fakes.quoteReader, { limit: 10, after: " " }),
    (error) => assertDomainError(error, "InvalidPageCursorError", PaginationError),
  );
  await assert.rejects(
    () =>
      QuoteQueries.list(fakes.quoteReader, {
        limit: 10,
        status: "bogus",
      }),
    (error) => assertDomainError(error, "InvalidQuoteFilterError", QuoteError),
  );
  await assert.rejects(
    () => QuoteQueries.get(fakes.quoteReader, " "),
    (error) => assertDomainError(error, "InvalidQuoteIdError", QuoteError),
  );
  await assert.rejects(
    () => QuoteQueries.getRevision(fakes.quoteReader, "q-1", 0),
    (error) => assertDomainError(error, "InvalidQuoteRevisionError", QuoteError),
  );
});

test("sale queries: deterministic keyset pages and status/party filters", async () => {
  const fakes = createFakeSales();
  await SaleCommands.create(fakes.saleWriter, saleDto("s-1", "p1"));
  const s2 = await SaleCommands.create(fakes.saleWriter, saleDto("s-2", "p2"));
  await SaleCommands.create(fakes.saleWriter, saleDto("s-3", "p1"));
  await SaleCommands.confirm(fakes.saleReader, fakes.saleWriter, null, {
    saleId: s2.id,
    expectedRevision: s2.revision,
  });

  const first = await SaleQueries.list(fakes.saleReader, { limit: 2 });
  assert.deepEqual(
    first.items.map((sale) => sale.id),
    ["s-1", "s-2"],
  );
  assert.equal(first.nextCursor, "s-2");
  const second = await SaleQueries.list(fakes.saleReader, {
    limit: 2,
    after: first.nextCursor,
  });
  assert.deepEqual(
    second.items.map((sale) => sale.id),
    ["s-3"],
  );
  assert.equal(second.nextCursor, null);

  const byParty = await SaleQueries.list(fakes.saleReader, { limit: 10, partyId: "p1" });
  assert.deepEqual(
    byParty.items.map((sale) => sale.id),
    ["s-1", "s-3"],
  );
  const byStatus = await SaleQueries.list(fakes.saleReader, {
    limit: 10,
    status: "confirmed",
  });
  assert.deepEqual(
    byStatus.items.map((sale) => sale.id),
    ["s-2"],
  );
  await assert.rejects(
    () => SaleQueries.list(fakes.saleReader, { limit: 10, status: "bogus" }),
    (error) => assertDomainError(error, "InvalidSaleFilterError", SaleError),
  );
});

test("fingerprint: canonical JSON order and SHA-256 stable vectors", () => {
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}');
  assert.equal(canonicalJson({ a: 1, b: 2 }), canonicalJson({ b: 2, a: 1 }));
  assert.equal(
    sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  assert.equal(sha256Hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.notEqual(
    sha256Hex(canonicalJson({ quoteId: "q-1", saleId: "s-1" })),
    sha256Hex(canonicalJson({ quoteId: "q-1", saleId: "s-2" })),
  );
});
