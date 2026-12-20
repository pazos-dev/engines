import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryPricingRepository, PricingCommands, SellableId } from "../../dist/index.js";
import { UYU, USD, amount, instant, setupPricing } from "./support.mjs";

function trackedStore(store, calls) {
  return {
    scope: store.scope,
    priceLists: store.priceLists,
    priceEntries: store.priceEntries,
    offers: store.offers,
    idempotency: store.idempotency,
    run: (work) =>
      store.run(async (repositories) =>
        work({
          ...repositories,
          priceEntries: {
            ...repositories.priceEntries,
            findByList: (...args) => {
              calls.entryHistoryReads += 1;
              return repositories.priceEntries.findByList(...args);
            },
            findOverlapping: (...args) => {
              calls.entryOverlapReads += 1;
              return repositories.priceEntries.findOverlapping(...args);
            },
          },
          offers: {
            ...repositories.offers,
            list: (...args) => {
              calls.offerHistoryReads += 1;
              return repositories.offers.list(...args);
            },
            findOverlapping: (...args) => {
              calls.offerOverlapReads += 1;
              return repositories.offers.findOverlapping(...args);
            },
          },
        }),
      ),
  };
}

test("Price lists: concurrent rename and deactivate keep both effects in memory", async () => {
  const { commands, queries } = setupPricing();
  await commands.createPriceList({ id: "list-1", name: "Mostrador" });

  await Promise.all([
    commands.renamePriceList("list-1", "Salon"),
    commands.deactivatePriceList("list-1"),
  ]);

  const list = await queries.getPriceList("list-1");
  assert.equal(list.name, "Salon");
  assert.equal(list.active, false);
});

test("commands: overlap validation uses targeted queries instead of full histories", async () => {
  const base = setupPricing();
  const calls = {
    entryHistoryReads: 0,
    entryOverlapReads: 0,
    offerHistoryReads: 0,
    offerOverlapReads: 0,
  };
  const store = trackedStore(base.store, calls);
  let generated = 0;
  const commands = new PricingCommands(store, { generateId: () => `gen-${++generated}` });
  await commands.createPriceList({ id: "list-1", name: "Mostrador" });

  await commands.addPrice({
    id: "entry-1",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("10.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
    validTo: instant("2026-02-01T00:00:00.000Z"),
  });
  await assert.rejects(
    commands.addPrice({
      id: "entry-overlap",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("11.00"),
      validFrom: instant("2026-01-15T00:00:00.000Z"),
      validTo: instant("2026-01-20T00:00:00.000Z"),
    }),
    (error) => error.code === "OVERLAPPING_VALIDITY",
  );
  await commands.addPrice({
    id: "entry-2",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("12.00"),
    validFrom: instant("2026-02-01T00:00:00.000Z"),
  });
  await commands.changePrice({
    id: "entry-3",
    supersedesId: "entry-2",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("13.00"),
    validFrom: instant("2026-03-01T00:00:00.000Z"),
  });

  assert.equal(calls.entryHistoryReads, 0);
  assert.ok(calls.entryOverlapReads >= 4);

  await commands.addOffer({
    id: "offer-1",
    sellableId: "variant-1",
    amount: amount("8.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });
  await assert.rejects(
    commands.addOffer({
      id: "offer-overlap",
      sellableId: "variant-1",
      amount: amount("7.00"),
      validFrom: instant("2026-01-15T00:00:00.000Z"),
    }),
    (error) => error.code === "OVERLAPPING_VALIDITY",
  );

  assert.equal(calls.offerHistoryReads, 0);
  assert.ok(calls.offerOverlapReads >= 2);
});

test("findOverlapping: filters list, sellable, currency and half-open validity in memory", async () => {
  const store = new InMemoryPricingRepository({ companyId: "company-a" });
  const commands = new PricingCommands(store);
  await commands.createPriceList({ id: "list-1", name: "Mostrador" });
  await commands.createPriceList({ id: "list-2", name: "Mayorista" });

  const entries = [
    {
      id: "entry-1",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("10.00"),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
      validTo: instant("2026-02-01T00:00:00.000Z"),
    },
    {
      id: "entry-2",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("12.00"),
      validFrom: instant("2026-02-01T00:00:00.000Z"),
      validTo: instant("2026-03-01T00:00:00.000Z"),
    },
    {
      id: "entry-usd",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("5.00", USD),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
      validTo: instant("2026-02-01T00:00:00.000Z"),
    },
    {
      id: "entry-sellable",
      listId: "list-1",
      sellableId: "variant-2",
      amount: amount("20.00"),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
      validTo: instant("2026-02-01T00:00:00.000Z"),
    },
    {
      id: "entry-list",
      listId: "list-2",
      sellableId: "variant-1",
      amount: amount("30.00"),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
      validTo: instant("2026-02-01T00:00:00.000Z"),
    },
  ];
  for (const entry of entries) await commands.addPrice(entry);

  const touchingStart = await store.priceEntries.findOverlapping(
    "list-1",
    SellableId.from("variant-1"),
    UYU,
    instant("2026-02-01T00:00:00.000Z"),
    instant("2026-03-01T00:00:00.000Z"),
  );
  assert.deepEqual(
    touchingStart.map((entry) => entry.id),
    ["entry-2"],
  );

  const openEnded = await store.priceEntries.findOverlapping(
    "list-1",
    SellableId.from("variant-1"),
    UYU,
    instant("2026-02-15T00:00:00.000Z"),
    undefined,
  );
  assert.deepEqual(
    openEnded.map((entry) => entry.id),
    ["entry-2"],
  );

  await commands.addOffer({
    id: "offer-1",
    sellableId: "variant-1",
    amount: amount("8.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
    validTo: instant("2026-02-01T00:00:00.000Z"),
  });
  await commands.addOffer({
    id: "offer-2",
    sellableId: "variant-1",
    amount: amount("9.00"),
    validFrom: instant("2026-02-01T00:00:00.000Z"),
  });
  await commands.addOffer({
    id: "offer-usd",
    sellableId: "variant-1",
    amount: amount("3.00", USD),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });

  const overlappingOffers = await store.offers.findOverlapping(
    SellableId.from("variant-1"),
    UYU,
    instant("2026-02-01T00:00:00.000Z"),
    instant("2026-02-15T00:00:00.000Z"),
  );
  assert.deepEqual(
    overlappingOffers.map((offer) => offer.id),
    ["offer-2"],
  );
});

test("closeOpen: closes only validity, preserves immutable fields and returns false once closed", async () => {
  const store = new InMemoryPricingRepository({ companyId: "company-a" });
  const commands = new PricingCommands(store);
  await commands.createPriceList({ id: "list-1", name: "Mostrador" });
  await commands.addPrice({
    id: "entry-1",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("10.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
    origin: "manual",
  });
  await commands.addOffer({
    id: "offer-1",
    sellableId: "variant-1",
    amount: amount("8.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });

  const closedAt = instant("2026-02-01T00:00:00.000Z");
  assert.equal(await store.priceEntries.closeOpen("entry-1", closedAt), true);
  const entry = await store.priceEntries.findById("entry-1");
  assert.equal(entry.listId, "list-1");
  assert.equal(entry.sellableId.value, "variant-1");
  assert.equal(entry.amount.minorUnits, 1000n);
  assert.equal(entry.currency.code, "UYU");
  assert.equal(entry.validFrom.getTime(), instant("2026-01-01T00:00:00.000Z").getTime());
  assert.equal(entry.validTo.getTime(), closedAt.getTime());
  assert.equal(entry.origin, "manual");
  assert.equal(entry.supersedesId, undefined);
  assert.equal(
    await store.priceEntries.closeOpen("entry-1", instant("2026-03-01T00:00:00.000Z")),
    false,
  );
  assert.equal(await store.priceEntries.closeOpen("missing", closedAt), false);

  assert.equal(await store.offers.closeOpen("offer-1", closedAt), true);
  const offer = await store.offers.findById("offer-1");
  assert.equal(offer.sellableId.value, "variant-1");
  assert.equal(offer.amount.minorUnits, 800n);
  assert.equal(offer.validFrom.getTime(), instant("2026-01-01T00:00:00.000Z").getTime());
  assert.equal(offer.validTo.getTime(), closedAt.getTime());
  assert.equal(await store.offers.closeOpen("offer-1", instant("2026-03-01T00:00:00.000Z")), false);
  assert.equal(await store.offers.closeOpen("missing", closedAt), false);
});
