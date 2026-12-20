import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  InMemoryPricingRepository,
  PricingCommands,
  PricingQueries,
  pricingFingerprint,
} from "../../dist/index.js";
import {
  UYU,
  USD,
  amount,
  instant,
  setupPricing,
  assertApplicationError,
  assertDomainError,
} from "./support.mjs";

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function storeWithUncompletedIdempotency(store) {
  return {
    scope: store.scope,
    priceLists: store.priceLists,
    priceEntries: store.priceEntries,
    offers: store.offers,
    idempotency: store.idempotency,
    run: (work) =>
      store.run((repositories) =>
        work({
          ...repositories,
          idempotency: {
            claim: (request) => repositories.idempotency.claim(request),
            complete: async () => undefined,
          },
        }),
      ),
  };
}

test("fingerprint: canonical JSON sorted by code point hashed with SHA-256", () => {
  assert.equal(pricingFingerprint({ b: 2, a: 1 }), sha256('{"a":1,"b":2}'));
  assert.equal(pricingFingerprint({ a: 1, b: 2 }), pricingFingerprint({ b: 2, a: 1 }));
  assert.equal(
    pricingFingerprint({ outer: { z: [2, 1], a: "x" }, flag: true }),
    sha256('{"flag":true,"outer":{"a":"x","z":[2,1]}}'),
  );
  assert.equal(pricingFingerprint({ a: 1, missing: undefined }), pricingFingerprint({ a: 1 }));
  assert.equal(pricingFingerprint({ a: -0 }), sha256('{"a":0}'));
  assert.equal(pricingFingerprint({ name: "ñandú" }), sha256('{"name":"ñandú"}'));
  assert.notEqual(pricingFingerprint({ a: 1 }), pricingFingerprint({ a: 2 }));
  assert.notEqual(pricingFingerprint({ a: [1, 2] }), pricingFingerprint({ a: [2, 1] }));
});

test("idempotency: addPrice replays the stored result without re-executing or consuming ids", async () => {
  const store = new InMemoryPricingRepository({ companyId: "company-a" });
  let generated = 0;
  const commands = new PricingCommands(store, {
    generateId: () => {
      generated += 1;
      return `entry-${generated}`;
    },
  });
  const queries = new PricingQueries(store, {
    defaultCurrency: new Map([["company-a", UYU]]),
  });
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

  await assert.rejects(commands.addPrice({ ...input, amount: amount("11.00") }), (error) =>
    assertApplicationError(error, "IdempotencyKeyConflictError", "IDEMPOTENCY_KEY_CONFLICT"),
  );
  assert.equal((await queries.priceHistory("list-1")).length, 1);

  const stillReplays = await commands.addPrice(input);
  assert.equal(stillReplays.id, "entry-1");
});

test("idempotency: same key with a different payload conflicts and leaves state untouched", async () => {
  const { commands, queries } = setupPricing();
  await commands.createPriceList({ id: "list-1", name: "Mostrador" });
  await commands.createPriceList({ id: "list-2", name: "Mayorista" });

  const original = {
    id: "entry-1",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("10.00", UYU),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
    idempotencyKey: "conflict-key",
  };
  await commands.addPrice(original);

  const variants = [
    { ...original, amount: amount("11.00", UYU) },
    { ...original, amount: amount("10.00", USD) },
    { ...original, listId: "list-2" },
    { ...original, sellableId: "variant-2" },
    { ...original, validFrom: instant("2026-01-02T00:00:00.000Z") },
    { ...original, validTo: instant("2026-02-01T00:00:00.000Z") },
    { ...original, origin: "manual" },
    { ...original, id: "entry-other" },
  ];
  for (const variant of variants) {
    await assert.rejects(
      commands.addPrice(variant),
      (error) =>
        assertApplicationError(error, "IdempotencyKeyConflictError", "IDEMPOTENCY_KEY_CONFLICT"),
      JSON.stringify(variant),
    );
  }

  assert.equal((await queries.priceHistory("list-1")).length, 1);
  assert.equal((await queries.priceHistory("list-2")).length, 0);
});

test("idempotency: changePrice and addOffer replay, conflict and stay scoped by operation and company", async () => {
  const companyA = setupPricing({ companyId: "company-a" });
  const companyB = setupPricing({ companyId: "company-b" });
  await companyA.commands.createPriceList({ id: "list-1", name: "A" });
  await companyA.commands.addPrice({
    id: "entry-old",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("10.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
    idempotencyKey: "shared-key",
  });

  const changeInput = {
    id: "entry-new",
    supersedesId: "entry-old",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("12.00"),
    validFrom: instant("2026-02-01T00:00:00.000Z"),
    idempotencyKey: "shared-key",
  };
  const changed = await companyA.commands.changePrice(changeInput);
  const changedReplay = await companyA.commands.changePrice(changeInput);
  assert.equal(changed.id, "entry-new");
  assert.equal(changedReplay.id, "entry-new");
  assert.equal((await companyA.queries.priceHistory("list-1")).length, 2);

  await assert.rejects(
    companyA.commands.changePrice({ ...changeInput, amount: amount("13.00") }),
    (error) =>
      assertApplicationError(error, "IdempotencyKeyConflictError", "IDEMPOTENCY_KEY_CONFLICT"),
  );
  assert.equal((await companyA.queries.priceHistory("list-1")).length, 2);

  const offerInput = {
    id: "offer-1",
    sellableId: "variant-1",
    amount: amount("8.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
    idempotencyKey: "shared-key",
  };
  const offer = await companyA.commands.addOffer(offerInput);
  const offerReplay = await companyA.commands.addOffer(offerInput);
  assert.equal(offer.id, "offer-1");
  assert.equal(offerReplay.id, "offer-1");
  assert.equal((await companyA.queries.offerHistory("variant-1")).length, 1);
  await assert.rejects(
    companyA.commands.addOffer({ ...offerInput, amount: amount("9.00") }),
    (error) =>
      assertApplicationError(error, "IdempotencyKeyConflictError", "IDEMPOTENCY_KEY_CONFLICT"),
  );

  await companyB.commands.createPriceList({ id: "list-1", name: "B" });
  const companyBEntry = await companyB.commands.addPrice({
    id: "entry-old",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("99.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
    idempotencyKey: "shared-key",
  });
  assert.equal(companyBEntry.amount.toDecimal(), "99.00");
});

test("idempotency: a pending key returns IDEMPOTENCY_IN_PROGRESS and a different payload conflicts", async () => {
  const setup = setupPricing();
  await setup.commands.createPriceList({ id: "list-1", name: "Mostrador" });
  const pendingCommands = new PricingCommands(storeWithUncompletedIdempotency(setup.store));

  const input = {
    id: "entry-pending",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("10.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
    idempotencyKey: "pending-key",
  };
  await pendingCommands.addPrice(input);

  await assert.rejects(setup.commands.addPrice(input), (error) =>
    assertApplicationError(error, "IdempotencyInProgressError", "IDEMPOTENCY_IN_PROGRESS"),
  );
  await assert.rejects(setup.commands.addPrice({ ...input, amount: amount("11.00") }), (error) =>
    assertApplicationError(error, "IdempotencyKeyConflictError", "IDEMPOTENCY_KEY_CONFLICT"),
  );
  assert.equal((await setup.queries.priceHistory("list-1")).length, 1);
});

test("idempotency: a failed operation rolls back its key so the same key can be retried", async () => {
  const { commands, queries } = setupPricing();
  await commands.createPriceList({ id: "list-1", name: "Mostrador" });

  await assert.rejects(
    commands.addPrice({
      id: "entry-bad",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("-1.00"),
      validFrom: instant("2026-01-01T00:00:00.000Z"),
      idempotencyKey: "retry-key",
    }),
    (error) => assertDomainError(error, "NegativePriceError", "NEGATIVE_PRICE"),
  );
  assert.equal((await queries.priceHistory("list-1")).length, 0);

  const created = await commands.addPrice({
    id: "entry-good",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("10.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
    idempotencyKey: "retry-key",
  });
  assert.equal(created.id, "entry-good");
  assert.equal((await queries.priceHistory("list-1")).length, 1);

  await assert.rejects(
    commands.addPrice({
      id: "entry-empty-key",
      listId: "list-1",
      sellableId: "variant-1",
      amount: amount("10.00"),
      validFrom: instant("2026-02-01T00:00:00.000Z"),
      idempotencyKey: "",
    }),
    (error) =>
      assertApplicationError(error, "InvalidIdempotencyKeyError", "INVALID_IDEMPOTENCY_KEY"),
  );
  assert.equal((await queries.priceHistory("list-1")).length, 1);
});

test("idempotency: replay rebuilds an equivalent immutable entry", async () => {
  const { commands } = setupPricing();
  await commands.createPriceList({ id: "list-1", name: "Mostrador" });
  const input = {
    id: "entry-1",
    listId: "list-1",
    sellableId: "variant-1",
    amount: amount("10.00"),
    validFrom: instant("2026-01-01T00:00:00.000Z"),
    idempotencyKey: "copy-key",
  };
  const first = await commands.addPrice(input);
  const replay = await commands.addPrice(input);

  assert.notEqual(first, replay);
  assert.equal(first.id, replay.id);
  assert.equal(replay.listId, "list-1");
  assert.equal(replay.amount.toDecimal(), "10.00");
  assert.equal(replay.validFrom.getTime(), instant("2026-01-01T00:00:00.000Z").getTime());
  assert.equal(replay.isOpen, true);
  assert.equal(Object.isFrozen(replay), true);
});
