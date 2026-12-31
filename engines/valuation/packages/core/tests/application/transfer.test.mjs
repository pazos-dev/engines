import test from "node:test";
import assert from "node:assert/strict";
import { CostingCommands, CostingQueries } from "../../dist/index.js";
import {
  assertApplicationError,
  assertDomainError,
  assertMoney,
  configure,
  createEnvironment,
  entryDto,
  issueDto,
  moneyDto,
  seedWeightedStock,
  transferDto,
} from "./support.mjs";

async function seedFifoOrigin(environment) {
  await configure(environment, { method: "weighted-average" });
  await environment.commands.setConfig({ method: "fifo", warehouseId: "warehouse-1" });
  await environment.commands.recordEntry(
    entryDto({
      warehouseId: "warehouse-1",
      source: { kind: "purchase", referenceId: "layer-1" },
      quantity: "10",
      documentMoney: moneyDto("1000.00"),
      occurredAt: "2026-01-01T10:00:00.000Z",
    }),
  );
  await environment.commands.recordEntry(
    entryDto({
      warehouseId: "warehouse-1",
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
        for (const dataset of ["settings", "methodConfigs", "costStates"]) {
          Object.defineProperty(view, dataset, {
            enumerable: true,
            get() {
              events.push(`read:${dataset}`);
              return tx[dataset];
            },
          });
        }
        return work(view);
      });
    },
  };
  return { unitOfWork, events };
}

test("recordTransfer WA to WA moves exact cost, emits outbox and leaves costOfSales untouched", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);
  const dto = transferDto({
    referenceId: "transfer-wa-wa",
    quantity: "4",
    occurredAt: "2026-01-10T10:00:00.000Z",
    idempotencyKey: "transfer-key-1",
  });
  const created = await environment.commands.recordTransfer(dto);
  assert.equal(created.status, "created");
  assert.equal(created.record.articleId, "article-1");
  assert.equal(created.record.originWarehouseId, "warehouse-1");
  assert.equal(created.record.destinationWarehouseId, "warehouse-2");
  assert.equal(created.record.originMethod, "weighted-average");
  assert.equal(created.record.destinationMethod, "weighted-average");
  assert.equal(created.record.quantity, "4");
  assertMoney(created.record.cost, "500.00");
  assert.deepEqual(created.record.consumedLayers, []);

  const origin = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  const destination = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-2",
  });
  assert.equal(origin.quantity, "16");
  assertMoney(origin.value, "2000.00");
  assert.equal(destination.quantity, "4");
  assertMoney(destination.value, "500.00");
  assert.equal(destination.method, "weighted-average");

  const outbox = environment.store.listOutboxMessages(environment.scope);
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].topic, "valuation.cost-transferred-recorded");
  assert.equal(outbox[0].payloadVersion, 1);
  assert.equal(outbox[0].aggregateId, created.record.id);
  assert.equal(outbox[0].payload.payloadVersion, 1);
  assert.equal(outbox[0].payload.recordId, created.record.id);
  assert.equal(outbox[0].payload.articleId, "article-1");
  assert.equal(outbox[0].payload.originWarehouseId, "warehouse-1");
  assert.equal(outbox[0].payload.destinationWarehouseId, "warehouse-2");
  assert.deepEqual(outbox[0].payload.source, { kind: "movement", referenceId: "transfer-wa-wa" });
  assert.equal(outbox[0].payload.quantity, "4");
  assert.deepEqual(outbox[0].payload.cost, moneyDto("500.00"));
  assert.equal(outbox[0].payload.originMethod, "weighted-average");
  assert.equal(outbox[0].payload.destinationMethod, "weighted-average");
  assert.equal(outbox[0].payload.occurredAt, "2026-01-10T10:00:00.000Z");

  const sales = await environment.queries.costOfSales({
    from: "2026-01-01T00:00:00.000Z",
    to: "2026-02-01T00:00:00.000Z",
  });
  assert.equal(sales.records.length, 0);

  const replay = await environment.commands.recordTransfer(dto);
  assert.equal(replay.status, "alreadyRecorded");
  assert.equal(replay.record.id, created.record.id);
  const replayBySource = await environment.commands.recordTransfer({
    ...dto,
    idempotencyKey: "transfer-key-different",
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
    environment.commands.recordTransfer({
      ...dto,
      quantity: "5",
      idempotencyKey: "transfer-key-2",
    }),
    (error) => assertApplicationError(error, "SourceReferenceConflictError"),
  );
  await assert.rejects(environment.commands.recordTransfer({ ...dto, quantity: "5" }), (error) =>
    assertApplicationError(error, "IdempotencyKeyConflictError", "IDEMPOTENCY_KEY_CONFLICT"),
  );
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 1);
});

test("recordTransfer WA to FIFO receives one chunk with the exact cost", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);
  await environment.commands.setConfig({ method: "fifo", warehouseId: "warehouse-2" });

  const created = await environment.commands.recordTransfer(
    transferDto({ referenceId: "transfer-wa-fifo", quantity: "4" }),
  );
  assert.equal(created.status, "created");
  assert.equal(created.record.originMethod, "weighted-average");
  assert.equal(created.record.destinationMethod, "fifo");
  assertMoney(created.record.cost, "500.00");

  const destination = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-2",
  });
  assert.equal(destination.method, "fifo");
  assert.equal(destination.quantity, "4");
  assertMoney(destination.value, "500.00");
  const layers = await environment.queries.costLayers({
    articleId: "article-1",
    warehouseId: "warehouse-2",
  });
  assert.equal(layers.length, 1);
  assert.equal(layers[0].entryId, `${created.record.id}:0`);
  assert.equal(layers[0].remainingQuantity, "4");
  assertMoney(layers[0].remainingCost, "500.00");

  const issued = await environment.commands.recordIssue(
    issueDto({
      warehouseId: "warehouse-2",
      referenceId: "dest-sale-1",
      quantity: "1",
      occurredAt: "2026-01-11T10:00:00.000Z",
    }),
  );
  assertMoney(issued.record.cost, "125.00");
  const origin = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(origin.quantity, "16");
  assertMoney(origin.value, "2000.00");
});

test("recordTransfer FIFO to WA preserves consumed layer chunks and exact cost", async () => {
  const environment = createEnvironment();
  await seedFifoOrigin(environment);
  const created = await environment.commands.recordTransfer(
    transferDto({ referenceId: "transfer-fifo-wa", quantity: "12" }),
  );
  assert.equal(created.status, "created");
  assert.equal(created.record.originMethod, "fifo");
  assert.equal(created.record.destinationMethod, "weighted-average");
  assertMoney(created.record.cost, "1300.00");
  assert.equal(created.record.consumedLayers.length, 2);
  assert.equal(created.record.consumedLayers[0].quantity, "10");
  assertMoney(created.record.consumedLayers[0].cost, "1000.00");
  assert.equal(created.record.consumedLayers[1].quantity, "2");
  assertMoney(created.record.consumedLayers[1].cost, "300.00");

  const origin = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(origin.quantity, "8");
  assertMoney(origin.value, "1200.00");
  const destination = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-2",
  });
  assert.equal(destination.method, "weighted-average");
  assert.equal(destination.quantity, "12");
  assertMoney(destination.value, "1300.00");

  const issued = await environment.commands.recordIssue(
    issueDto({
      warehouseId: "warehouse-2",
      referenceId: "dest-sale-1",
      quantity: "6",
      occurredAt: "2026-01-11T10:00:00.000Z",
    }),
  );
  assertMoney(issued.record.cost, "650.00");
});

test("recordTransfer FIFO to FIFO creates chunks preserving layer order and exact cost", async () => {
  const environment = createEnvironment();
  await seedFifoOrigin(environment);
  await environment.commands.setConfig({ method: "fifo", warehouseId: "warehouse-2" });

  const created = await environment.commands.recordTransfer(
    transferDto({ referenceId: "transfer-fifo-fifo", quantity: "12" }),
  );
  assert.equal(created.status, "created");
  assert.equal(created.record.originMethod, "fifo");
  assert.equal(created.record.destinationMethod, "fifo");
  assertMoney(created.record.cost, "1300.00");

  const destinationLayers = await environment.queries.costLayers({
    articleId: "article-1",
    warehouseId: "warehouse-2",
  });
  assert.equal(destinationLayers.length, 2);
  assert.equal(destinationLayers[0].entryId, `${created.record.id}:0`);
  assert.equal(destinationLayers[0].quantity, "10");
  assert.equal(destinationLayers[0].remainingQuantity, "10");
  assertMoney(destinationLayers[0].remainingCost, "1000.00");
  assert.equal(destinationLayers[0].sequence, 0);
  assert.equal(destinationLayers[1].entryId, `${created.record.id}:1`);
  assert.equal(destinationLayers[1].quantity, "2");
  assert.equal(destinationLayers[1].remainingQuantity, "2");
  assertMoney(destinationLayers[1].remainingCost, "300.00");
  assert.equal(destinationLayers[1].sequence, 1);

  const originLayers = await environment.queries.costLayers({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(originLayers[0].remainingQuantity, "0");
  assert.equal(originLayers[1].remainingQuantity, "8");
  assertMoney(originLayers[1].remainingCost, "1200.00");

  const issued = await environment.commands.recordIssue(
    issueDto({
      warehouseId: "warehouse-2",
      referenceId: "dest-sale-1",
      quantity: "8",
      occurredAt: "2026-01-11T10:00:00.000Z",
    }),
  );
  assertMoney(issued.record.cost, "800.00");
});

test("recordTransfer between FIFO warehouses never loses a minor unit", async () => {
  const environment = createEnvironment();
  await configure(environment, { method: "fifo" });
  await environment.commands.recordEntry(
    entryDto({
      source: { kind: "purchase", referenceId: "odd-layer" },
      quantity: "3",
      documentMoney: moneyDto("100.00"),
      occurredAt: "2026-01-01T10:00:00.000Z",
    }),
  );
  const created = await environment.commands.recordTransfer(
    transferDto({ referenceId: "odd-transfer", quantity: "2" }),
  );
  assert.equal(created.status, "created");
  const transferredCost = created.record.cost;
  const originLayers = await environment.queries.costLayers({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  const destinationLayers = await environment.queries.costLayers({
    articleId: "article-1",
    warehouseId: "warehouse-2",
  });
  assert.equal(
    BigInt(transferredCost.minorUnits) + BigInt(originLayers[0].remainingCost.minorUnits) ===
      10000n,
    true,
  );
  assert.deepEqual(destinationLayers[0].remainingCost, transferredCost);

  const destIssue = await environment.commands.recordIssue(
    issueDto({
      warehouseId: "warehouse-2",
      referenceId: "odd-dest-sale",
      quantity: "2",
      occurredAt: "2026-01-11T10:00:00.000Z",
    }),
  );
  const originIssue = await environment.commands.recordIssue(
    issueDto({
      warehouseId: "warehouse-1",
      referenceId: "odd-origin-sale",
      quantity: "1",
      occurredAt: "2026-01-11T10:00:00.000Z",
    }),
  );
  assert.deepEqual(destIssue.record.cost, transferredCost);
  assert.deepEqual(originIssue.record.cost, originLayers[0].remainingCost);
  assert.equal(
    BigInt(transferredCost.minorUnits) + BigInt(originLayers[0].remainingCost.minorUnits) ===
      10000n,
    true,
  );
});

test("recordTransfer rejects same warehouse, missing origin and insufficient stock", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);
  await assert.rejects(
    environment.commands.recordTransfer(
      transferDto({
        referenceId: "same-warehouse",
        originWarehouseId: "warehouse-1",
        destinationWarehouseId: "warehouse-1",
      }),
    ),
    (error) => assertDomainError(error, "SameCostTransferWarehouseError"),
  );
  await assert.rejects(
    environment.commands.recordTransfer(transferDto({ referenceId: "too-much", quantity: "25" })),
    (error) => assertDomainError(error, "InsufficientWeightedAverageQuantityError"),
  );
  assert.equal(
    (await environment.queries.unitCost({ articleId: "article-1", warehouseId: "warehouse-1" }))
      .quantity,
    "20",
  );
  assert.equal(
    await environment.queries.unitCost({ articleId: "article-1", warehouseId: "warehouse-2" }),
    null,
  );
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 0);
  assert.equal((await environment.queries.costTransfers({})).records.length, 0);

  const empty = createEnvironment({ companyId: "company-empty" });
  await configure(empty, { method: "weighted-average" });
  await assert.rejects(
    empty.commands.recordTransfer(transferDto({ referenceId: "missing-origin" })),
    (error) => assertApplicationError(error, "CostStateNotFoundError"),
  );
});

test("recordTransfer enforces DV2 chronology on origin and destination and updates both timelines", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);
  await assert.rejects(
    environment.commands.recordTransfer(
      transferDto({
        referenceId: "transfer-old-origin",
        occurredAt: "2026-01-01T09:00:00.000Z",
      }),
    ),
    (error) => assertDomainError(error, "RetroactiveMovementDateError"),
  );

  await environment.commands.recordEntry(
    entryDto({
      warehouseId: "warehouse-2",
      source: { kind: "purchase", referenceId: "dest-late" },
      occurredAt: "2026-01-08T10:00:00.000Z",
    }),
  );
  await assert.rejects(
    environment.commands.recordTransfer(
      transferDto({
        referenceId: "transfer-old-destination",
        occurredAt: "2026-01-05T10:00:00.000Z",
      }),
    ),
    (error) => assertDomainError(error, "RetroactiveMovementDateError"),
  );
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 0);

  await environment.commands.recordTransfer(
    transferDto({ referenceId: "transfer-ok", occurredAt: "2026-01-10T10:00:00.000Z" }),
  );
  await assert.rejects(
    environment.commands.recordLoss({
      articleId: "article-1",
      warehouseId: "warehouse-1",
      source: { kind: "movement", referenceId: "origin-older" },
      quantity: "1",
      occurredAt: "2026-01-09T10:00:00.000Z",
    }),
    (error) => assertDomainError(error, "RetroactiveMovementDateError"),
  );
  await assert.rejects(
    environment.commands.recordEntry(
      entryDto({
        warehouseId: "warehouse-2",
        source: { kind: "purchase", referenceId: "dest-older" },
        occurredAt: "2026-01-09T10:00:00.000Z",
      }),
    ),
    (error) => assertDomainError(error, "RetroactiveMovementDateError"),
  );
});

test("costTransfers filters by article, either warehouse and period; snapshot read only", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);
  const first = await environment.commands.recordTransfer(
    transferDto({
      referenceId: "transfer-1",
      quantity: "4",
      occurredAt: "2026-01-10T10:00:00.000Z",
    }),
  );
  const second = await environment.commands.recordTransfer(
    transferDto({
      referenceId: "transfer-2",
      originWarehouseId: "warehouse-2",
      destinationWarehouseId: "warehouse-1",
      quantity: "2",
      occurredAt: "2026-01-15T10:00:00.000Z",
    }),
  );
  await environment.commands.recordEntry(
    entryDto({
      articleId: "article-2",
      warehouseId: "warehouse-3",
      source: { kind: "purchase", referenceId: "article-2-entry" },
      quantity: "10",
      documentMoney: moneyDto("1000.00"),
      occurredAt: "2026-01-01T10:00:00.000Z",
    }),
  );
  const third = await environment.commands.recordTransfer(
    transferDto({
      articleId: "article-2",
      originWarehouseId: "warehouse-3",
      destinationWarehouseId: "warehouse-4",
      referenceId: "transfer-3",
      quantity: "1",
      occurredAt: "2026-01-12T10:00:00.000Z",
    }),
  );

  const all = await environment.queries.costTransfers({});
  assert.equal(all.records.length, 3);
  assert.equal(all.records[0].id, first.record.id);
  assert.equal(all.records[1].id, third.record.id);
  assert.equal(all.records[2].id, second.record.id);

  const byArticle = await environment.queries.costTransfers({ articleId: "article-2" });
  assert.equal(byArticle.records.length, 1);
  assert.equal(byArticle.records[0].id, third.record.id);

  const byWarehouse = await environment.queries.costTransfers({ warehouseId: "warehouse-2" });
  assert.equal(byWarehouse.records.length, 2);
  assert.deepEqual(
    byWarehouse.records.map((record) => record.id).toSorted(),
    [first.record.id, second.record.id].toSorted(),
  );

  const period = await environment.queries.costTransfers({
    from: "2026-01-01T00:00:00.000Z",
    to: "2026-01-15T00:00:00.000Z",
  });
  assert.equal(period.records.length, 2);
  assert.deepEqual(
    period.records.map((record) => record.id),
    [first.record.id, third.record.id],
  );

  let readOnlyCalls = 0;
  let runCalls = 0;
  const unitOfWork = {
    run(scope, work) {
      runCalls += 1;
      return environment.unitOfWork.run(scope, work);
    },
    runReadOnly(scope, work) {
      readOnlyCalls += 1;
      return environment.unitOfWork.runReadOnly(scope, work);
    },
  };
  await CostingQueries.costOutflows(unitOfWork, environment.scope, {});
  await CostingQueries.costTransfers(unitOfWork, environment.scope, {});
  assert.equal(readOnlyCalls, 2);
  assert.equal(runCalls, 0);

  await assert.rejects(environment.queries.costTransfers({ from: "invalid" }), (error) =>
    assertApplicationError(error, "InvalidCostingQueryError"),
  );
});

test("recordTransfer takes the shared configuration lock before reading config", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);
  const instrumented = instrument(environment.unitOfWork);
  await CostingCommands.recordTransfer(
    instrumented.unitOfWork,
    environment.scope,
    transferDto({ referenceId: "transfer-lock" }),
  );
  assert.equal(instrumented.events[0], "lock:shared");
  const lockIndex = instrumented.events.indexOf("lock:shared");
  const firstRead = instrumented.events.findIndex((event) => event.startsWith("read:"));
  assert.ok(firstRead > lockIndex);
});
