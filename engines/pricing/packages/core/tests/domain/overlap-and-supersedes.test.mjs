import test from "node:test";
import assert from "node:assert/strict";
import { money } from "@pazos-dev/money";
import {
  Offer,
  OfferError,
  PriceEntry,
  PriceEntryError,
  SellableId,
  assertEntrySupersedes,
  assertNoEntryOverlap,
  assertNoOfferOverlap,
  assertOfferSupersedes,
} from "../../dist/index.js";

const UYU = money.Currency.create("UYU", 2);
const USD = money.Currency.create("USD", 2);

function amount(text = "10.00", currency = UYU) {
  return money.Money.fromDecimal(text, currency);
}

function instant(text) {
  return new Date(text);
}

function entry(overrides = {}) {
  return PriceEntry.create({
    id: "entry-1",
    listId: "list-1",
    sellableId: SellableId.from("variant-1"),
    amount: amount(),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
    validTo: instant("2026-01-10T00:00:00.000Z"),
    origin: "list",
    ...overrides,
  });
}

function offer(overrides = {}) {
  return Offer.create({
    id: "offer-1",
    sellableId: SellableId.from("variant-1"),
    amount: amount(),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
    validTo: instant("2026-01-10T00:00:00.000Z"),
    ...overrides,
  });
}

test("entry overlap: half-open intervals that only touch are allowed in either order", () => {
  const first = entry({
    id: "entry-1",
    validFrom: instant("2026-01-01T00:00:00Z"),
    validTo: instant("2026-01-10T00:00:00Z"),
  });
  const second = entry({
    id: "entry-2",
    validFrom: instant("2026-01-10T00:00:00Z"),
    validTo: instant("2026-01-20T00:00:00Z"),
  });

  assert.doesNotThrow(() => assertNoEntryOverlap(second, [first]));
  assert.doesNotThrow(() => assertNoEntryOverlap(first, [second]));
  assert.doesNotThrow(() =>
    assertNoEntryOverlap(first, [
      second,
      entry({
        id: "entry-3",
        validTo: instant("2026-01-25T00:00:00Z"),
        validFrom: instant("2026-01-20T00:00:00Z"),
      }),
    ]),
  );
});

test("entry overlap: overlapping bounded and open intervals are rejected", () => {
  const existing = entry({
    id: "entry-1",
    validFrom: instant("2026-01-01T00:00:00Z"),
    validTo: instant("2026-01-10T00:00:00Z"),
  });

  for (const candidate of [
    entry({
      id: "c2",
      validFrom: instant("2026-01-09T23:59:59.999Z"),
      validTo: instant("2026-01-11T00:00:00Z"),
    }),
    entry({
      id: "c3",
      validFrom: instant("2025-12-01T00:00:00Z"),
      validTo: instant("2026-01-02T00:00:00Z"),
    }),
    entry({ id: "c4", validFrom: instant("2026-01-05T00:00:00Z"), validTo: null }),
    entry({ id: "c5", validFrom: instant("2025-12-01T00:00:00Z"), validTo: null }),
  ]) {
    assert.throws(
      () => assertNoEntryOverlap(candidate, [existing]),
      (error) => {
        assert.ok(error instanceof PriceEntryError, `expected PriceEntryError, got ${error?.name}`);
        assert.equal(error.name, "OverlappingValidityError");
        assert.equal(error.code, "OVERLAPPING_VALIDITY");
        return true;
      },
      candidate.id,
    );
  }
});

test("entry overlap: open intervals overlap each other and later bounded windows", () => {
  const open = entry({ id: "open", validFrom: instant("2026-01-01T00:00:00Z"), validTo: null });

  assert.throws(
    () =>
      assertNoEntryOverlap(
        entry({ id: "later", validFrom: instant("2030-01-01T00:00:00Z"), validTo: null }),
        [open],
      ),
    (error) => error.code === "OVERLAPPING_VALIDITY",
  );
  assert.throws(
    () =>
      assertNoEntryOverlap(
        entry({
          id: "future",
          validFrom: instant("2030-01-01T00:00:00Z"),
          validTo: instant("2030-02-01T00:00:00Z"),
        }),
        [open],
      ),
    (error) => error.code === "OVERLAPPING_VALIDITY",
  );
  assert.throws(
    () =>
      assertNoEntryOverlap(open, [
        entry({
          id: "future",
          validFrom: instant("2030-01-01T00:00:00Z"),
          validTo: instant("2030-02-01T00:00:00Z"),
        }),
      ]),
    (error) => error.code === "OVERLAPPING_VALIDITY",
  );
});

test("entry overlap: scoped by list, sellable and currency", () => {
  const existing = entry({ id: "existing" });
  const sameWindow = {
    validFrom: instant("2026-01-01T00:00:00Z"),
    validTo: instant("2026-01-10T00:00:00Z"),
  };

  const differentList = entry({ id: "other-list", listId: "list-2", ...sameWindow });
  const differentSellable = entry({
    id: "other-sellable",
    sellableId: SellableId.from("variant-2"),
    ...sameWindow,
  });
  const differentCurrency = entry({
    id: "other-currency",
    amount: amount("10.00", USD),
    ...sameWindow,
  });

  for (const candidate of [differentList, differentSellable, differentCurrency]) {
    assert.doesNotThrow(() => assertNoEntryOverlap(candidate, [existing]));
  }

  assert.throws(
    () =>
      assertNoEntryOverlap(entry({ id: "same-scope", ...sameWindow }), [
        differentList,
        differentSellable,
        differentCurrency,
        existing,
      ]),
    (error) => error.code === "OVERLAPPING_VALIDITY",
  );
});

test("offer overlap: same sellable and currency, touching allowed and open rejected", () => {
  const existing = offer({
    id: "existing",
    validFrom: instant("2026-01-01T00:00:00Z"),
    validTo: instant("2026-01-10T00:00:00Z"),
  });

  assert.doesNotThrow(() =>
    assertNoOfferOverlap(
      offer({
        id: "touch",
        validFrom: instant("2026-01-10T00:00:00Z"),
        validTo: instant("2026-01-20T00:00:00Z"),
      }),
      [existing],
    ),
  );
  assert.doesNotThrow(() =>
    assertNoOfferOverlap(
      offer({ id: "other-sellable", sellableId: SellableId.from("variant-2") }),
      [existing],
    ),
  );
  assert.doesNotThrow(() =>
    assertNoOfferOverlap(offer({ id: "other-currency", amount: amount("10.00", USD) }), [existing]),
  );

  for (const candidate of [
    offer({
      id: "overlap",
      validFrom: instant("2026-01-09T12:00:00Z"),
      validTo: instant("2026-01-11T00:00:00Z"),
    }),
    offer({ id: "open", validFrom: instant("2026-01-05T00:00:00Z"), validTo: null }),
  ]) {
    assert.throws(
      () => assertNoOfferOverlap(candidate, [existing]),
      (error) => {
        assert.ok(error instanceof OfferError, `expected OfferError, got ${error?.name}`);
        assert.equal(error.name, "OverlappingValidityError");
        assert.equal(error.code, "OVERLAPPING_VALIDITY");
        return true;
      },
    );
  }
});

test("entry supersedes: requires matching id, list, sellable and currency", () => {
  const previous = entry({ id: "entry-old" });
  const replacement = entry({
    id: "entry-new",
    supersedesId: "entry-old",
    validFrom: instant("2026-01-10T00:00:00Z"),
    validTo: instant("2026-01-20T00:00:00Z"),
  });

  assert.equal(assertEntrySupersedes(replacement, previous), undefined);

  const mismatches = [
    replacement,
    entry({
      id: "no-ref",
      supersedesId: undefined,
      validFrom: instant("2026-01-10T00:00:00Z"),
      validTo: instant("2026-01-20T00:00:00Z"),
    }),
    entry({
      id: "wrong-ref",
      supersedesId: "entry-other",
      validFrom: instant("2026-01-10T00:00:00Z"),
      validTo: instant("2026-01-20T00:00:00Z"),
    }),
  ];
  assert.throws(
    () => assertEntrySupersedes(mismatches[0], entry({ id: "entry-other" })),
    (error) => {
      assert.ok(error instanceof PriceEntryError);
      assert.equal(error.name, "InvalidSupersedesError");
      assert.equal(error.code, "INVALID_SUPERSEDES");
      return true;
    },
  );
  for (const candidate of [mismatches[1], mismatches[2]]) {
    assert.throws(
      () => assertEntrySupersedes(candidate, previous),
      (error) => error.code === "INVALID_SUPERSEDES" && error.name === "InvalidSupersedesError",
    );
  }

  const wrongScope = [
    entry({
      id: "new-list",
      listId: "list-2",
      supersedesId: "entry-old",
      validFrom: instant("2026-01-10T00:00:00Z"),
      validTo: instant("2026-01-20T00:00:00Z"),
    }),
    entry({
      id: "new-sellable",
      sellableId: SellableId.from("variant-2"),
      supersedesId: "entry-old",
      validFrom: instant("2026-01-10T00:00:00Z"),
      validTo: instant("2026-01-20T00:00:00Z"),
    }),
    entry({
      id: "new-currency",
      amount: amount("10.00", USD),
      supersedesId: "entry-old",
      validFrom: instant("2026-01-10T00:00:00Z"),
      validTo: instant("2026-01-20T00:00:00Z"),
    }),
  ];
  for (const candidate of wrongScope) {
    assert.throws(
      () => assertEntrySupersedes(candidate, previous),
      (error) => error instanceof PriceEntryError && error.code === "INVALID_SUPERSEDES",
    );
  }
});

test("offer supersedes: requires matching id, sellable and currency", () => {
  const previous = offer({ id: "offer-old" });
  const replacement = offer({
    id: "offer-new",
    supersedesId: "offer-old",
    validFrom: instant("2026-01-10T00:00:00Z"),
    validTo: instant("2026-01-20T00:00:00Z"),
  });

  assert.equal(assertOfferSupersedes(replacement, previous), undefined);

  const mismatches = [
    replacement,
    offer({
      id: "no-ref",
      supersedesId: undefined,
      validFrom: instant("2026-01-10T00:00:00Z"),
      validTo: instant("2026-01-20T00:00:00Z"),
    }),
    offer({
      id: "new-sellable",
      sellableId: SellableId.from("variant-2"),
      supersedesId: "offer-old",
      validFrom: instant("2026-01-10T00:00:00Z"),
      validTo: instant("2026-01-20T00:00:00Z"),
    }),
    offer({
      id: "new-currency",
      amount: amount("10.00", USD),
      supersedesId: "offer-old",
      validFrom: instant("2026-01-10T00:00:00Z"),
      validTo: instant("2026-01-20T00:00:00Z"),
    }),
    offer({
      id: "no-ref-2",
      supersedesId: undefined,
      validFrom: instant("2026-01-10T00:00:00Z"),
      validTo: instant("2026-01-20T00:00:00Z"),
    }),
  ];

  assert.throws(
    () => assertOfferSupersedes(mismatches[0], offer({ id: "offer-other" })),
    (error) => {
      assert.ok(error instanceof OfferError);
      assert.equal(error.name, "InvalidSupersedesError");
      assert.equal(error.code, "INVALID_SUPERSEDES");
      return true;
    },
  );
  for (const candidate of [mismatches[1], mismatches[2], mismatches[3]]) {
    assert.throws(
      () => assertOfferSupersedes(candidate, previous),
      (error) => error instanceof OfferError && error.code === "INVALID_SUPERSEDES",
    );
  }
});
