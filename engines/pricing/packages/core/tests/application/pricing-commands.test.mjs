import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryPricingRepository } from "../../dist/index.js";
import {
  UYU,
  USD,
  amount,
  instant,
  setupPricing,
  assertApplicationError,
  assertDomainError,
} from "./support.mjs";

test("Price lists: create, rename, deactivate and activate keep an append-only bookmark for prices", async () => {
  const { commands, queries } = setupPricing();

  const created = await commands.createPriceList({ id: "list-1", name: "  Mostrador  " });
  assert.equal(created.id, "list-1");
  assert.equal(created.name, "Mostrador");
  assert.equal(created.active, true);

  const renamed = await commands.renamePriceList("list-1", "Salon");
  assert.equal(renamed.name, "Salon");
  assert.equal(renamed.active, true);

  await commands.addPrice({
    id: "entry-1",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("10.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });

  const inactive = await commands.deactivatePriceList("list-1");
  assert.equal(inactive.active, false);
  assert.equal((await queries.getPriceList("list-1")).active, false);
  assert.deepEqual(
    (await queries.listPriceLists()).map((list) => list.id),
    ["list-1"],
  );
  assert.deepEqual(
    (await queries.priceHistory("list-1")).map((entry) => entry.id),
    ["entry-1"],
  );

  const active = await commands.activatePriceList("list-1");
  assert.equal(active.active, true);

  await assert.rejects(commands.createPriceList({ id: "list-1", name: "Otra" }), (error) =>
    assertApplicationError(error, "PriceListAlreadyExistsError", "PRICE_LIST_ALREADY_EXISTS"),
  );
  await assert.rejects(commands.renamePriceList("list-9", "Otra"), (error) =>
    assertApplicationError(error, "PriceListNotFoundError", "PRICE_LIST_NOT_FOUND"),
  );
  await assert.rejects(commands.activatePriceList("list-9"), (error) =>
    assertApplicationError(error, "PriceListNotFoundError", "PRICE_LIST_NOT_FOUND"),
  );
  await assert.rejects(commands.deactivatePriceList("list-9"), (error) =>
    assertApplicationError(error, "PriceListNotFoundError", "PRICE_LIST_NOT_FOUND"),
  );
});

test("addPrice: validates domain rules, rejects overlaps and inactive lists without writing", async () => {
  const { commands, queries, store } = setupPricing();
  await commands.createPriceList({ id: "list-1", name: "Mostrador" });

  const open = await commands.addPrice({
    id: "entry-1",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("10.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
    validTo: instant("2026-02-01T00:00:00.000Z"),
  });
  assert.equal(open.id, "entry-1");
  assert.equal(open.amount.toDecimal(), "10.00");
  assert.equal(open.currency.equals(UYU), true);
  assert.equal(open.origin, "list");

  const zero = await commands.addPrice({
    id: "entry-zero",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("0.00", USD),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
    validTo: instant("2026-02-01T00:00:00.000Z"),
    origin: "manual",
  });
  assert.equal(zero.amount.minorUnits, 0n);
  assert.equal(zero.origin, "manual");

  const touching = await commands.addPrice({
    id: "entry-2",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("12.00"),
    validFrom: instant("2026-02-01T00:00:00.000Z"),
  });
  assert.equal(touching.id, "entry-2");

  const otherSellable = await commands.addPrice({
    id: "entry-other",
    listId: "list-1",
    sellableId: "variant-2",
    amount: amount("99.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });
  assert.equal(otherSellable.id, "entry-other");

  const before = (await queries.priceHistory("list-1")).length;

  await assert.rejects(
    commands.addPrice({
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("-1.00"),
      validFrom: instant("2026-03-01T00:00:00.000Z"),
    }),
    (error) => assertDomainError(error, "NegativePriceError", "NEGATIVE_PRICE"),
  );
  await assert.rejects(
    commands.addPrice({
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("10.00"),
      validFrom: instant("2026-03-01T00:00:00.000Z"),
      validTo: instant("2026-02-01T00:00:00.000Z"),
    }),
    (error) => assertDomainError(error, "InvalidValidityWindowError", "INVALID_VALIDITY_WINDOW"),
  );
  await assert.rejects(
    commands.addPrice({
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("10.00"),
      validFrom: instant("2026-02-01T00:00:00.000Z"),
      validTo: instant("2026-03-01T00:00:00.000Z"),
    }),
    (error) => assertDomainError(error, "OverlappingValidityError", "OVERLAPPING_VALIDITY"),
  );
  await assert.rejects(
    commands.addPrice({
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("10.00"),
      validFrom: instant("2026-03-01T00:00:00.000Z"),
      supersedesId: "missing-entry",
    }),
    (error) => assertDomainError(error, "InvalidSupersedesError", "INVALID_SUPERSEDES"),
  );
  await assert.rejects(
    commands.addPrice({
      listId: "list-1",
      sellableId: "variant-2",
      amount: amount("10.00"),
      validFrom: instant("2026-03-01T00:00:00.000Z"),
      supersedesId: "entry-1",
    }),
    (error) => assertDomainError(error, "InvalidSupersedesError", "INVALID_SUPERSEDES"),
  );

  await commands.deactivatePriceList("list-1");
  await assert.rejects(
    commands.addPrice({
      id: "entry-inactive",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("10.00"),
      validFrom: instant("2026-03-01T00:00:00.000Z"),
    }),
    (error) => assertDomainError(error, "PriceListInactiveError", "PRICE_LIST_INACTIVE"),
  );
  assert.equal((await queries.priceHistory("list-1")).length, before);
  assert.equal(await store.priceEntries.findById("entry-inactive"), null);

  await assert.rejects(
    commands.addPrice({
      listId: "missing-list",
      sellableId: "variant-1",
      amount: amount("10.00"),
      validFrom: instant("2026-03-01T00:00:00.000Z"),
    }),
    (error) => assertApplicationError(error, "PriceListNotFoundError", "PRICE_LIST_NOT_FOUND"),
  );
});

test("addPrice: validates coherent supersedesId against the same list, sellable and currency", async () => {
  const { commands } = setupPricing();
  await commands.createPriceList({ id: "list-1", name: "Mostrador" });

  await commands.addPrice({
    id: "entry-old",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("10.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
    validTo: instant("2026-02-01T00:00:00.000Z"),
  });

  const replacement = await commands.addPrice({
    id: "entry-new",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("11.00"),
    validFrom: instant("2026-02-01T00:00:00.000Z"),
    supersedesId: "entry-old",
  });
  assert.equal(replacement.supersedesId, "entry-old");

  await assert.rejects(
    commands.addPrice({
      id: "entry-bad-currency",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("11.00", USD),
      validFrom: instant("2026-03-01T00:00:00.000Z"),
      supersedesId: "entry-old",
    }),
    (error) => assertDomainError(error, "InvalidSupersedesError", "INVALID_SUPERSEDES"),
  );
});

test("closePrice: closes once and keeps the entry readable in history", async () => {
  const { commands, queries } = setupPricing();
  await commands.createPriceList({ id: "list-1", name: "Mostrador" });
  await commands.addPrice({
    id: "entry-1",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("10.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });

  const closed = await commands.closePrice("entry-1", instant("2026-02-01T00:00:00.000Z"));
  assert.equal(closed.validTo.getTime(), instant("2026-02-01T00:00:00.000Z").getTime());
  assert.equal(closed.amount.toDecimal(), "10.00");

  await assert.rejects(
    commands.closePrice("entry-1", instant("2026-03-01T00:00:00.000Z")),
    (error) => assertDomainError(error, "ValidityAlreadyClosedError", "VALIDITY_ALREADY_CLOSED"),
  );
  await assert.rejects(
    commands.closePrice("missing", instant("2026-03-01T00:00:00.000Z")),
    (error) => assertApplicationError(error, "PriceEntryNotFoundError", "PRICE_ENTRY_NOT_FOUND"),
  );

  await commands.deactivatePriceList("list-1");
  const history = await queries.priceHistory("list-1");
  assert.equal(history.length, 1);
  assert.equal(history[0].validTo.getTime(), instant("2026-02-01T00:00:00.000Z").getTime());
});

test("changePrice: atomically closes the previous entry and publishes the replacement", async () => {
  const { commands, queries } = setupPricing();
  await commands.createPriceList({ id: "list-1", name: "Mostrador" });
  await commands.addPrice({
    id: "entry-old",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("10.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });

  const replacement = await commands.changePrice({
    id: "entry-new",
    supersedesId: "entry-old",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("12.50"),
    validFrom: instant("2026-03-01T00:00:00.000Z"),
  });

  assert.equal(replacement.id, "entry-new");
  assert.equal(replacement.supersedesId, "entry-old");
  assert.equal(replacement.amount.toDecimal(), "12.50");

  const history = await queries.priceHistory("list-1");
  assert.deepEqual(
    history.map((entry) => entry.id),
    ["entry-old", "entry-new"],
  );
  const old = history.find((entry) => entry.id === "entry-old");
  const current = history.find((entry) => entry.id === "entry-new");
  assert.equal(old.amount.toDecimal(), "10.00");
  assert.equal(old.validTo.getTime(), instant("2026-03-01T00:00:00.000Z").getTime());
  assert.equal(current.isOpen, true);

  await assert.rejects(
    commands.changePrice({
      id: "entry-again",
      supersedesId: "entry-old",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("13.00"),
      validFrom: instant("2026-04-01T00:00:00.000Z"),
    }),
    (error) => assertDomainError(error, "ValidityAlreadyClosedError", "VALIDITY_ALREADY_CLOSED"),
  );
});

test("changePrice: rolls back the close and the insert when any step fails", async () => {
  const { commands, queries, store } = setupPricing();
  await commands.createPriceList({ id: "list-1", name: "Mostrador" });
  await commands.createPriceList({ id: "list-2", name: "Mayorista" });
  await commands.addPrice({
    id: "entry-old",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("10.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });
  await commands.addPrice({
    id: "duplicate-id",
    listId: "list-2",
    sellableId: "variant-2",
    amount: amount("20.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });

  await assert.rejects(
    commands.changePrice({
      id: "duplicate-id",
      supersedesId: "entry-old",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("15.00"),
      validFrom: instant("2026-03-01T00:00:00.000Z"),
      idempotencyKey: "change-retry",
    }),
    (error) =>
      assertApplicationError(error, "PriceEntryAlreadyExistsError", "PRICE_ENTRY_ALREADY_EXISTS"),
  );

  const stillOpen = await store.priceEntries.findById("entry-old");
  assert.equal(stillOpen.isOpen, true);
  assert.equal(stillOpen.validTo, undefined);
  assert.equal((await queries.priceHistory("list-1")).length, 1);

  await assert.rejects(
    commands.changePrice({
      id: "entry-new",
      supersedesId: "entry-old",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("15.00"),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
    }),
    (error) => assertDomainError(error, "InvalidValidityWindowError", "INVALID_VALIDITY_WINDOW"),
  );
  assert.equal((await store.priceEntries.findById("entry-old")).isOpen, true);

  const retried = await commands.changePrice({
    id: "entry-new",
    supersedesId: "entry-old",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("15.00"),
    validFrom: instant("2026-03-01T00:00:00.000Z"),
    idempotencyKey: "change-retry",
  });
  assert.equal(retried.id, "entry-new");
  const old = await store.priceEntries.findById("entry-old");
  assert.equal(old.isOpen, false);
  assert.equal(old.validTo.getTime(), instant("2026-03-01T00:00:00.000Z").getTime());
  assert.equal((await queries.priceHistory("list-1")).length, 2);
});

test("changePrice: rejects inactive lists, mismatches and races between two replacements", async () => {
  const { commands, queries, store } = setupPricing();
  await commands.createPriceList({ id: "list-1", name: "Mostrador" });
  await commands.addPrice({
    id: "entry-old",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("10.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });

  await commands.deactivatePriceList("list-1");
  await assert.rejects(
    commands.changePrice({
      id: "entry-blocked",
      supersedesId: "entry-old",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("11.00"),
      validFrom: instant("2026-02-01T00:00:00.000Z"),
    }),
    (error) => assertDomainError(error, "PriceListInactiveError", "PRICE_LIST_INACTIVE"),
  );
  assert.equal((await store.priceEntries.findById("entry-old")).isOpen, true);

  await commands.activatePriceList("list-1");
  await assert.rejects(
    commands.changePrice({
      id: "entry-bad-scope",
      supersedesId: "entry-old",
      listId: "list-1",
      sellableId: "variant-2",
      amount: amount("11.00"),
      validFrom: instant("2026-02-01T00:00:00.000Z"),
    }),
    (error) => assertDomainError(error, "InvalidSupersedesError", "INVALID_SUPERSEDES"),
  );

  const results = await Promise.allSettled([
    commands.changePrice({
      id: "race-a",
      supersedesId: "entry-old",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("11.00"),
      validFrom: instant("2026-02-01T00:00:00.000Z"),
    }),
    commands.changePrice({
      id: "race-b",
      supersedesId: "entry-old",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("12.00"),
      validFrom: instant("2026-02-01T00:00:00.000Z"),
    }),
  ]);

  const fulfilled = results.filter((result) => result.status === "fulfilled");
  const rejected = results.filter((result) => result.status === "rejected");
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.name, "ValidityAlreadyClosedError");
  assert.equal(rejected[0].reason.code, "VALIDITY_ALREADY_CLOSED");

  const history = await queries.priceHistory("list-1");
  assert.equal(history.length, 2);
  assert.equal(history.filter((entry) => entry.isOpen).length, 1);
  assert.equal(history[0].id, "entry-old");
  assert.equal(history[0].isOpen, false);
});

test("Offers: add, supersede, close and keep independent history from list prices", async () => {
  const { commands, queries, store } = setupPricing();
  await commands.createPriceList({ id: "list-1", name: "Mostrador" });
  await commands.addPrice({
    id: "entry-1",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("10.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });

  const offer = await commands.addOffer({
    id: "offer-1",
    sellableId: "variant-1",
    amount: amount("8.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
    validTo: instant("2026-02-01T00:00:00.000Z"),
  });
  assert.equal(offer.id, "offer-1");
  assert.equal(offer.amount.toDecimal(), "8.00");

  await assert.rejects(
    commands.addOffer({
      id: "offer-overlap",
      sellableId: "variant-1",
      amount: amount("7.00"),
      validFrom: instant("2026-01-15T00:00:00.000Z"),
    }),
    (error) => assertDomainError(error, "OverlappingValidityError", "OVERLAPPING_VALIDITY"),
  );
  await assert.rejects(
    commands.addOffer({
      sellableId: "variant-1",
      amount: amount("-1.00"),
      validFrom: instant("2026-02-01T00:00:00.000Z"),
    }),
    (error) => assertDomainError(error, "NegativePriceError", "NEGATIVE_PRICE"),
  );
  await assert.rejects(
    commands.addOffer({
      sellableId: "variant-1",
      amount: amount("7.00"),
      validFrom: instant("2026-02-01T00:00:00.000Z"),
      supersedesId: "missing-offer",
    }),
    (error) => assertDomainError(error, "InvalidSupersedesError", "INVALID_SUPERSEDES"),
  );

  const next = await commands.addOffer({
    id: "offer-2",
    sellableId: "variant-1",
    amount: amount("9.00"),
    validFrom: instant("2026-02-01T00:00:00.000Z"),
    supersedesId: "offer-1",
  });
  assert.equal(next.supersedesId, "offer-1");

  const closed = await commands.closeOffer("offer-2", instant("2026-03-01T00:00:00.000Z"));
  assert.equal(closed.validTo.getTime(), instant("2026-03-01T00:00:00.000Z").getTime());
  await assert.rejects(
    commands.closeOffer("offer-2", instant("2026-04-01T00:00:00.000Z")),
    (error) => assertDomainError(error, "ValidityAlreadyClosedError", "VALIDITY_ALREADY_CLOSED"),
  );
  await assert.rejects(
    commands.closeOffer("missing", instant("2026-04-01T00:00:00.000Z")),
    (error) => assertApplicationError(error, "OfferNotFoundError", "OFFER_NOT_FOUND"),
  );

  const history = await queries.offerHistory("variant-1");
  assert.deepEqual(
    history.map((item) => item.id),
    ["offer-1", "offer-2"],
  );
  assert.equal((await queries.priceHistory("list-1")).length, 1);
  assert.equal((await store.offers.list()).length, 2);
});

test("Memory scope: rejects a missing or invalid company scope and isolates companies", async () => {
  for (const scope of [
    undefined,
    null,
    {},
    { companyId: "" },
    { companyId: "   " },
    { companyId: 7 },
  ]) {
    assert.throws(
      () => new InMemoryPricingRepository(scope),
      (error) => assertApplicationError(error, "InvalidCompanyScopeError", "INVALID_COMPANY_SCOPE"),
      JSON.stringify(scope),
    );
  }

  const companyA = setupPricing({ companyId: "company-a" });
  const companyB = setupPricing({ companyId: "company-b" });
  await companyA.commands.createPriceList({ id: "list-1", name: "A" });
  await companyA.commands.addPrice({
    id: "entry-1",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("10.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });

  assert.equal(await companyB.queries.getPriceList("list-1"), null);
  assert.deepEqual(await companyB.queries.listPriceLists(), []);
  assert.deepEqual(await companyB.queries.priceHistory("list-1"), []);
  await assert.rejects(
    companyB.commands.closePrice("entry-1", instant("2026-02-01T00:00:00.000Z")),
    (error) => assertApplicationError(error, "PriceEntryNotFoundError", "PRICE_ENTRY_NOT_FOUND"),
  );
  assert.equal((await companyA.store.priceEntries.findById("entry-1")).isOpen, true);

  const trimmed = new InMemoryPricingRepository({ companyId: "  company-c  " });
  assert.equal(trimmed.scope.companyId, "company-c");
});
