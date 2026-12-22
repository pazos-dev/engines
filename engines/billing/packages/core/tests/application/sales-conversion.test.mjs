import test from "node:test";
import assert from "node:assert/strict";

import {
  IdempotencyError,
  QuoteCommands,
  QuoteError,
  RoundingPolicy,
  SaleCommands,
  ValidityWindow,
} from "../../dist/index.js";
import { USD, UYU, amount, assertDomainError, dec, exchangeRate } from "../support/fixtures.mjs";
import { NOW, line, quoteDto } from "../support/sales-app-fixtures.mjs";
import { createFakeSales } from "../support/sales-fakes.mjs";

test("conversion: one sale per accepted quote, exact copied conditions and idempotent replay", async () => {
  const fakes = createFakeSales();
  const created = await QuoteCommands.create(
    fakes.quoteWriter,
    quoteDto({
      roundingPolicy: new RoundingPolicy({ mode: "HALF_EVEN", taxTiming: "per-tax" }),
      lines: [
        line("10.00", "l1", {
          unitPrice: {
            kind: "manual",
            appliedPrice: amount("9.00"),
            referencePrice: amount("10.00"),
            priceOverride: { actorId: "actor-1", reason: "deal" },
          },
        }),
      ],
    }),
  );
  const sent = await QuoteCommands.send(fakes.quoteReader, fakes.quoteWriter, {
    quoteId: created.id,
    expectedRevision: created.revision,
  });
  const accepted = await QuoteCommands.accept(fakes.quoteReader, fakes.quoteWriter, {
    quoteId: created.id,
    expectedRevision: sent.revision,
    now: NOW,
  });

  const sale = await QuoteCommands.convert(
    fakes.quoteReader,
    fakes.saleReader,
    fakes.saleWriter,
    fakes.idempotency,
    { quoteId: accepted.id, saleId: "sale-1" },
  );
  assert.equal(sale.status, "draft");
  assert.equal(sale.quoteId, accepted.id);
  assert.equal(sale.roundingPolicy.mode, "HALF_EVEN");
  assert.equal(sale.calculation.totals.total.toDecimal(), "9.00");
  const price = sale.calculation.lines[0].price;
  assert.equal(price.override.actorId, "actor-1");
  assert.equal(price.override.reason, "deal");
  assert.equal(price.override.referencePrice.toDecimal(), "10.00");
  assert.equal(price.applied.toDecimal(), "9.00");

  const insertsBefore = fakes.stats.saleInserts;
  const retry = await QuoteCommands.convert(
    fakes.quoteReader,
    fakes.saleReader,
    fakes.saleWriter,
    fakes.idempotency,
    { quoteId: accepted.id, saleId: "sale-1" },
  );
  assert.equal(retry.id, "sale-1");
  assert.equal(fakes.stats.saleInserts, insertsBefore);

  await assert.rejects(
    () =>
      QuoteCommands.convert(
        fakes.quoteReader,
        fakes.saleReader,
        fakes.saleWriter,
        fakes.idempotency,
        { quoteId: accepted.id, saleId: "sale-other" },
      ),
    (error) => assertDomainError(error, "QuoteAlreadyConvertedError", QuoteError),
  );

  // La venta confirmada o cerrada sigue siendo el unico resultado de la conversion.
  const confirmed = await SaleCommands.confirm(
    fakes.saleReader,
    fakes.saleWriter,
    fakes.roundingPolicies,
    { saleId: "sale-1", expectedRevision: sale.revision },
  );
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.roundingPolicy.mode, "HALF_EVEN");
});

test("conversion: idempotency key replay, conflict and non-convertible quotes", async () => {
  const fakes = createFakeSales();
  const ready = async (id, direction = "sale") => {
    const created = await QuoteCommands.create(fakes.quoteWriter, quoteDto({ id, direction }));
    const sent = await QuoteCommands.send(fakes.quoteReader, fakes.quoteWriter, {
      quoteId: id,
      expectedRevision: created.revision,
    });
    return QuoteCommands.accept(fakes.quoteReader, fakes.quoteWriter, {
      quoteId: id,
      expectedRevision: sent.revision,
      now: NOW,
    });
  };
  const accepted = await ready("quote-a");
  const first = await QuoteCommands.convert(
    fakes.quoteReader,
    fakes.saleReader,
    fakes.saleWriter,
    fakes.idempotency,
    { quoteId: accepted.id, saleId: "sale-a", idempotencyKey: "key-1" },
  );
  const inserts = fakes.stats.saleInserts;
  const replay = await QuoteCommands.convert(
    fakes.quoteReader,
    fakes.saleReader,
    fakes.saleWriter,
    fakes.idempotency,
    { quoteId: accepted.id, saleId: "sale-a", idempotencyKey: "key-1" },
  );
  assert.equal(replay.id, first.id);
  assert.equal(fakes.stats.saleInserts, inserts);
  await assert.rejects(
    () =>
      QuoteCommands.convert(
        fakes.quoteReader,
        fakes.saleReader,
        fakes.saleWriter,
        fakes.idempotency,
        { quoteId: accepted.id, saleId: "sale-b", idempotencyKey: "key-1" },
      ),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
  );

  await assert.rejects(
    () =>
      QuoteCommands.convert(
        fakes.quoteReader,
        fakes.saleReader,
        fakes.saleWriter,
        fakes.idempotency,
        { quoteId: "draft-only", saleId: "sale-x" },
      ),
    (error) => assertDomainError(error, "QuoteNotFoundError", QuoteError),
  );
  const draft = await QuoteCommands.create(fakes.quoteWriter, quoteDto({ id: "quote-draft" }));
  await assert.rejects(
    () =>
      QuoteCommands.convert(
        fakes.quoteReader,
        fakes.saleReader,
        fakes.saleWriter,
        fakes.idempotency,
        { quoteId: draft.id, saleId: "sale-y" },
      ),
    (error) => assertDomainError(error, "InvalidQuoteStateError", QuoteError),
  );
  const purchase = await ready("quote-purchase", "purchase");
  await assert.rejects(
    () =>
      QuoteCommands.convert(
        fakes.quoteReader,
        fakes.saleReader,
        fakes.saleWriter,
        fakes.idempotency,
        { quoteId: purchase.id, saleId: "sale-z" },
      ),
    (error) => assertDomainError(error, "QuoteDirectionNotConvertibleError", QuoteError),
  );
});

test("conversion copies frozen prices, conversion, taxes, discounts and rounding", async () => {
  const fakes = createFakeSales();
  const validity = new ValidityWindow({
    validFrom: new Date("2026-01-01T00:00:00.000Z"),
    validUntil: new Date("2026-02-01T00:00:00.000Z"),
  });
  const rate = exchangeRate(USD, UYU, "40.5");
  const vat = {
    status: "taxed",
    definition: {
      taxDefinitionId: "vat-21",
      code: "IVA21",
      name: "IVA 21%",
      rate: dec("0.21"),
      purchaseTreatment: "credit",
    },
  };
  const rounding = new RoundingPolicy({ mode: "HALF_EVEN", taxTiming: "per-tax" });
  const created = await QuoteCommands.create(
    fakes.quoteWriter,
    quoteDto({
      id: "q-snapshot",
      roundingPolicy: rounding,
      globalDiscount: { kind: "amount", amount: amount("5.00") },
      lines: [
        {
          lineId: "l1",
          kind: "service",
          sellableId: "svc-1",
          quantity: dec("2"),
          unitPrice: {
            kind: "reference",
            source: "offer",
            referenceId: "offer-9",
            validity,
            referencePrice: amount("10.00", USD),
            conversion: { exchangeRate: rate, source: "central", validity },
          },
          taxes: [vat],
        },
      ],
    }),
  );
  const sent = await QuoteCommands.send(fakes.quoteReader, fakes.quoteWriter, {
    quoteId: created.id,
    expectedRevision: created.revision,
  });
  const accepted = await QuoteCommands.accept(fakes.quoteReader, fakes.quoteWriter, {
    quoteId: created.id,
    expectedRevision: sent.revision,
    now: NOW,
  });
  const sale = await QuoteCommands.convert(
    fakes.quoteReader,
    fakes.saleReader,
    fakes.saleWriter,
    fakes.idempotency,
    { quoteId: accepted.id, saleId: "s-snapshot" },
  );
  const price = sale.calculation.lines[0].price;
  assert.equal(price.reference.source, "offer");
  assert.equal(price.reference.referenceId, "offer-9");
  assert.equal(
    price.reference.validity.validUntil.toISOString(),
    validity.validUntil.toISOString(),
  );
  assert.equal(price.conversion.exchangeRate.factor.toDecimal(), "40.5");
  assert.equal(price.conversion.source, "central");
  assert.equal(price.sourceAmount.currency.code, "USD");
  assert.equal(price.applied.toDecimal(), "405.00");
  assert.equal(sale.calculation.lines[0].taxes[0].rate.toDecimal(), "0.21");
  assert.equal(sale.calculation.roundingPolicy.mode, "HALF_EVEN");
  assert.equal(sale.calculation.roundingPolicy.taxTiming, "per-tax");
  assert.equal(
    sale.calculation.totals.total.minorUnits,
    accepted.calculation.totals.total.minorUnits,
  );
  assert.equal(sale.calculation.totals.globalDiscount.toDecimal(), "5.00");
});
