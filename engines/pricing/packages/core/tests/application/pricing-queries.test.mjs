import test from "node:test";
import assert from "node:assert/strict";
import { PricingQueries } from "../../dist/index.js";
import {
  UYU,
  USD,
  amount,
  instant,
  setupPricing,
  assertApplicationError,
  assertDomainError,
} from "./support.mjs";

function instrumentStore(store) {
  const reads = { entryBatch: 0, offerBatch: 0 };
  const instrumented = {
    scope: store.scope,
    priceLists: store.priceLists,
    priceEntries: {
      insert: (entry) => store.priceEntries.insert(entry),
      closeOpen: (id, validTo) => store.priceEntries.closeOpen(id, validTo),
      findById: (id) => store.priceEntries.findById(id),
      findOverlapping: (...args) => store.priceEntries.findOverlapping(...args),
      findByList: (listId, sellableId) => store.priceEntries.findByList(listId, sellableId),
      findVigent: (...args) => {
        reads.entryBatch += 1;
        return store.priceEntries.findVigent(...args);
      },
    },
    offers: {
      insert: (offer) => store.offers.insert(offer),
      closeOpen: (id, validTo) => store.offers.closeOpen(id, validTo),
      findById: (id) => store.offers.findById(id),
      findOverlapping: (...args) => store.offers.findOverlapping(...args),
      list: (sellableId) => store.offers.list(sellableId),
      findVigent: (...args) => {
        reads.offerBatch += 1;
        return store.offers.findVigent(...args);
      },
    },
    idempotency: store.idempotency,
    run: (work) => store.run((repositories) => work(repositories)),
  };
  return { store: instrumented, reads };
}

test("resolve: applies half-open boundaries and returns null when there is no valid entry", async () => {
  const { commands, queries } = setupPricing({
    config: { defaultCurrency: new Map([["company-a", UYU]]) },
  });
  await commands.createPriceList({ id: "list-1", name: "Mostrador" });
  await commands.addPrice({
    id: "entry-1",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("10.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
    validTo: instant("2026-02-01T00:00:00.000Z"),
  });
  await commands.addPrice({
    id: "entry-2",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("12.00"),
    validFrom: instant("2026-02-01T00:00:00.000Z"),
  });

  const before = await queries.resolve("list-1", "variant-1", instant("2025-12-31T23:59:59.999Z"));
  assert.equal(before, null);

  const atFrom = await queries.resolve("list-1", "variant-1", instant("2026-01-01T00:00:00.000Z"));
  assert.equal(atFrom.id, "entry-1");

  const atTo = await queries.resolve("list-1", "variant-1", instant("2026-02-01T00:00:00.000Z"));
  assert.equal(atTo.id, "entry-2");
  assert.equal(atTo.amount.toDecimal(), "12.00");

  const otherSellable = await queries.resolve("list-1", "variant-2", atFrom.validFrom);
  assert.equal(otherSellable, null);

  const unknownList = await queries.resolve("missing-list", "variant-1", atFrom.validFrom);
  assert.equal(unknownList, null);
});

test("resolve: inactive lists reject while list and history reads still work", async () => {
  const { commands, queries } = setupPricing({
    config: { defaultCurrency: new Map([["company-a", UYU]]) },
  });
  await commands.createPriceList({ id: "list-1", name: "Mostrador" });
  await commands.addPrice({
    id: "entry-1",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("10.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });
  await commands.deactivatePriceList("list-1");

  for (const action of [
    () => queries.resolve("list-1", "variant-1", instant("2026-01-15T00:00:00.000Z")),
    () => queries.resolveMany("list-1", ["variant-1"], instant("2026-01-15T00:00:00.000Z")),
  ]) {
    await assert.rejects(action, (error) =>
      assertDomainError(error, "PriceListInactiveError", "PRICE_LIST_INACTIVE"),
    );
  }

  assert.equal((await queries.getPriceList("list-1")).active, false);
  assert.deepEqual(await queries.listPriceLists(), [await queries.getPriceList("list-1")]);
  assert.deepEqual(
    (await queries.priceHistory("list-1")).map((entry) => entry.id),
    ["entry-1"],
  );
});

test("resolveMany: one batch read, preserves input order and keeps duplicates", async () => {
  const base = setupPricing({ config: { defaultCurrency: new Map([["company-a", UYU]]) } });
  await base.commands.createPriceList({ id: "list-1", name: "Mostrador" });
  for (const [id, sellable, text] of [
    ["entry-1", "variant-1", "10.00"],
    ["entry-2", "variant-2", "20.00"],
    ["entry-3", "variant-3", "30.00"],
  ]) {
    await base.commands.addPrice({
      id,
      listId: "list-1",
      sellableId: sellable,
      amount: amount(text),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
    });
  }
  const { store, reads } = instrumentStore(base.store);
  const queries = new PricingQueries(store, { defaultCurrency: new Map([["company-a", UYU]]) });

  const resolved = await queries.resolveMany(
    "list-1",
    ["variant-3", "missing", "variant-1", "variant-3", "variant-2"],
    instant("2026-01-15T00:00:00.000Z"),
  );

  assert.deepEqual(
    resolved.map((entry) => entry?.id ?? null),
    ["entry-3", null, "entry-1", "entry-3", "entry-2"],
  );
  assert.equal(reads.entryBatch, 1);
  assert.deepEqual(
    await queries.resolveMany("list-1", [], instant("2026-01-15T00:00:00.000Z")),
    [],
  );
  assert.equal(reads.entryBatch, 1, "an empty batch does not need a read");
});

test("resolve and resolveMany: use explicit currency or the company default per list item", async () => {
  const { commands, queries } = setupPricing({
    config: { defaultCurrency: new Map([["company-a", UYU]]) },
  });
  await commands.createPriceList({ id: "list-1", name: "Multimoneda" });
  await commands.addPrice({
    id: "entry-uyu",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("10.00", UYU),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });
  await commands.addPrice({
    id: "entry-usd",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("5.00", USD),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });

  const at = instant("2026-01-15T00:00:00.000Z");
  assert.equal((await queries.resolve("list-1", "variant-1", at)).id, "entry-uyu");
  assert.equal((await queries.resolve("list-1", "variant-1", at, USD)).id, "entry-usd");
  assert.deepEqual(
    (await queries.resolveMany("list-1", ["variant-1"], at, USD)).map((entry) => entry.id),
    ["entry-usd"],
  );
});

test("resolveOffer and resolveOffers: resolve independently in batch and keep order", async () => {
  const base = setupPricing({ config: { defaultCurrency: new Map([["company-a", UYU]]) } });
  await base.commands.createPriceList({ id: "list-1", name: "Mostrador" });
  await base.commands.addPrice({
    id: "entry-1",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("10.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });
  await base.commands.addOffer({
    id: "offer-1",
    sellableId: "variant-1",
    amount: amount("8.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
    validTo: instant("2026-02-01T00:00:00.000Z"),
  });
  await base.commands.addOffer({
    id: "offer-2",
    sellableId: "variant-2",
    amount: amount("6.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });
  await base.commands.addOffer({
    id: "offer-usd",
    sellableId: "variant-1",
    amount: amount("3.00", USD),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
    validTo: instant("2026-02-01T00:00:00.000Z"),
  });

  const at = instant("2026-01-15T00:00:00.000Z");
  const listPrice = await base.queries.resolve("list-1", "variant-1", at);
  const offer = await base.queries.resolveOffer("variant-1", at);
  assert.equal(listPrice.id, "entry-1");
  assert.equal(offer.id, "offer-1");
  assert.notEqual(offer.amount.toDecimal(), listPrice.amount.toDecimal());

  assert.equal((await base.queries.resolveOffer("variant-1", at, USD)).id, "offer-usd");
  assert.equal(
    await base.queries.resolveOffer("variant-1", instant("2026-02-01T00:00:00.000Z")),
    null,
  );
  assert.equal(
    (await base.queries.resolveOffer("variant-2", instant("2026-02-01T00:00:00.000Z"))).id,
    "offer-2",
  );

  const { store, reads } = instrumentStore(base.store);
  const queries = new PricingQueries(store, { defaultCurrency: new Map([["company-a", UYU]]) });
  const resolved = await queries.resolveOffers(
    ["variant-2", "missing", "variant-1", "variant-2"],
    at,
  );
  assert.deepEqual(
    resolved.map((item) => item?.id ?? null),
    ["offer-2", null, "offer-1", "offer-2"],
  );
  assert.equal(reads.offerBatch, 1);
  assert.deepEqual(await queries.resolveOffers([], at), []);
  assert.equal(reads.offerBatch, 1);
});

test("defaultCurrency: resolves per company through a map or resolver and fails when missing", async () => {
  const mapA = setupPricing({ config: { defaultCurrency: new Map([["company-a", UYU]]) } });
  const mapB = setupPricing({
    companyId: "company-b",
    config: { defaultCurrency: new Map([["company-b", USD]]) },
  });
  for (const [setup, currency, text] of [
    [mapA, UYU, "10.00"],
    [mapB, USD, "5.00"],
  ]) {
    await setup.commands.createPriceList({ id: "list-1", name: "Mostrador" });
    await setup.commands.addPrice({
      id: "entry-1",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount(text, currency),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
    });
  }
  const at = instant("2026-01-15T00:00:00.000Z");
  assert.equal((await mapA.queries.resolve("list-1", "variant-1", at)).currency.code, "UYU");
  assert.equal((await mapB.queries.resolve("list-1", "variant-1", at)).currency.code, "USD");

  const resolverSetup = setupPricing({
    config: {
      defaultCurrency: (companyId) => (companyId === "company-a" ? USD : undefined),
    },
  });
  await resolverSetup.commands.createPriceList({ id: "list-1", name: "Mostrador" });
  await resolverSetup.commands.addPrice({
    id: "entry-1",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("4.00", USD),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });
  assert.equal(
    (await resolverSetup.queries.resolve("list-1", "variant-1", at)).currency.code,
    "USD",
  );

  const missing = setupPricing({ config: { defaultCurrency: new Map([["other", UYU]]) } });
  await missing.commands.createPriceList({ id: "list-1", name: "Mostrador" });
  await missing.commands.addOffer({
    id: "offer-1",
    sellableId: "variant-1",
    amount: amount("3.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });
  for (const action of [
    () => missing.queries.resolve("list-1", "variant-1", at),
    () => missing.queries.resolveMany("list-1", ["variant-1"], at),
    () => missing.queries.resolveOffer("variant-1", at),
    () => missing.queries.resolveOffers(["variant-1"], at),
  ]) {
    await assert.rejects(action, (error) =>
      assertApplicationError(
        error,
        "DefaultCurrencyNotConfiguredError",
        "DEFAULT_CURRENCY_NOT_CONFIGURED",
      ),
    );
  }
  assert.equal(
    await missing.queries.resolve("list-1", "variant-1", at, UYU),
    null,
    "an explicit currency does not need the company default",
  );
  assert.equal((await missing.queries.resolveOffer("variant-1", at, UYU)).id, "offer-1");

  const noConfig = setupPricing();
  await noConfig.commands.createPriceList({ id: "list-1", name: "Mostrador" });
  await assert.rejects(noConfig.queries.resolve("list-1", "variant-1", at), (error) =>
    assertApplicationError(
      error,
      "DefaultCurrencyNotConfiguredError",
      "DEFAULT_CURRENCY_NOT_CONFIGURED",
    ),
  );
});

test("queries: reject malformed query inputs through named errors", async () => {
  const { queries } = setupPricing({ config: { defaultCurrency: new Map([["company-a", UYU]]) } });

  await assert.rejects(
    queries.resolve("list-1", "", instant("2026-01-01T00:00:00.000Z")),
    (error) => assertDomainError(error, "InvalidSellableIdError", "INVALID_SELLABLE_ID"),
  );
  await assert.rejects(queries.resolve("list-1", "variant-1", new Date("invalid")), (error) =>
    assertApplicationError(error, "InvalidPricingQueryError", "INVALID_QUERY"),
  );
  await assert.rejects(
    queries.resolveMany("list-1", ["variant-1", "  "], instant("2026-01-01T00:00:00.000Z")),
    (error) => assertDomainError(error, "InvalidSellableIdError", "INVALID_SELLABLE_ID"),
  );
});
