import test from "node:test";
import assert from "node:assert/strict";
import { CostingCommands } from "../../dist/index.js";
import {
  assertApplicationError,
  assertDomainError,
  assertMoney,
  configure,
  createEnvironment,
  entryDto,
  moneyDto,
  outflowDto,
  seedWeightedStock,
  transferDto,
} from "./support.mjs";

async function seedFifo(environment) {
  await configure(environment, { method: "fifo" });
  await environment.commands.recordEntry(
    entryDto({
      source: { kind: "purchase", referenceId: "layer-1" },
      quantity: "10",
      documentMoney: moneyDto("1000.00"),
      occurredAt: "2026-01-01T10:00:00.000Z",
    }),
  );
  await environment.commands.recordEntry(
    entryDto({
      source: { kind: "purchase", referenceId: "layer-2" },
      quantity: "10",
      documentMoney: moneyDto("1500.00"),
      occurredAt: "2026-01-02T10:00:00.000Z",
    }),
  );
}

function instrument(baseUnitOfWork) {
  const events = [];
  const unitOfWork = {
    run(scope, work) {
      return baseUnitOfWork.run(scope, (tx) => {
        const view = {
          ...tx,
          configurationLock: {
            async acquireShared() {
              events.push("lock:shared");
              await tx.configurationLock.acquireShared();
            },
            async acquireExclusive() {
              events.push("lock:exclusive");
              await tx.configurationLock.acquireExclusive();
            },
          },
        };
        return work(view);
      });
    },
  };
  return { unitOfWork, events };
}

test("recordLoss consumes weighted average stock, records outflow and emits versioned outbox", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);

  const created = await environment.commands.recordLoss(
    outflowDto({ referenceId: "loss-1", quantity: "4", occurredAt: "2026-01-10T10:00:00.000Z" }),
  );
  assert.equal(created.status, "created");
  assert.equal(created.record.purpose, "loss");
  assert.equal(created.record.method, "weighted-average");
  assert.equal(created.record.quantity, "4");
  assertMoney(created.record.cost, "500.00");
  assert.deepEqual(created.record.consumedLayers, []);
  assert.equal(created.record.targetEntryId, null);

  const current = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(current.quantity, "16");
  assertMoney(current.value, "2000.00");

  const outbox = environment.store.listOutboxMessages(environment.scope);
  assert.equal(outbox.length, 1);
  const [message] = outbox;
  assert.equal(message.topic, "valuation.cost-loss-recorded");
  assert.equal(message.payloadVersion, 1);
  assert.equal(message.aggregateId, created.record.id);
  assert.equal(message.payload.payloadVersion, 1);
  assert.equal(message.payload.recordId, created.record.id);
  assert.equal(message.payload.purpose, "loss");
  assert.equal(message.payload.articleId, "article-1");
  assert.equal(message.payload.warehouseId, "warehouse-1");
  assert.deepEqual(message.payload.source, { kind: "movement", referenceId: "loss-1" });
  assert.equal(message.payload.quantity, "4");
  assert.deepEqual(message.payload.cost, moneyDto("500.00"));
  assert.equal(message.payload.method, "weighted-average");
  assert.equal(message.payload.occurredAt, "2026-01-10T10:00:00.000Z");
});

test("recordServiceConsumption consumes FIFO layers and emits its own outbox topic", async () => {
  const environment = createEnvironment();
  await seedFifo(environment);

  const created = await environment.commands.recordServiceConsumption(
    outflowDto({
      referenceId: "service-1",
      quantity: "12",
      occurredAt: "2026-01-10T10:00:00.000Z",
    }),
  );
  assert.equal(created.status, "created");
  assert.equal(created.record.purpose, "service-consumption");
  assert.equal(created.record.method, "fifo");
  assertMoney(created.record.cost, "1300.00");
  assert.equal(created.record.consumedLayers.length, 2);
  assertMoney(created.record.consumedLayers[0].cost, "1000.00");
  assertMoney(created.record.consumedLayers[1].cost, "300.00");

  const current = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(current.quantity, "8");
  assertMoney(current.value, "1200.00");
  const outbox = environment.store.listOutboxMessages(environment.scope);
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].topic, "valuation.cost-service-consumption-recorded");
  assert.equal(outbox[0].payload.purpose, "service-consumption");
});

test("recordPurchaseReturn with FIFO target consumes only the target layer and replays idempotently", async () => {
  const environment = createEnvironment();
  await seedFifo(environment);
  const layers = await environment.queries.costLayers({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  const targetEntryId = layers[1].entryId;

  const dto = outflowDto({
    referenceId: "purchase-return-1",
    quantity: "4",
    targetEntryId,
    occurredAt: "2026-01-10T10:00:00.000Z",
    idempotencyKey: "purchase-return-key-1",
  });
  const created = await environment.commands.recordPurchaseReturn(dto);
  assert.equal(created.status, "created");
  assert.equal(created.record.purpose, "purchase-return");
  assert.equal(created.record.targetEntryId, targetEntryId);
  assertMoney(created.record.cost, "600.00");
  assert.equal(created.record.consumedLayers.length, 1);
  assert.equal(created.record.consumedLayers[0].layerId, targetEntryId);

  const after = await environment.queries.costLayers({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(after[0].remainingQuantity, "10");
  assertMoney(after[0].remainingCost, "1000.00");
  assert.equal(after[1].remainingQuantity, "6");
  assertMoney(after[1].remainingCost, "900.00");

  const outbox = environment.store.listOutboxMessages(environment.scope);
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].topic, "valuation.purchase-return-cost-recorded");
  assert.equal(outbox[0].payload.purpose, "purchase-return");
  assert.equal(outbox[0].payload.targetEntryId, targetEntryId);

  const replay = await environment.commands.recordPurchaseReturn(dto);
  assert.equal(replay.status, "alreadyRecorded");
  assert.equal(replay.record.id, created.record.id);
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 1);
  const afterReplay = await environment.queries.costLayers({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(afterReplay[1].remainingQuantity, "6");
});

test("recordPurchaseReturn rejects an insufficient target and leaves state and outbox unchanged", async () => {
  const environment = createEnvironment();
  await seedFifo(environment);
  const layers = await environment.queries.costLayers({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  const targetEntryId = layers[0].entryId;

  await assert.rejects(
    environment.commands.recordPurchaseReturn(
      outflowDto({
        referenceId: "purchase-return-too-much",
        quantity: "11",
        targetEntryId,
        occurredAt: "2026-01-10T10:00:00.000Z",
        idempotencyKey: "purchase-return-retry",
      }),
    ),
    (error) => assertDomainError(error, "InsufficientFifoEntryQuantityError"),
  );
  const unchanged = await environment.queries.costLayers({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(unchanged[0].remainingQuantity, "10");
  assert.equal(unchanged[1].remainingQuantity, "10");
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 0);
  assert.equal(
    (await environment.queries.costOutflows({ purpose: "purchase-return" })).records.length,
    0,
  );

  const retried = await environment.commands.recordPurchaseReturn(
    outflowDto({
      referenceId: "purchase-return-too-much",
      quantity: "4",
      targetEntryId,
      occurredAt: "2026-01-10T10:00:00.000Z",
      idempotencyKey: "purchase-return-retry",
    }),
  );
  assert.equal(retried.status, "created");
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 1);
});

test("recordPurchaseReturn on weighted average consumes current cost and records the target for traceability", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);
  const created = await environment.commands.recordPurchaseReturn(
    outflowDto({
      referenceId: "purchase-return-wa",
      quantity: "4",
      targetEntryId: "entry-1",
      occurredAt: "2026-01-10T10:00:00.000Z",
    }),
  );
  assert.equal(created.status, "created");
  assert.equal(created.record.method, "weighted-average");
  assert.equal(created.record.targetEntryId, "entry-1");
  assertMoney(created.record.cost, "500.00");
  assert.deepEqual(created.record.consumedLayers, []);

  const current = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(current.quantity, "16");
  assertMoney(current.value, "2000.00");
});

test("recordPurchaseReturn without target consumes by the current FIFO method", async () => {
  const environment = createEnvironment();
  await seedFifo(environment);
  const created = await environment.commands.recordPurchaseReturn(
    outflowDto({
      referenceId: "purchase-return-no-target",
      quantity: "12",
      occurredAt: "2026-01-10T10:00:00.000Z",
    }),
  );
  assert.equal(created.status, "created");
  assert.equal(created.record.targetEntryId, null);
  assert.equal(created.record.method, "fifo");
  assertMoney(created.record.cost, "1300.00");
  assert.equal(created.record.consumedLayers.length, 2);
  const outbox = environment.store.listOutboxMessages(environment.scope);
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].topic, "valuation.purchase-return-cost-recorded");
  assert.equal("targetEntryId" in outbox[0].payload, false);
  const current = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(current.quantity, "8");
  assertMoney(current.value, "1200.00");
});

test("outflow commands reject retroactive dates, missing state and update last movement (DV2)", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);
  for (const call of [
    (dto) => environment.commands.recordLoss(dto),
    (dto) => environment.commands.recordServiceConsumption(dto),
    (dto) => environment.commands.recordPurchaseReturn(dto),
  ]) {
    await assert.rejects(
      call(outflowDto({ referenceId: "too-old", occurredAt: "2026-01-01T09:00:00.000Z" })),
      (error) => assertDomainError(error, "RetroactiveMovementDateError"),
    );
  }
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 0);
  assert.equal(
    (await environment.queries.unitCost({ articleId: "article-1", warehouseId: "warehouse-1" }))
      .quantity,
    "20",
  );

  const empty = createEnvironment({ companyId: "company-empty" });
  await configure(empty, { method: "weighted-average" });
  for (const call of [
    (dto) => empty.commands.recordLoss(dto),
    (dto) => empty.commands.recordServiceConsumption(dto),
    (dto) => empty.commands.recordPurchaseReturn(dto),
  ]) {
    await assert.rejects(call(outflowDto()), (error) =>
      assertApplicationError(error, "CostStateNotFoundError"),
    );
  }

  await environment.commands.recordLoss(
    outflowDto({ referenceId: "loss-jan10", occurredAt: "2026-01-10T10:00:00.000Z" }),
  );
  await assert.rejects(
    environment.commands.recordIssue(
      outflowDto({ referenceId: "sale-older", occurredAt: "2026-01-05T10:00:00.000Z" }),
    ),
    (error) => assertDomainError(error, "RetroactiveMovementDateError"),
  );
});

test("outflows replay by source and idempotency key and reject payload conflicts", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);
  const dto = outflowDto({
    referenceId: "loss-replay",
    quantity: "4",
    occurredAt: "2026-01-10T10:00:00.000Z",
    idempotencyKey: "loss-key-1",
  });
  const created = await environment.commands.recordLoss(dto);
  assert.equal(created.status, "created");
  const replay = await environment.commands.recordLoss(dto);
  assert.equal(replay.status, "alreadyRecorded");
  assert.equal(replay.record.id, created.record.id);
  const replayBySource = await environment.commands.recordLoss({
    ...dto,
    idempotencyKey: "loss-key-different",
  });
  assert.equal(replayBySource.status, "alreadyRecorded");
  assert.equal(replayBySource.record.id, created.record.id);
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 1);
  assert.equal(
    (await environment.queries.unitCost({ articleId: "article-1", warehouseId: "warehouse-1" }))
      .quantity,
    "16",
  );

  await assert.rejects(
    environment.commands.recordLoss({
      ...dto,
      quantity: "5",
      idempotencyKey: "loss-key-2",
    }),
    (error) => assertApplicationError(error, "SourceReferenceConflictError"),
  );
  await assert.rejects(
    environment.commands.recordServiceConsumption({
      ...dto,
      idempotencyKey: "loss-key-3",
    }),
    (error) => assertApplicationError(error, "SourceReferenceConflictError"),
  );
  await assert.rejects(environment.commands.recordLoss({ ...dto, quantity: "5" }), (error) =>
    assertApplicationError(error, "IdempotencyKeyConflictError", "IDEMPOTENCY_KEY_CONFLICT"),
  );
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 1);
  assert.equal(
    (await environment.queries.unitCost({ articleId: "article-1", warehouseId: "warehouse-1" }))
      .quantity,
    "16",
  );

  const keyOnly = outflowDto({
    referenceId: "loss-key-only",
    quantity: "2",
    occurredAt: "2026-01-11T10:00:00.000Z",
    idempotencyKey: "loss-key-standalone",
  });
  const createdKey = await environment.commands.recordLoss(keyOnly);
  const replayedKey = await environment.commands.recordLoss(keyOnly);
  assert.equal(createdKey.status, "created");
  assert.equal(replayedKey.status, "alreadyRecorded");
  assert.equal(replayedKey.record.id, createdKey.record.id);
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 2);
});

test("outflows reduce stock but never appear in costOfSales and roll back on failure", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);
  await environment.commands.recordLoss(
    outflowDto({ referenceId: "loss-1", quantity: "4", occurredAt: "2026-01-10T10:00:00.000Z" }),
  );
  await environment.commands.recordServiceConsumption(
    outflowDto({ referenceId: "service-1", quantity: "2", occurredAt: "2026-01-11T10:00:00.000Z" }),
  );
  const sale = await environment.commands.recordIssue({
    articleId: "article-1",
    warehouseId: "warehouse-1",
    source: { kind: "movement", referenceId: "sale-1" },
    quantity: "2",
    occurredAt: "2026-01-12T10:00:00.000Z",
  });
  assert.equal(sale.status, "created");

  const sales = await environment.queries.costOfSales({
    from: "2026-01-01T00:00:00.000Z",
    to: "2026-02-01T00:00:00.000Z",
  });
  assert.equal(sales.records.length, 1);
  assert.equal(sales.records[0].id, sale.record.id);
  assertMoney(sales.total, "250.00");

  const outflows = await environment.queries.costOutflows({});
  assert.equal(outflows.records.length, 2);
  assertMoney(outflows.total, "750.00");

  const before = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  await assert.rejects(
    environment.commands.recordLoss(
      outflowDto({
        referenceId: "loss-too-much",
        quantity: "99",
        occurredAt: "2026-01-13T10:00:00.000Z",
        idempotencyKey: "loss-retry-key",
      }),
    ),
    (error) => assertDomainError(error, "InsufficientWeightedAverageQuantityError"),
  );
  const after = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(after.quantity, before.quantity);
  assert.deepEqual(after.value, before.value);
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 3);
  const retried = await environment.commands.recordLoss(
    outflowDto({
      referenceId: "loss-too-much",
      quantity: "1",
      occurredAt: "2026-01-13T10:00:00.000Z",
      idempotencyKey: "loss-retry-key",
    }),
  );
  assert.equal(retried.status, "created");
});

test("costOutflows filters by purpose, article, warehouse and [from, to) period with total", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);
  await environment.commands.recordLoss(
    outflowDto({
      referenceId: "loss-jan10",
      quantity: "4",
      occurredAt: "2026-01-10T10:00:00.000Z",
    }),
  );
  await environment.commands.recordServiceConsumption(
    outflowDto({
      referenceId: "service-jan15",
      quantity: "2",
      occurredAt: "2026-01-15T10:00:00.000Z",
    }),
  );
  await environment.commands.recordPurchaseReturn(
    outflowDto({
      referenceId: "return-feb1",
      quantity: "2",
      occurredAt: "2026-02-01T00:00:00.000Z",
    }),
  );

  const all = await environment.queries.costOutflows({});
  assert.equal(all.records.length, 3);
  assert.deepEqual(
    all.records.map((record) => record.purpose),
    ["loss", "service-consumption", "purchase-return"],
  );
  assertMoney(all.total, "1000.00");

  const losses = await environment.queries.costOutflows({ purpose: "loss" });
  assert.equal(losses.records.length, 1);
  assertMoney(losses.total, "500.00");

  const january = await environment.queries.costOutflows({
    from: "2026-01-01T00:00:00.000Z",
    to: "2026-02-01T00:00:00.000Z",
  });
  assert.equal(january.records.length, 2);
  assertMoney(january.total, "750.00");

  const byWarehouse = await environment.queries.costOutflows({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(byWarehouse.records.length, 3);

  const none = await environment.queries.costOutflows({ articleId: "missing" });
  assert.equal(none.records.length, 0);
  assertMoney(none.total, "0.00");

  await assert.rejects(environment.queries.costOutflows({ purpose: "sale" }), (error) =>
    assertApplicationError(error, "InvalidCostingQueryError"),
  );
  await assert.rejects(
    environment.queries.costOutflows({
      from: "2026-02-01T00:00:00.000Z",
      to: "2026-01-01T00:00:00.000Z",
    }),
    (error) => assertApplicationError(error, "InvalidCostingQueryError"),
  );

  const noCurrency = createEnvironment({ companyId: "company-no-currency-query" });
  await assert.rejects(noCurrency.queries.costOutflows({}), (error) =>
    assertApplicationError(error, "MissingFunctionalCurrencyError"),
  );
});

test("outflows and transfers are isolated per company", async () => {
  const companyA = createEnvironment({ companyId: "company-a" });
  const companyB = createEnvironment({ companyId: "company-b" });
  await seedWeightedStock(companyA);
  await seedWeightedStock(companyB);
  const lossDto = outflowDto({
    referenceId: "shared-loss",
    occurredAt: "2026-01-10T10:00:00.000Z",
    idempotencyKey: "shared-loss-key",
  });
  const createdA = await companyA.commands.recordLoss(lossDto);
  const createdB = await companyB.commands.recordLoss(lossDto);
  assert.equal(createdA.status, "created");
  assert.equal(createdB.status, "created");
  assert.notEqual(createdA.record.id, createdB.record.id);
  assert.equal(companyA.store.listOutboxMessages(companyA.scope).length, 1);
  assert.equal(companyB.store.listOutboxMessages(companyB.scope).length, 1);

  await companyA.commands.recordTransfer(
    transferDto({ referenceId: "shared-transfer", occurredAt: "2026-01-11T10:00:00.000Z" }),
  );
  assert.equal((await companyA.queries.costTransfers({})).records.length, 1);
  assert.equal((await companyB.queries.costTransfers({})).records.length, 0);
  assert.equal((await companyA.queries.costOutflows({})).records.length, 1);
});

test("outflow commands do not take the configuration lock", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);

  for (const [call, occurredAt] of [
    [
      (unitOfWork, dto) => CostingCommands.recordLoss(unitOfWork, environment.scope, dto),
      "2026-01-10T10:00:00.000Z",
    ],
    [
      (unitOfWork, dto) =>
        CostingCommands.recordServiceConsumption(unitOfWork, environment.scope, dto),
      "2026-01-11T10:00:00.000Z",
    ],
    [
      (unitOfWork, dto) => CostingCommands.recordPurchaseReturn(unitOfWork, environment.scope, dto),
      "2026-01-12T10:00:00.000Z",
    ],
  ]) {
    const instrumented = instrument(environment.unitOfWork);
    await call(
      instrumented.unitOfWork,
      outflowDto({
        referenceId: `lock-${occurredAt}`,
        quantity: "1",
        occurredAt,
      }),
    );
    assert.ok(!instrumented.events.some((event) => event.startsWith("lock:")));
  }
});
