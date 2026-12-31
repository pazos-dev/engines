import test from "node:test";
import assert from "node:assert/strict";
import {
  configure,
  createEnvironment,
  entryDto,
  assertApplicationError,
  assertDomainError,
  assertMoney,
  moneyDto,
  USD,
  ARS,
} from "./support.mjs";

test("setMethodConfig saves company default and warehouse override and resolves both", async () => {
  const environment = createEnvironment();
  await environment.commands.setCurrency(USD);
  const defaultConfig = await environment.commands.setConfig({ method: "weighted-average" });
  const overrideConfig = await environment.commands.setConfig({
    method: "fifo",
    warehouseId: "warehouse-1",
  });

  assert.equal(defaultConfig.method, "weighted-average");
  assert.equal(defaultConfig.warehouseId, null);
  assert.equal(typeof defaultConfig.recordedAt, "string");
  assert.equal(overrideConfig.method, "fifo");
  assert.equal(overrideConfig.warehouseId, "warehouse-1");

  await environment.commands.recordEntry(
    entryDto({
      articleId: "article-a",
      warehouseId: "warehouse-1",
      source: { kind: "purchase", referenceId: "doc-a" },
    }),
  );
  await environment.commands.recordEntry(
    entryDto({
      articleId: "article-b",
      warehouseId: "warehouse-2",
      source: { kind: "purchase", referenceId: "doc-b" },
    }),
  );

  const overrideCost = await environment.queries.unitCost({
    articleId: "article-a",
    warehouseId: "warehouse-1",
  });
  const defaultCost = await environment.queries.unitCost({
    articleId: "article-b",
    warehouseId: "warehouse-2",
  });
  assert.equal(overrideCost.method, "fifo");
  assert.equal(defaultCost.method, "weighted-average");
  assert.equal(
    (
      await environment.queries.costLayers({
        articleId: "article-a",
        warehouseId: "warehouse-1",
      })
    ).length,
    1,
  );
  assert.equal(
    (
      await environment.queries.costLayers({
        articleId: "article-b",
        warehouseId: "warehouse-2",
      })
    ).length,
    0,
  );
});

test("setMethodConfig rejects changing a method when an existing state carries stock", async () => {
  const environment = createEnvironment();
  await configure(environment, { method: "weighted-average" });
  const recorded = await environment.commands.recordEntry(entryDto());
  assert.equal(recorded.status, "created");

  await assert.rejects(
    environment.commands.setConfig({ method: "fifo", warehouseId: "warehouse-1" }),
    (error) => assertApplicationError(error, "CostMethodConflictError"),
  );
  // La configuracion existente sigue resolviendo promedio ponderado.
  const stillWeighted = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(stillWeighted.method, "weighted-average");
  assert.equal(stillWeighted.quantity, "10");
});

test("recordEntry uses weighted average by default when no method is configured (DV1)", async () => {
  const environment = createEnvironment();
  await environment.commands.setCurrency(USD);

  const created = await environment.commands.recordEntry(entryDto());
  assert.equal(created.status, "created");
  const current = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(current.method, "weighted-average");
  assert.equal(current.unitCost, "100.000000000000");
});

test("recordEntry requires a functional currency configured for the company", async () => {
  const environment = createEnvironment();
  await configure(environment, { method: "weighted-average", currency: null });

  await assert.rejects(environment.commands.recordEntry(entryDto()), (error) =>
    assertApplicationError(error, "MissingFunctionalCurrencyError"),
  );
  assert.equal(
    await environment.queries.unitCost({ articleId: "article-1", warehouseId: "warehouse-1" }),
    null,
  );
});

test("setFunctionalCurrency rejects a currency change while cost states exist in another currency", async () => {
  const environment = createEnvironment();
  await configure(environment, { method: "weighted-average" });
  await environment.commands.recordEntry(
    entryDto({ source: { kind: "purchase", referenceId: "doc-usd" } }),
  );

  await assert.rejects(environment.commands.setCurrency(ARS), (error) =>
    assertApplicationError(error, "FunctionalCurrencyConflictError"),
  );
  assert.equal(
    (await environment.queries.unitCost({ articleId: "article-1", warehouseId: "warehouse-1" }))
      .value.currency.code,
    "USD",
  );

  const sameCurrency = await environment.commands.setCurrency(USD);
  assert.equal(sameCurrency.code, "USD");
});

test("weighted average acceptance vector through commands: 10x100 plus 10x150 is 20 at 125", async () => {
  const environment = createEnvironment();
  await configure(environment, { method: "weighted-average" });

  const first = await environment.commands.recordEntry(
    entryDto({
      source: { kind: "purchase", referenceId: "purchase-1" },
      quantity: "10",
      documentMoney: moneyDto("1000.00"),
      occurredAt: "2026-01-01T10:00:00.000Z",
    }),
  );
  const second = await environment.commands.recordEntry(
    entryDto({
      source: { kind: "purchase", referenceId: "purchase-2" },
      quantity: "10",
      documentMoney: moneyDto("1500.00"),
      occurredAt: "2026-01-02T10:00:00.000Z",
    }),
  );

  assert.equal(first.status, "created");
  assert.equal(first.entry.quantity, "10");
  assertMoney(first.entry.functionalMoney, "1000.00");
  assert.equal(first.entry.unitCost, "100.000000000000");
  assert.equal(second.status, "created");
  assert.equal(second.entry.unitCost, "150.000000000000");

  const current = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(current.method, "weighted-average");
  assert.equal(current.quantity, "20");
  assertMoney(current.value, "2500.00");
  assert.equal(current.unitCost, "125.000000000000");
});

test("recordEntry converts foreign currency with a frozen ExchangeRate (DV3)", async () => {
  const environment = createEnvironment();
  await configure(environment, { method: "weighted-average", currency: USD });
  const result = await environment.commands.recordEntry(
    entryDto({
      source: { kind: "purchase", referenceId: "purchase-ars" },
      quantity: "10",
      documentMoney: moneyDto("100000.00", ARS),
      exchangeRate: { from: ARS.toJSON(), to: USD.toJSON(), factor: "0.001" },
    }),
  );

  assert.equal(result.status, "created");
  assert.equal(result.entry.documentMoney.currency.code, "ARS");
  assertMoney(result.entry.functionalMoney, "100.00", USD);
  assert.equal(result.entry.exchangeRate.factor, "0.001");
  assert.equal(result.entry.unitCost, "10.000000000000");
  const current = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assertMoney(current.value, "100.00", USD);
});

test("recordEntry replay by source returns alreadyRecorded without duplicating stock or layer", async () => {
  const environment = createEnvironment();
  await configure(environment, { method: "fifo" });
  const dto = entryDto({
    source: { kind: "purchase", referenceId: "purchase-dup" },
    quantity: "10",
    documentMoney: moneyDto("1000.00"),
  });

  const first = await environment.commands.recordEntry(dto);
  const replay = await environment.commands.recordEntry(dto);
  assert.equal(first.status, "created");
  assert.equal(replay.status, "alreadyRecorded");
  assert.equal(replay.entry.id, first.entry.id);

  const current = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(current.quantity, "10");
  assertMoney(current.value, "1000.00");
  const layers = await environment.queries.costLayers({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(layers.length, 1);
});

test("recordEntry rejects the same source with a different payload and leaves state unchanged", async () => {
  const environment = createEnvironment();
  await configure(environment, { method: "weighted-average" });
  const dto = entryDto({
    source: { kind: "purchase", referenceId: "purchase-conflict" },
    quantity: "10",
    documentMoney: moneyDto("1000.00"),
  });
  await environment.commands.recordEntry(dto);

  await assert.rejects(environment.commands.recordEntry({ ...dto, quantity: "11" }), (error) =>
    assertApplicationError(error, "SourceReferenceConflictError"),
  );
  const current = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(current.quantity, "10");
  assertMoney(current.value, "1000.00");
});

test("recordEntry idempotency key replays the stored result and conflicts on different payload", async () => {
  const environment = createEnvironment();
  await configure(environment, { method: "weighted-average" });
  const dto = entryDto({
    source: { kind: "purchase", referenceId: "purchase-key" },
    idempotencyKey: "entry-key-1",
  });

  const first = await environment.commands.recordEntry(dto);
  const replay = await environment.commands.recordEntry(dto);
  assert.equal(first.status, "created");
  assert.equal(replay.status, "alreadyRecorded");
  assert.equal(replay.entry.id, first.entry.id);
  assert.equal(
    (await environment.queries.unitCost({ articleId: "article-1", warehouseId: "warehouse-1" }))
      .quantity,
    "10",
  );

  await assert.rejects(environment.commands.recordEntry({ ...dto, quantity: "12" }), (error) =>
    assertApplicationError(error, "IdempotencyKeyConflictError", "IDEMPOTENCY_KEY_CONFLICT"),
  );
  assert.equal(
    (await environment.queries.unitCost({ articleId: "article-1", warehouseId: "warehouse-1" }))
      .quantity,
    "10",
  );
});

test("recordEntry rejects retroactive dates against the last movement (DV2)", async () => {
  const environment = createEnvironment();
  await configure(environment, { method: "weighted-average" });
  await environment.commands.recordEntry(
    entryDto({
      source: { kind: "purchase", referenceId: "purchase-1" },
      occurredAt: "2026-01-10T10:00:00.000Z",
    }),
  );

  await assert.rejects(
    environment.commands.recordEntry(
      entryDto({
        source: { kind: "purchase", referenceId: "purchase-old" },
        occurredAt: "2026-01-10T09:59:59.999Z",
      }),
    ),
    (error) => assertDomainError(error, "RetroactiveMovementDateError"),
  );
  const current = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(current.quantity, "10");
});
