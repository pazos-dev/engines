import test from "node:test";
import assert from "node:assert/strict";
import {
  InMemoryPricingRepository,
  Offer,
  PriceEntry,
  PricingCommands,
  PricingQueries,
  SellableId,
  pricingFingerprint,
} from "@pazos-dev/pricing-core";
import { Money } from "@pazos-dev/money";
import { PostgresPricingRepository, PricingPostgresError } from "../dist/index.js";
import { UYU, USD, amount, instant, sequence, withDatabase } from "./support/fixtures.mjs";

function entryView(entry) {
  if (entry === null) return null;
  return {
    id: entry.id,
    listId: entry.listId,
    sellableId: entry.sellableId.value,
    amount: entry.amount.toJSON(),
    validFrom: entry.validFrom.toISOString(),
    validTo: entry.validTo?.toISOString() ?? null,
    origin: entry.origin,
    supersedesId: entry.supersedesId ?? null,
  };
}

function offerView(offer) {
  if (offer === null) return null;
  return {
    id: offer.id,
    sellableId: offer.sellableId.value,
    amount: offer.amount.toJSON(),
    validFrom: offer.validFrom.toISOString(),
    validTo: offer.validTo?.toISOString() ?? null,
    supersedesId: offer.supersedesId ?? null,
  };
}

function listView(list) {
  return list === null ? null : { id: list.id, name: list.name, active: list.active };
}

async function failure(action) {
  try {
    await action();
    return null;
  } catch (error) {
    return { name: error.name, code: error.code ?? null };
  }
}

function pricingQueriesFor(repository) {
  return new PricingQueries(repository, {
    defaultCurrency: new Map([["company-a", UYU]]),
  });
}

async function parityScenario(repository) {
  const commands = new PricingCommands(repository, { generateId: sequence("gen") });
  const queries = pricingQueriesFor(repository);
  const result = {};

  result.createdList = listView(
    await commands.createPriceList({ id: "list-1", name: "  Mostrador  " }),
  );
  result.renamedList = listView(await commands.renamePriceList("list-1", "Salon"));
  await commands.createPriceList({ id: "list-2", name: "Mayorista" });

  await commands.addPrice({
    id: "entry-1",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("10.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
    validTo: instant("2026-02-01T00:00:00.000Z"),
  });
  result.zero = entryView(
    await commands.addPrice({
      id: "entry-zero",
      listId: "list-1",
      sellableId: "variant-2",
      amount: amount("0.00", USD),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
      validTo: instant("2026-02-01T00:00:00.000Z"),
      origin: "manual",
    }),
  );
  await commands.addPrice({
    id: "entry-2",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("12.00"),
    validFrom: instant("2026-02-01T00:00:00.000Z"),
  });
  await commands.addPrice({
    id: "entry-usd",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("5.00", USD),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });
  await commands.addPrice({
    id: "entry-other",
    listId: "list-1",
    sellableId: "variant-3",
    amount: amount("30.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });
  result.change = entryView(
    await commands.changePrice({
      id: "entry-3",
      supersedesId: "entry-2",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("13.00"),
      validFrom: instant("2026-03-01T00:00:00.000Z"),
    }),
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
    supersedesId: "offer-1",
  });
  await commands.addOffer({
    id: "offer-usd",
    sellableId: "variant-1",
    amount: amount("3.00", USD),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });
  result.closedOffer = offerView(
    await commands.closeOffer("offer-2", instant("2026-03-01T00:00:00.000Z")),
  );

  const atJan = instant("2026-01-15T00:00:00.000Z");
  const atFeb = instant("2026-02-01T00:00:00.000Z");
  const atFeb15 = instant("2026-02-15T00:00:00.000Z");
  const atMar = instant("2026-03-01T00:00:00.000Z");
  result.resolve = {
    before: entryView(
      await queries.resolve("list-1", "variant-1", instant("2025-12-31T23:59:59.999Z")),
    ),
    jan: entryView(await queries.resolve("list-1", "variant-1", atJan)),
    feb: entryView(await queries.resolve("list-1", "variant-1", atFeb)),
    mar: entryView(await queries.resolve("list-1", "variant-1", atMar)),
    usd: entryView(await queries.resolve("list-1", "variant-1", atJan, USD)),
    missingSellable: entryView(await queries.resolve("list-1", "missing", atJan)),
    missingList: entryView(await queries.resolve("missing-list", "variant-1", atJan)),
  };
  result.resolveMany = (
    await queries.resolveMany("list-1", ["variant-3", "missing", "variant-1", "variant-3"], atJan)
  ).map(entryView);
  result.resolveManyUsd = (await queries.resolveMany("list-1", ["variant-1"], atJan, USD)).map(
    entryView,
  );
  result.offerResolve = {
    jan: offerView(await queries.resolveOffer("variant-1", atJan)),
    feb: offerView(await queries.resolveOffer("variant-1", atFeb15)),
    mar: offerView(await queries.resolveOffer("variant-1", atMar)),
    usd: offerView(await queries.resolveOffer("variant-1", atJan, USD)),
    missing: offerView(await queries.resolveOffer("missing", atJan)),
  };
  result.resolveOffers = (
    await queries.resolveOffers(["variant-1", "missing", "variant-1"], atFeb15)
  ).map(offerView);

  result.lists = (await queries.listPriceLists()).map(listView);
  result.list1 = listView(await queries.getPriceList("list-1"));
  result.history = (await queries.priceHistory("list-1")).map(entryView);
  result.historySellable = (await queries.priceHistory("list-1", "variant-1")).map(entryView);
  result.offerHistory = (await queries.offerHistory()).map(offerView);
  result.offerHistorySellable = (await queries.offerHistory("variant-1")).map(offerView);

  await commands.addPrice({
    id: "entry-list-2",
    listId: "list-2",
    sellableId: "variant-1",
    amount: amount("50.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
  });
  await commands.deactivatePriceList("list-2");
  result.inactiveResolve = await failure(() => queries.resolve("list-2", "variant-1", atJan));
  result.inactiveResolveMany = await failure(() =>
    queries.resolveMany("list-2", ["variant-1"], atJan),
  );
  result.inactiveAdd = await failure(() =>
    commands.addPrice({
      id: "entry-inactive",
      listId: "list-2",
      sellableId: "variant-1",
      amount: amount("1.00"),
      validFrom: instant("2026-04-01T00:00:00.000Z"),
    }),
  );
  result.inactiveHistory = (await queries.priceHistory("list-2")).map(entryView);

  result.errors = {
    duplicateList: await failure(() => commands.createPriceList({ id: "list-1", name: "Dup" })),
    renameMissing: await failure(() => commands.renamePriceList("missing", "X")),
    activateMissing: await failure(() => commands.activatePriceList("missing")),
    deactivateMissing: await failure(() => commands.deactivatePriceList("missing")),
    addMissingList: await failure(() =>
      commands.addPrice({
        listId: "missing",
        sellableId: "variant-1",
        amount: amount("1.00"),
        validFrom: instant("2026-04-01T00:00:00.000Z"),
      }),
    ),
    negative: await failure(() =>
      commands.addPrice({
        listId: "list-1",
        sellableId: "variant-1",
        amount: amount("-1.00"),
        validFrom: instant("2026-04-01T00:00:00.000Z"),
      }),
    ),
    invalidWindow: await failure(() =>
      commands.addPrice({
        listId: "list-1",
        sellableId: "variant-1",
        amount: amount("1.00"),
        validFrom: instant("2026-04-01T00:00:00.000Z"),
        validTo: instant("2026-03-01T00:00:00.000Z"),
      }),
    ),
    overlap: await failure(() =>
      commands.addPrice({
        listId: "list-1",
        sellableId: "variant-1",
        amount: amount("1.00"),
        validFrom: instant("2026-02-15T00:00:00.000Z"),
      }),
    ),
    invalidSupersedes: await failure(() =>
      commands.addPrice({
        listId: "list-1",
        sellableId: "variant-2",
        amount: amount("1.00"),
        validFrom: instant("2026-04-01T00:00:00.000Z"),
        supersedesId: "entry-1",
      }),
    ),
    closeTwice: await failure(() =>
      commands.closePrice("entry-1", instant("2026-05-01T00:00:00.000Z")),
    ),
    closeMissing: await failure(() =>
      commands.closePrice("missing", instant("2026-05-01T00:00:00.000Z")),
    ),
    closeOfferTwice: await failure(() =>
      commands.closeOffer("offer-2", instant("2026-05-01T00:00:00.000Z")),
    ),
    closeOfferMissing: await failure(() =>
      commands.closeOffer("missing", instant("2026-05-01T00:00:00.000Z")),
    ),
    changeInactive: await failure(() =>
      commands.changePrice({
        supersedesId: "entry-list-2",
        listId: "list-2",
        sellableId: "variant-1",
        amount: amount("60.00"),
        validFrom: instant("2026-02-01T00:00:00.000Z"),
      }),
    ),
    changeMismatch: await failure(() =>
      commands.changePrice({
        supersedesId: "entry-1",
        listId: "list-1",
        sellableId: "variant-2",
        amount: amount("11.00"),
        validFrom: instant("2026-05-01T00:00:00.000Z"),
      }),
    ),
    changeClosed: await failure(() =>
      commands.changePrice({
        id: "entry-4",
        supersedesId: "entry-2",
        listId: "list-1",
        sellableId: "variant-1",
        amount: amount("14.00"),
        validFrom: instant("2026-04-01T00:00:00.000Z"),
      }),
    ),
    offerOverlap: await failure(() =>
      commands.addOffer({
        sellableId: "variant-1",
        amount: amount("7.00"),
        validFrom: atJan,
      }),
    ),
    offerNegative: await failure(() =>
      commands.addOffer({
        sellableId: "variant-1",
        amount: amount("-1.00"),
        validFrom: instant("2026-05-01T00:00:00.000Z"),
      }),
    ),
    offerInvalidSupersedes: await failure(() =>
      commands.addOffer({
        sellableId: "variant-1",
        amount: amount("7.00"),
        validFrom: instant("2026-05-01T00:00:00.000Z"),
        supersedesId: "missing",
      }),
    ),
  };

  return result;
}

test("repository: Postgres matches memory for commands, queries and histories", async () => {
  const memory = await parityScenario(new InMemoryPricingRepository({ companyId: "company-a" }));

  await withDatabase(async (_admin, app) => {
    const postgres = await parityScenario(
      new PostgresPricingRepository(app, { companyId: "company-a" }),
    );
    assert.deepEqual(postgres, memory);
  });
});

test("repository: batch resolution filters by list, instant, currency and sellable", async () => {
  await withDatabase(async (_admin, app) => {
    const repository = new PostgresPricingRepository(app, { companyId: "company-a" });
    const commands = new PricingCommands(repository, { generateId: sequence("id") });
    const queries = pricingQueriesFor(repository);
    await commands.createPriceList({ id: "list-1", name: "Uno" });
    await commands.createPriceList({ id: "list-2", name: "Dos" });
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
      sellableId: "variant-2",
      amount: amount("20.00"),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
    });
    await commands.addPrice({
      id: "entry-3",
      listId: "list-2",
      sellableId: "variant-1",
      amount: amount("30.00"),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
    });
    await commands.addPrice({
      id: "entry-usd",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("5.00", USD),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
    });

    const batch = await repository.priceEntries.findVigent(
      "list-1",
      [SellableId.from("variant-1"), SellableId.from("variant-2")],
      instant("2026-01-15T00:00:00.000Z"),
      UYU,
    );
    assert.deepEqual(
      batch.map((entry) => entry.id),
      ["entry-1", "entry-2"],
    );
    const resolved = await queries.resolveMany(
      "list-1",
      ["variant-2", "variant-1"],
      instant("2026-02-01T00:00:00.000Z"),
    );
    assert.deepEqual(
      resolved.map((entry) => entry?.id ?? null),
      ["entry-2", null],
    );
    const offersBatch = await repository.offers.findVigent(
      [SellableId.from("missing")],
      instant("2026-01-15T00:00:00.000Z"),
      UYU,
    );
    assert.deepEqual(offersBatch, []);
  });
});

test("repository: changePrice rolls back the close, insert and key when a step fails", async () => {
  await withDatabase(async (admin, app) => {
    const repository = new PostgresPricingRepository(app, { companyId: "company-a" });
    const commands = new PricingCommands(repository, { generateId: sequence("id") });
    const queries = pricingQueriesFor(repository);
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
      (error) => {
        assert.equal(error.name, "PriceEntryAlreadyExistsError");
        assert.equal(error.code, "PRICE_ENTRY_ALREADY_EXISTS");
        return true;
      },
    );

    const stillOpen = await repository.priceEntries.findById("entry-old");
    assert.equal(stillOpen.isOpen, true);
    assert.equal(stillOpen.validTo, undefined);
    assert.equal((await queries.priceHistory("list-1")).length, 1);
    const keys = await admin.query(
      "select count(*)::int as count from pricing.idempotency_keys where key = 'change-retry'",
    );
    assert.equal(keys.rows[0].count, 0);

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
    const old = await repository.priceEntries.findById("entry-old");
    assert.equal(old.isOpen, false);
    assert.equal(old.validTo.getTime(), instant("2026-03-01T00:00:00.000Z").getTime());
    assert.equal((await queries.priceHistory("list-1")).length, 2);
  });
});

test("repository: concurrent changePrice replacements let one win", async () => {
  await withDatabase(async (_admin, app) => {
    const repository = new PostgresPricingRepository(app, { companyId: "company-a" });
    const commands = new PricingCommands(repository, { generateId: sequence("id") });
    const queries = pricingQueriesFor(repository);
    await commands.createPriceList({ id: "list-1", name: "Mostrador" });
    await commands.addPrice({
      id: "entry-old",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("10.00"),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
    });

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
});

test("repository: conditional closeOpen lets one concurrent writer win", async () => {
  await withDatabase(async (_admin, app) => {
    const repository = new PostgresPricingRepository(app, { companyId: "company-a" });
    const commands = new PricingCommands(repository, { generateId: sequence("id") });
    await commands.createPriceList({ id: "list-1", name: "Mostrador" });
    await commands.addPrice({
      id: "entry-old",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("10.00"),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
    });

    const left = await app.connect();
    const right = await app.connect();
    try {
      await left.query("begin");
      await left.query("select set_config('app.company_id', $1, true)", ["company-a"]);
      await right.query("begin");
      await right.query("select set_config('app.company_id', $1, true)", ["company-a"]);
      const repoLeft = PostgresPricingRepository.onTransaction(left, { companyId: "company-a" });
      const repoRight = PostgresPricingRepository.onTransaction(right, { companyId: "company-a" });

      assert.equal(
        await repoLeft.priceEntries.closeOpen("entry-old", instant("2026-02-01T00:00:00.000Z")),
        true,
      );
      const second = repoRight.priceEntries.closeOpen(
        "entry-old",
        instant("2026-02-15T00:00:00.000Z"),
      );
      await left.query("commit");
      assert.equal(await second, false);
      await right.query("commit");
    } finally {
      left.release();
      right.release();
    }

    const closed = await repository.priceEntries.findById("entry-old");
    assert.equal(closed.isOpen, false);
    assert.equal(closed.validTo.getTime(), instant("2026-02-01T00:00:00.000Z").getTime());
  });
});

test("repository: addPrice idempotency replays, conflicts and stores fingerprint", async () => {
  await withDatabase(async (admin, app) => {
    const repository = new PostgresPricingRepository(app, { companyId: "company-a" });
    let generated = 0;
    const commands = new PricingCommands(repository, {
      generateId: () => {
        generated += 1;
        return `entry-${generated}`;
      },
    });
    const queries = pricingQueriesFor(repository);
    await commands.createPriceList({ id: "list-1", name: "Mostrador" });

    const input = {
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("10.00"),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
      idempotencyKey: "add-key-1",
    };
    const first = await commands.addPrice(input);
    const replay = await commands.addPrice({ ...input, amount: amount("10.00") });

    assert.equal(first.id, "entry-1");
    assert.equal(replay.id, "entry-1");
    assert.equal(replay.amount.toDecimal(), "10.00");
    assert.equal(generated, 1);
    assert.equal((await queries.priceHistory("list-1")).length, 1);

    await assert.rejects(commands.addPrice({ ...input, amount: amount("11.00") }), (error) => {
      assert.equal(error.name, "IdempotencyKeyConflictError");
      assert.equal(error.code, "IDEMPOTENCY_KEY_CONFLICT");
      return true;
    });
    assert.equal((await queries.priceHistory("list-1")).length, 1);
    assert.equal((await commands.addPrice(input)).id, "entry-1");

    const expectedFingerprint = pricingFingerprint({
      listId: "list-1",
      sellableId: "variant-1",
      amount: {
        currency: { code: "UYU", scale: 2 },
        minorUnits: "1000",
      },
      validFrom: "2026-01-01T00:00:00.000Z",
      origin: "list",
    });
    const rows = await admin.query(
      `select status, request_fingerprint, result, operation_id::text as operation_id,
              expires_at > created_at as unexpired, completed_at is not null as completed
         from pricing.idempotency_keys where key = 'add-key-1'`,
    );
    assert.equal(rows.rows.length, 1);
    assert.equal(rows.rows[0].status, "completed");
    assert.equal(rows.rows[0].request_fingerprint, expectedFingerprint);
    assert.match(rows.rows[0].operation_id, /^[0-9a-f-]{36}$/);
    assert.equal(rows.rows[0].completed, true);
    assert.equal(rows.rows[0].unexpired, true);
    assert.equal(rows.rows[0].result.id, "entry-1");

    await assert.rejects(
      commands.addPrice({
        id: "entry-bad",
        listId: "list-1",
        sellableId: "variant-2",
        amount: amount("-1.00"),
        validFrom: instant("2026-02-01T00:00:00.000Z"),
        idempotencyKey: "retry-key",
      }),
      (error) => {
        assert.equal(error.name, "NegativePriceError");
        return true;
      },
    );
    const retriedKeys = await admin.query(
      "select count(*)::int as count from pricing.idempotency_keys where key = 'retry-key'",
    );
    assert.equal(retriedKeys.rows[0].count, 0);
    assert.equal(
      (
        await commands.addPrice({
          id: "entry-good",
          listId: "list-1",
          sellableId: "variant-2",
          amount: amount("10.00"),
          validFrom: instant("2026-02-01T00:00:00.000Z"),
          idempotencyKey: "retry-key",
        })
      ).id,
      "entry-good",
    );

    const offerInput = {
      id: "offer-1",
      sellableId: "variant-1",
      amount: amount("8.00"),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
      idempotencyKey: "offer-key",
    };
    assert.equal((await commands.addOffer(offerInput)).id, "offer-1");
    assert.equal((await commands.addOffer(offerInput)).id, "offer-1");
    assert.equal((await queries.offerHistory("variant-1")).length, 1);
    await assert.rejects(commands.addOffer({ ...offerInput, amount: amount("9.00") }), (error) => {
      assert.equal(error.code, "IDEMPOTENCY_KEY_CONFLICT");
      return true;
    });
  });
});

test("repository: in-progress idempotency key rejects replay and conflict", async () => {
  await withDatabase(async (admin, app) => {
    const repository = new PostgresPricingRepository(app, { companyId: "company-a" });
    const commands = new PricingCommands(repository, { generateId: sequence("id") });
    const queries = pricingQueriesFor(repository);
    await commands.createPriceList({ id: "list-1", name: "Mostrador" });

    const storeWithoutComplete = {
      scope: repository.scope,
      priceLists: repository.priceLists,
      priceEntries: repository.priceEntries,
      offers: repository.offers,
      idempotency: repository.idempotency,
      run: (work) =>
        repository.run((repositories) =>
          work({
            ...repositories,
            idempotency: {
              claim: (request) => repositories.idempotency.claim(request),
              complete: async () => undefined,
            },
          }),
        ),
    };
    const pendingCommands = new PricingCommands(storeWithoutComplete);
    const input = {
      id: "entry-pending",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("10.00"),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
      idempotencyKey: "pending-key",
    };
    await pendingCommands.addPrice(input);

    await assert.rejects(commands.addPrice(input), (error) => {
      assert.equal(error.name, "IdempotencyInProgressError");
      assert.equal(error.code, "IDEMPOTENCY_IN_PROGRESS");
      return true;
    });
    await assert.rejects(commands.addPrice({ ...input, amount: amount("11.00") }), (error) => {
      assert.equal(error.code, "IDEMPOTENCY_KEY_CONFLICT");
      return true;
    });
    assert.equal((await queries.priceHistory("list-1")).length, 1);
    const rows = await admin.query(
      `select status, result from pricing.idempotency_keys where key = 'pending-key'`,
    );
    assert.equal(rows.rows[0].status, "in_progress");
    assert.equal(rows.rows[0].result, null);
  });
});

test("repository: concurrent commands with the same idempotency key execute once", async () => {
  await withDatabase(async (admin, app) => {
    const repository = new PostgresPricingRepository(app, { companyId: "company-a" });
    const commands = new PricingCommands(repository, { generateId: sequence("id") });
    const queries = pricingQueriesFor(repository);
    await commands.createPriceList({ id: "list-1", name: "Mostrador" });

    const sameKeyInput = {
      id: "entry-concurrent",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("10.00"),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
      idempotencyKey: "concurrent-key",
    };
    const results = await Promise.allSettled([
      commands.addPrice(sameKeyInput),
      commands.addPrice(sameKeyInput),
    ]);
    assert.equal(
      results.every((result) => result.status === "fulfilled"),
      true,
    );
    assert.equal(results[0].value.id, "entry-concurrent");
    assert.equal(results[1].value.id, "entry-concurrent");
    assert.equal(results[1].value.amount.toDecimal(), "10.00");
    assert.equal((await queries.priceHistory("list-1")).length, 1);
    const sameKeyRows = await admin.query(
      `select count(*)::int as count, min(status) as status
         from pricing.idempotency_keys where key = 'concurrent-key'`,
    );
    assert.deepEqual(sameKeyRows.rows[0], { count: 1, status: "completed" });

    await commands.createPriceList({ id: "list-2", name: "Mayorista" });
    const conflictInput = {
      id: "entry-conflict",
      listId: "list-2",
      sellableId: "variant-1",
      amount: amount("20.00"),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
      idempotencyKey: "conflict-key",
    };
    const conflicting = await Promise.allSettled([
      commands.addPrice(conflictInput),
      commands.addPrice({ ...conflictInput, amount: amount("21.00") }),
    ]);
    const fulfilled = conflicting.filter((result) => result.status === "fulfilled");
    const rejected = conflicting.filter((result) => result.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.name, "IdempotencyKeyConflictError");
    assert.equal((await queries.priceHistory("list-2")).length, 1);
  });
});

test("repository: shared transaction joins the host unit of work", async () => {
  await withDatabase(async (_admin, app) => {
    const outside = new PostgresPricingRepository(app, { companyId: "company-a" });
    const outsideCommands = new PricingCommands(outside, { generateId: sequence("out") });
    const outsideQueries = pricingQueriesFor(outside);
    await outsideCommands.createPriceList({ id: "list-1", name: "Host" });
    await outsideCommands.addPrice({
      id: "entry-old",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("10.00"),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
    });
    await outsideCommands.createPriceList({ id: "list-2", name: "Other" });
    await outsideCommands.addPrice({
      id: "duplicate-id",
      listId: "list-2",
      sellableId: "variant-2",
      amount: amount("20.00"),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
    });

    const client = await app.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('app.company_id', $1, true)", ["company-a"]);
      const shared = PostgresPricingRepository.onTransaction(client, { companyId: "company-a" });
      const sharedCommands = new PricingCommands(shared, { generateId: sequence("shared") });
      const sharedQueries = pricingQueriesFor(shared);

      await sharedCommands.createPriceList({ id: "tx-list", name: "Transaction" });
      assert.equal((await sharedQueries.getPriceList("tx-list")).name, "Transaction");
      await client.query("rollback");

      assert.equal(await outsideQueries.getPriceList("tx-list"), null);

      await client.query("begin");
      await client.query("select set_config('app.company_id', $1, true)", ["company-a"]);
      await sharedCommands.createPriceList({ id: "tx-list", name: "Committed" });
      await sharedCommands.addPrice({
        id: "tx-entry",
        listId: "tx-list",
        sellableId: "variant-1",
        amount: amount("15.00"),
        validFrom: instant("2026-01-01T00:00:00.000Z"),
      });
      await client.query("commit");
      assert.equal((await outsideQueries.priceHistory("tx-list"))[0].id, "tx-entry");

      // Un comando fallido dentro de la transaccion compartida revierte solo su unidad de trabajo.
      await client.query("begin");
      await client.query("select set_config('app.company_id', $1, true)", ["company-a"]);
      await assert.rejects(
        sharedCommands.changePrice({
          id: "duplicate-id",
          supersedesId: "entry-old",
          listId: "list-1",
          sellableId: "variant-1",
          amount: amount("12.00"),
          validFrom: instant("2026-02-01T00:00:00.000Z"),
        }),
        (error) => {
          assert.equal(error.name, "PriceEntryAlreadyExistsError");
          return true;
        },
      );
      const stillOpen = await shared.priceEntries.findById("entry-old");
      assert.equal(stillOpen.isOpen, true);
      await client.query("rollback");
    } finally {
      client.release();
    }

    const mismatched = await app.connect();
    try {
      await mismatched.query("begin");
      await mismatched.query("select set_config('app.company_id', $1, true)", ["company-b"]);
      const shared = PostgresPricingRepository.onTransaction(mismatched, {
        companyId: "company-a",
      });
      await assert.rejects(pricingQueriesFor(shared).listPriceLists(), (error) => {
        assert.ok(error instanceof PricingPostgresError);
        assert.equal(error.name, "InvalidCompanyScopeError");
        return true;
      });
      await mismatched.query("rollback");
    } finally {
      mismatched.release();
    }
  });
});

test("repository: rejects invalid scopes and mismatched idempotency requests", async () => {
  await withDatabase(async (_admin, app) => {
    for (const scope of [
      undefined,
      null,
      {},
      { companyId: "" },
      { companyId: "   " },
      { companyId: 7 },
      { companyId: "company-a", actorId: "" },
    ]) {
      assert.throws(
        () => new PostgresPricingRepository(app, scope),
        (error) => {
          assert.ok(error instanceof PricingPostgresError);
          assert.equal(error.name, "InvalidCompanyScopeError");
          return true;
        },
        JSON.stringify(scope),
      );
    }

    const repository = new PostgresPricingRepository(app, { companyId: "company-a" });
    await assert.rejects(
      repository.idempotency.claim({
        companyId: "company-b",
        scope: "company-b",
        operation: "add-price",
        key: "k",
        fingerprint: "f",
      }),
      (error) => {
        assert.equal(error.name, "InvalidCompanyScopeError");
        assert.equal(error.code, "INVALID_COMPANY_SCOPE");
        return true;
      },
    );
  });
});

test("repository: concurrent rename and deactivate preserve both changes", async () => {
  await withDatabase(async (_admin, app) => {
    const repository = new PostgresPricingRepository(app, { companyId: "company-a" });
    const commands = new PricingCommands(repository, { generateId: sequence("id") });
    await commands.createPriceList({ id: "list-1", name: "Mostrador" });

    const delayedStore = {
      scope: repository.scope,
      priceLists: repository.priceLists,
      priceEntries: repository.priceEntries,
      offers: repository.offers,
      idempotency: repository.idempotency,
      run: (work) =>
        repository.run(async (repositories) =>
          work({
            ...repositories,
            priceLists: {
              ...repositories.priceLists,
              findById: async (id, options) => {
                const found = await repositories.priceLists.findById(id, options);
                await new Promise((resolve) => setTimeout(resolve, 200));
                return found;
              },
            },
          }),
        ),
    };
    const delayedCommands = new PricingCommands(delayedStore, { generateId: sequence("race") });
    await Promise.all([
      delayedCommands.renamePriceList("list-1", "Salon"),
      delayedCommands.deactivatePriceList("list-1"),
    ]);

    const list = await repository.priceLists.findById("list-1");
    assert.equal(list.name, "Salon");
    assert.equal(list.active, false);
  });
});

async function overlapQueryScenario(repository) {
  const commands = new PricingCommands(repository, { generateId: sequence("overlap") });
  await commands.createPriceList({ id: "list-1", name: "Uno" });
  await commands.createPriceList({ id: "list-2", name: "Dos" });
  for (const entry of [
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
  ]) {
    await commands.addPrice(entry);
  }
  for (const offer of [
    {
      id: "offer-1",
      sellableId: "variant-1",
      amount: amount("8.00"),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
      validTo: instant("2026-02-01T00:00:00.000Z"),
    },
    {
      id: "offer-2",
      sellableId: "variant-1",
      amount: amount("9.00"),
      validFrom: instant("2026-02-01T00:00:00.000Z"),
    },
    {
      id: "offer-usd",
      sellableId: "variant-1",
      amount: amount("3.00", USD),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
    },
  ]) {
    await commands.addOffer(offer);
  }

  const variant = SellableId.from("variant-1");
  return {
    entriesAll: (
      await repository.priceEntries.findOverlapping(
        "list-1",
        variant,
        UYU,
        instant("2026-01-15T00:00:00.000Z"),
        instant("2026-02-15T00:00:00.000Z"),
      )
    ).map((entry) => entry.id),
    entriesTouchingStart: (
      await repository.priceEntries.findOverlapping(
        "list-1",
        variant,
        UYU,
        instant("2026-02-01T00:00:00.000Z"),
        instant("2026-03-01T00:00:00.000Z"),
      )
    ).map((entry) => entry.id),
    entriesOpenEnded: (
      await repository.priceEntries.findOverlapping(
        "list-1",
        variant,
        UYU,
        instant("2026-03-15T00:00:00.000Z"),
        undefined,
      )
    ).map((entry) => entry.id),
    offersAll: (
      await repository.offers.findOverlapping(
        variant,
        UYU,
        instant("2026-01-15T00:00:00.000Z"),
        instant("2026-02-15T00:00:00.000Z"),
      )
    ).map((offer) => offer.id),
    offersTouchingStart: (
      await repository.offers.findOverlapping(
        variant,
        UYU,
        instant("2026-02-01T00:00:00.000Z"),
        instant("2026-02-15T00:00:00.000Z"),
      )
    ).map((offer) => offer.id),
  };
}

test("repository: findOverlapping filters scope and half-open validity and matches memory", async () => {
  const expected = {
    entriesAll: ["entry-1", "entry-2"],
    entriesTouchingStart: ["entry-2"],
    entriesOpenEnded: [],
    offersAll: ["offer-1", "offer-2"],
    offersTouchingStart: ["offer-2"],
  };
  const memory = await overlapQueryScenario(
    new InMemoryPricingRepository({ companyId: "company-a" }),
  );
  assert.deepEqual(memory, expected);

  await withDatabase(async (_admin, app) => {
    const postgres = await overlapQueryScenario(
      new PostgresPricingRepository(app, { companyId: "company-a" }),
    );
    assert.deepEqual(postgres, expected);
  });
});

test("repository: SQL exclusion violations map to OverlappingValidityError", async () => {
  await withDatabase(async (_admin, app) => {
    const repository = new PostgresPricingRepository(app, { companyId: "company-a" });
    const commands = new PricingCommands(repository, { generateId: sequence("id") });
    await commands.createPriceList({ id: "list-1", name: "Mostrador" });
    await commands.addPrice({
      id: "entry-1",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("10.00"),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
      validTo: instant("2026-02-01T00:00:00.000Z"),
    });

    const overlappingEntry = PriceEntry.create({
      id: "entry-2",
      listId: "list-1",
      sellableId: SellableId.from("variant-1"),
      amount: amount("11.00"),
      validFrom: instant("2026-01-15T00:00:00.000Z"),
      validTo: instant("2026-02-15T00:00:00.000Z"),
      origin: "list",
    });
    await assert.rejects(repository.priceEntries.insert(overlappingEntry), (error) => {
      assert.equal(error.name, "OverlappingValidityError");
      assert.equal(error.code, "OVERLAPPING_VALIDITY");
      return true;
    });

    await commands.addOffer({
      id: "offer-1",
      sellableId: "variant-1",
      amount: amount("8.00"),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
      validTo: instant("2026-02-01T00:00:00.000Z"),
    });
    const overlappingOffer = Offer.create({
      id: "offer-2",
      sellableId: SellableId.from("variant-1"),
      amount: amount("9.00"),
      validFrom: instant("2026-01-15T00:00:00.000Z"),
      validTo: instant("2026-02-15T00:00:00.000Z"),
    });
    await assert.rejects(repository.offers.insert(overlappingOffer), (error) => {
      assert.equal(error.name, "OverlappingValidityError");
      assert.equal(error.code, "OVERLAPPING_VALIDITY");
      return true;
    });
  });
});

test("repository: concurrent overlapping commands let one win with OVERLAPPING_VALIDITY", async () => {
  await withDatabase(async (_admin, app) => {
    const repository = new PostgresPricingRepository(app, { companyId: "company-a" });
    const commands = new PricingCommands(repository);
    const queries = pricingQueriesFor(repository);
    await commands.createPriceList({ id: "list-1", name: "Mostrador" });

    const entryResults = await Promise.allSettled([
      commands.addPrice({
        id: "entry-a",
        listId: "list-1",
        sellableId: "variant-1",
        amount: amount("10.00"),
        validFrom: instant("2026-01-01T00:00:00.000Z"),
      }),
      commands.addPrice({
        id: "entry-b",
        listId: "list-1",
        sellableId: "variant-1",
        amount: amount("11.00"),
        validFrom: instant("2026-01-15T00:00:00.000Z"),
      }),
    ]);
    assert.equal(entryResults.filter((result) => result.status === "fulfilled").length, 1);
    const entryLoser = entryResults.find((result) => result.status === "rejected");
    assert.equal(entryLoser.reason.name, "OverlappingValidityError");
    assert.equal(entryLoser.reason.code, "OVERLAPPING_VALIDITY");
    assert.equal((await queries.priceHistory("list-1")).length, 1);

    const offerResults = await Promise.allSettled([
      commands.addOffer({
        id: "offer-a",
        sellableId: "variant-1",
        amount: amount("8.00"),
        validFrom: instant("2026-01-01T00:00:00.000Z"),
      }),
      commands.addOffer({
        id: "offer-b",
        sellableId: "variant-1",
        amount: amount("9.00"),
        validFrom: instant("2026-01-15T00:00:00.000Z"),
      }),
    ]);
    assert.equal(offerResults.filter((result) => result.status === "fulfilled").length, 1);
    const offerLoser = offerResults.find((result) => result.status === "rejected");
    assert.equal(offerLoser.reason.name, "OverlappingValidityError");
    assert.equal(offerLoser.reason.code, "OVERLAPPING_VALIDITY");
    assert.equal((await queries.offerHistory("variant-1")).length, 1);
  });
});

test("repository: closeOpen only closes validity and matches memory", async () => {
  async function closeScenario(repository) {
    const commands = new PricingCommands(repository, { generateId: sequence("close") });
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
    return {
      entryClosed: await repository.priceEntries.closeOpen("entry-1", closedAt),
      offerClosed: await repository.offers.closeOpen("offer-1", closedAt),
      entry: entryView(await repository.priceEntries.findById("entry-1")),
      offer: offerView(await repository.offers.findById("offer-1")),
      entryClosedAgain: await repository.priceEntries.closeOpen(
        "entry-1",
        instant("2026-03-01T00:00:00.000Z"),
      ),
      offerClosedAgain: await repository.offers.closeOpen(
        "offer-1",
        instant("2026-03-01T00:00:00.000Z"),
      ),
      entryMissing: await repository.priceEntries.closeOpen("missing", closedAt),
      offerMissing: await repository.offers.closeOpen("missing", closedAt),
    };
  }

  const memory = await closeScenario(new InMemoryPricingRepository({ companyId: "company-a" }));
  assert.equal(memory.entryClosed, true);
  assert.equal(memory.offerClosed, true);
  assert.equal(memory.entry.listId, "list-1");
  assert.equal(memory.entry.sellableId, "variant-1");
  assert.equal(memory.entry.amount.minorUnits, "1000");
  assert.equal(memory.entry.validFrom, "2026-01-01T00:00:00.000Z");
  assert.equal(memory.entry.validTo, "2026-02-01T00:00:00.000Z");
  assert.equal(memory.entry.origin, "manual");
  assert.equal(memory.entry.supersedesId, null);
  assert.equal(memory.offer.sellableId, "variant-1");
  assert.equal(memory.offer.amount.minorUnits, "800");
  assert.equal(memory.offer.validFrom, "2026-01-01T00:00:00.000Z");
  assert.equal(memory.offer.validTo, "2026-02-01T00:00:00.000Z");
  assert.equal(memory.entryClosedAgain, false);
  assert.equal(memory.offerClosedAgain, false);
  assert.equal(memory.entryMissing, false);
  assert.equal(memory.offerMissing, false);

  await withDatabase(async (_admin, app) => {
    const postgres = await closeScenario(
      new PostgresPricingRepository(app, { companyId: "company-a" }),
    );
    assert.deepEqual(postgres, memory);
  });
});

test("repository: amounts beyond bigint round-trip exactly through numeric columns", async () => {
  const huge = Money.fromMinorUnits(9223372036854775808n, UYU);
  const astronomical = Money.fromMinorUnits(1000000000000000000000000000001n, UYU);

  async function amountScenario(repository) {
    const commands = new PricingCommands(repository, { generateId: sequence("big") });
    const queries = pricingQueriesFor(repository);
    await commands.createPriceList({ id: "list-1", name: "Mostrador" });
    const entry = await commands.addPrice({
      id: "entry-huge",
      listId: "list-1",
      sellableId: "variant-1",
      amount: huge,
      validFrom: instant("2026-01-01T00:00:00.000Z"),
    });
    const offer = await commands.addOffer({
      id: "offer-astronomical",
      sellableId: "variant-1",
      amount: astronomical,
      validFrom: instant("2026-01-01T00:00:00.000Z"),
    });
    return {
      entry: entryView(entry),
      offer: offerView(offer),
      storedEntry: entryView(await repository.priceEntries.findById("entry-huge")),
      storedOffer: offerView(await repository.offers.findById("offer-astronomical")),
      resolvedEntry: entryView(
        await queries.resolve("list-1", "variant-1", instant("2026-01-15T00:00:00.000Z")),
      ),
      resolvedOffer: offerView(
        await queries.resolveOffer("variant-1", instant("2026-01-15T00:00:00.000Z")),
      ),
      history: (await queries.priceHistory("list-1")).map(entryView),
    };
  }

  const memory = await amountScenario(new InMemoryPricingRepository({ companyId: "company-a" }));
  assert.equal(memory.storedEntry.amount.minorUnits, "9223372036854775808");
  assert.equal(memory.storedOffer.amount.minorUnits, "1000000000000000000000000000001");

  await withDatabase(async (_admin, app) => {
    const postgres = await amountScenario(
      new PostgresPricingRepository(app, { companyId: "company-a" }),
    );
    assert.deepEqual(postgres, memory);
    assert.equal(postgres.storedEntry.amount.minorUnits, "9223372036854775808");
    assert.equal(postgres.storedOffer.amount.minorUnits, "1000000000000000000000000000001");
  });
});
