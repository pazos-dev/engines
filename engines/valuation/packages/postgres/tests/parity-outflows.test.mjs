import test from "node:test";
import assert from "node:assert/strict";

import { ArticleId, WarehouseId } from "@pazos-dev/valuation-core";

import { PgValuationDb } from "../dist/index.js";
import { withDatabase } from "./support/database.mjs";
import {
  ARS,
  USD,
  createMemoryEnvironment,
  createPgEnvironment,
  deterministicClock,
  deterministicIds,
  entryDto,
  exchangeRate,
  listPgOutbox,
  money,
  outflowDto,
  seedWeightedStock,
} from "./support/environment.mjs";

function createPair(app, companyId = "company-a") {
  const memory = createMemoryEnvironment({
    companyId,
    clock: deterministicClock(),
    idGenerator: deterministicIds(),
  });
  const db = PgValuationDb.fromPool(app, {
    clock: deterministicClock(),
    idGenerator: deterministicIds(),
  });
  const pg = createPgEnvironment(db, { companyId });
  return { memory, pg, db };
}

function comparableOutbox(message) {
  return {
    producer: message.producer,
    messageId: message.messageId,
    topic: message.topic,
    companyId: message.companyId,
    aggregateId: message.aggregateId,
    idempotencyKey: message.idempotencyKey,
    payloadVersion: message.payloadVersion,
    payload: message.payload,
    status: message.status,
  };
}

function sortOutbox(messages) {
  return [...messages].toSorted((left, right) =>
    left.messageId < right.messageId ? -1 : left.messageId > right.messageId ? 1 : 0,
  );
}

async function memoryOutbox(environment) {
  return sortOutbox(
    environment.store
      .listOutboxMessages(environment.scope)
      .map((message) => comparableOutbox(message)),
  );
}

async function pgOutbox(app, companyId = "company-a") {
  return sortOutbox(
    (await listPgOutbox(app, companyId)).map((message) => comparableOutbox(message)),
  );
}

async function errorOutcome(action) {
  try {
    await action();
    return null;
  } catch (error) {
    return { name: error.name, code: error.code ?? null };
  }
}

function stripRecordedAt(value) {
  if (Array.isArray(value)) {
    return value.map(stripRecordedAt);
  }
  if (value !== null && typeof value === "object") {
    const result = {};
    for (const [key, entry] of Object.entries(value)) {
      if (key === "recordedAt") continue;
      result[key] = stripRecordedAt(entry);
    }
    return result;
  }
  return value;
}

async function snapshot(environment, articleId = "article-1", warehouseId = "warehouse-1") {
  return stripRecordedAt({
    unitCost: await environment.queries.unitCost({ articleId, warehouseId }),
    inventoryValue: await environment.queries.inventoryValue({}),
    costOfSales: await environment.queries.costOfSales({
      from: "2026-01-01T00:00:00.000Z",
      to: "2026-02-01T00:00:00.000Z",
    }),
    costLayers: await environment.queries.costLayers({ articleId, warehouseId }),
    costAdjustments: await environment.queries.costAdjustments({}),
    costOutflows: await environment.queries.costOutflows({}),
    costTransfers: await environment.queries.costTransfers({}),
  });
}

async function seedFifo(environment) {
  await environment.commands.setCurrency(USD);
  await environment.commands.setConfig({ method: "fifo" });
  const first = await environment.commands.recordEntry(
    entryDto({
      source: { kind: "purchase", referenceId: "layer-1" },
      quantity: "10",
      documentMoney: money("1000.00"),
      occurredAt: "2026-01-01T10:00:00.000Z",
    }),
  );
  const second = await environment.commands.recordEntry(
    entryDto({
      source: { kind: "purchase", referenceId: "layer-2" },
      quantity: "10",
      documentMoney: money("1500.00"),
      occurredAt: "2026-01-02T10:00:00.000Z",
    }),
  );
  return { first: first.entry.id, second: second.entry.id };
}

test("parity: loss outflow matches memory, replays by source and key, and emits outbox v1 once", async () => {
  await withDatabase(async (_admin, app) => {
    const { memory, pg, db } = createPair(app);
    try {
      await seedWeightedStock(memory);
      await seedWeightedStock(pg);
      const dto = outflowDto({
        referenceId: "loss-replay",
        quantity: "4",
        occurredAt: "2026-01-10T10:00:00.000Z",
        idempotencyKey: "loss-key-1",
      });

      const memoryCreated = await memory.commands.recordLoss(dto);
      const pgCreated = await pg.commands.recordLoss(dto);
      assert.deepEqual(pgCreated, memoryCreated);
      assert.equal(pgCreated.status, "created");
      assert.equal(pgCreated.record.purpose, "loss");
      assert.equal(pgCreated.record.method, "weighted-average");
      assert.equal(pgCreated.record.quantity, "4");
      assert.deepEqual(pgCreated.record.cost, money("500.00"));
      assert.deepEqual(pgCreated.record.consumedLayers, []);
      assert.equal(pgCreated.record.targetEntryId, null);

      const memoryReplay = await memory.commands.recordLoss(dto);
      const pgReplay = await pg.commands.recordLoss(dto);
      assert.deepEqual(pgReplay, memoryReplay);
      assert.equal(pgReplay.status, "alreadyRecorded");
      assert.equal(pgReplay.record.id, pgCreated.record.id);

      const replayDto = { ...dto, idempotencyKey: "loss-key-different" };
      const memoryBySource = await memory.commands.recordLoss(replayDto);
      const pgBySource = await pg.commands.recordLoss(replayDto);
      assert.deepEqual(pgBySource, memoryBySource);
      assert.equal(pgBySource.status, "alreadyRecorded");
      assert.equal(pgBySource.record.id, pgCreated.record.id);

      const sourceConflictDto = { ...dto, quantity: "5", idempotencyKey: "loss-key-2" };
      assert.deepEqual(
        await errorOutcome(() => pg.commands.recordLoss(sourceConflictDto)),
        await errorOutcome(() => memory.commands.recordLoss(sourceConflictDto)),
      );
      assert.deepEqual(await errorOutcome(() => pg.commands.recordLoss(sourceConflictDto)), {
        name: "SourceReferenceConflictError",
        code: null,
      });

      const keyConflictDto = { ...dto, quantity: "5" };
      const keyConflict = await errorOutcome(() => pg.commands.recordLoss(keyConflictDto));
      assert.deepEqual(
        keyConflict,
        await errorOutcome(() => memory.commands.recordLoss(keyConflictDto)),
      );
      assert.deepEqual(keyConflict, {
        name: "IdempotencyKeyConflictError",
        code: "IDEMPOTENCY_KEY_CONFLICT",
      });

      assert.deepEqual(await snapshot(pg), await snapshot(memory));
      assert.equal(
        (await pg.queries.unitCost({ articleId: "article-1", warehouseId: "warehouse-1" }))
          .quantity,
        "16",
      );
      assert.deepEqual((await pg.queries.costOutflows({})).total, money("500.00"));

      const pgMessages = await pgOutbox(app);
      assert.deepEqual(pgMessages, await memoryOutbox(memory));
      assert.equal(pgMessages.length, 1);
      assert.equal(pgMessages[0].topic, "valuation.cost-loss-recorded");
      assert.equal(pgMessages[0].payloadVersion, 1);
      assert.equal(pgMessages[0].payload.payloadVersion, 1);
      assert.equal(pgMessages[0].payload.recordId, pgCreated.record.id);
      assert.equal(pgMessages[0].payload.purpose, "loss");
    } finally {
      await db.close();
    }
  });
});

test("parity: service consumption consumes FIFO layers and emits its outbox topic once", async () => {
  await withDatabase(async (_admin, app) => {
    const { memory, pg, db } = createPair(app);
    try {
      await seedFifo(memory);
      await seedFifo(pg);
      const dto = outflowDto({
        referenceId: "service-consumption-fifo",
        quantity: "12",
        occurredAt: "2026-01-10T10:00:00.000Z",
        idempotencyKey: "service-key-1",
      });

      const memoryCreated = await memory.commands.recordServiceConsumption(dto);
      const pgCreated = await pg.commands.recordServiceConsumption(dto);
      assert.deepEqual(pgCreated, memoryCreated);
      assert.equal(pgCreated.status, "created");
      assert.equal(pgCreated.record.purpose, "service-consumption");
      assert.equal(pgCreated.record.method, "fifo");
      assert.deepEqual(pgCreated.record.cost, money("1300.00"));
      assert.equal(pgCreated.record.consumedLayers.length, 2);
      assert.deepEqual(pgCreated.record.consumedLayers[0].cost, money("1000.00"));
      assert.deepEqual(pgCreated.record.consumedLayers[1].cost, money("300.00"));

      const memoryReplay = await memory.commands.recordServiceConsumption(dto);
      const pgReplay = await pg.commands.recordServiceConsumption(dto);
      assert.deepEqual(pgReplay, memoryReplay);
      assert.equal(pgReplay.status, "alreadyRecorded");
      assert.equal(pgReplay.record.id, pgCreated.record.id);

      assert.deepEqual(await snapshot(pg), await snapshot(memory));
      const current = await pg.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(current.quantity, "8");
      assert.deepEqual(current.value, money("1200.00"));

      const pgMessages = await pgOutbox(app);
      assert.deepEqual(pgMessages, await memoryOutbox(memory));
      assert.equal(pgMessages.length, 1);
      assert.equal(pgMessages[0].topic, "valuation.cost-service-consumption-recorded");
      assert.equal(pgMessages[0].payloadVersion, 1);
      assert.equal(pgMessages[0].payload.purpose, "service-consumption");
    } finally {
      await db.close();
    }
  });
});

test("parity: purchase return with FIFO target consumes only the target layer and rejects insufficient target", async () => {
  await withDatabase(async (_admin, app) => {
    const { memory, pg, db } = createPair(app);
    try {
      await seedFifo(memory);
      await seedFifo(pg);
      const memoryLayers = await memory.queries.costLayers({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      const pgLayers = await pg.queries.costLayers({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.deepEqual(pgLayers, memoryLayers);
      const firstTarget = memoryLayers[0].entryId;
      const secondTarget = memoryLayers[1].entryId;

      const tooMuch = outflowDto({
        referenceId: "purchase-return-too-much",
        quantity: "11",
        targetEntryId: firstTarget,
        occurredAt: "2026-01-10T10:00:00.000Z",
        idempotencyKey: "purchase-return-retry",
      });
      const memoryError = await errorOutcome(() => memory.commands.recordPurchaseReturn(tooMuch));
      const pgError = await errorOutcome(() => pg.commands.recordPurchaseReturn(tooMuch));
      assert.deepEqual(pgError, memoryError);
      assert.equal(pgError.name, "InsufficientFifoEntryQuantityError");
      assert.deepEqual(await snapshot(pg), await snapshot(memory));
      assert.equal((await pg.queries.costOutflows({})).records.length, 0);
      assert.equal((await pgOutbox(app)).length, 0);

      const retriedDto = { ...tooMuch, quantity: "4" };
      const memoryCreated = await memory.commands.recordPurchaseReturn(retriedDto);
      const pgCreated = await pg.commands.recordPurchaseReturn(retriedDto);
      assert.deepEqual(pgCreated, memoryCreated);
      assert.equal(pgCreated.status, "created");
      assert.equal(pgCreated.record.purpose, "purchase-return");
      assert.equal(pgCreated.record.targetEntryId, firstTarget);
      assert.deepEqual(pgCreated.record.cost, money("400.00"));
      assert.equal(pgCreated.record.consumedLayers.length, 1);
      assert.equal(pgCreated.record.consumedLayers[0].layerId, firstTarget);

      const memorySecond = await memory.commands.recordPurchaseReturn(
        outflowDto({
          referenceId: "purchase-return-second-layer",
          quantity: "4",
          targetEntryId: secondTarget,
          occurredAt: "2026-01-11T10:00:00.000Z",
          idempotencyKey: "purchase-return-second-key",
        }),
      );
      const pgSecond = await pg.commands.recordPurchaseReturn(
        outflowDto({
          referenceId: "purchase-return-second-layer",
          quantity: "4",
          targetEntryId: secondTarget,
          occurredAt: "2026-01-11T10:00:00.000Z",
          idempotencyKey: "purchase-return-second-key",
        }),
      );
      assert.deepEqual(stripRecordedAt(pgSecond), stripRecordedAt(memorySecond));
      assert.deepEqual(pgSecond.record.cost, money("600.00"));

      const pgReplay = await pg.commands.recordPurchaseReturn(retriedDto);
      assert.equal(pgReplay.status, "alreadyRecorded");
      assert.equal(pgReplay.record.id, pgCreated.record.id);

      assert.deepEqual(await snapshot(pg), await snapshot(memory));
      const layers = await pg.queries.costLayers({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(layers[0].remainingQuantity, "6");
      assert.deepEqual(layers[0].remainingCost, money("600.00"));
      assert.equal(layers[1].remainingQuantity, "6");
      assert.deepEqual(layers[1].remainingCost, money("900.00"));

      const pgMessages = await pgOutbox(app);
      assert.deepEqual(pgMessages, await memoryOutbox(memory));
      assert.equal(pgMessages.length, 2);
      assert.equal(
        pgMessages.every((message) => message.topic === "valuation.purchase-return-cost-recorded"),
        true,
      );
      assert.equal(
        pgMessages.every((message) => message.payloadVersion === 1),
        true,
      );
      assert.equal(pgMessages[0].payload.targetEntryId, firstTarget);

      const sourceConflict = {
        ...retriedDto,
        quantity: "5",
        idempotencyKey: "purchase-return-conflict",
      };
      const sourceError = await errorOutcome(() =>
        pg.commands.recordPurchaseReturn(sourceConflict),
      );
      assert.deepEqual(
        sourceError,
        await errorOutcome(() => memory.commands.recordPurchaseReturn(sourceConflict)),
      );
      assert.equal(sourceError.name, "SourceReferenceConflictError");
      const keyConflict = { ...retriedDto, quantity: "5" };
      const keyError = await errorOutcome(() => pg.commands.recordPurchaseReturn(keyConflict));
      assert.deepEqual(
        keyError,
        await errorOutcome(() => memory.commands.recordPurchaseReturn(keyConflict)),
      );
      assert.equal(keyError.name, "IdempotencyKeyConflictError");
      assert.equal(keyError.code, "IDEMPOTENCY_KEY_CONFLICT");
    } finally {
      await db.close();
    }
  });
});

test("parity: purchase return without target consumes by current FIFO method and correlates replays", async () => {
  await withDatabase(async (_admin, app) => {
    const { memory, pg, db } = createPair(app);
    try {
      await seedFifo(memory);
      await seedFifo(pg);
      const dto = outflowDto({
        referenceId: "purchase-return-no-target",
        quantity: "12",
        occurredAt: "2026-01-10T10:00:00.000Z",
        idempotencyKey: "purchase-return-no-target-key",
      });

      const memoryCreated = await memory.commands.recordPurchaseReturn(dto);
      const pgCreated = await pg.commands.recordPurchaseReturn(dto);
      assert.deepEqual(pgCreated, memoryCreated);
      assert.equal(pgCreated.status, "created");
      assert.equal(pgCreated.record.targetEntryId, null);
      assert.equal(pgCreated.record.method, "fifo");
      assert.deepEqual(pgCreated.record.cost, money("1300.00"));
      assert.equal(pgCreated.record.consumedLayers.length, 2);

      const pgReplay = await pg.commands.recordPurchaseReturn(dto);
      const memoryReplay = await memory.commands.recordPurchaseReturn(dto);
      assert.deepEqual(pgReplay, memoryReplay);
      assert.equal(pgReplay.status, "alreadyRecorded");
      assert.equal(pgReplay.record.id, pgCreated.record.id);

      const sourceConflict = { ...dto, quantity: "6", idempotencyKey: "pr-no-target-conflict" };
      assert.deepEqual(
        await errorOutcome(() => pg.commands.recordPurchaseReturn(sourceConflict)),
        await errorOutcome(() => memory.commands.recordPurchaseReturn(sourceConflict)),
      );
      const keyConflict = { ...dto, quantity: "6" };
      const keyError = await errorOutcome(() => pg.commands.recordPurchaseReturn(keyConflict));
      assert.deepEqual(
        keyError,
        await errorOutcome(() => memory.commands.recordPurchaseReturn(keyConflict)),
      );
      assert.equal(keyError.name, "IdempotencyKeyConflictError");

      assert.deepEqual(await snapshot(pg), await snapshot(memory));
      const current = await pg.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(current.quantity, "8");
      assert.deepEqual(current.value, money("1200.00"));

      const pgMessages = await pgOutbox(app);
      assert.deepEqual(pgMessages, await memoryOutbox(memory));
      assert.equal(pgMessages.length, 1);
      assert.equal(pgMessages[0].topic, "valuation.purchase-return-cost-recorded");
      assert.equal(pgMessages[0].payload.payloadVersion, 1);
      assert.equal("targetEntryId" in pgMessages[0].payload, false);
    } finally {
      await db.close();
    }
  });
});

test("parity: purchase return on weighted average records the target and uses current average cost", async () => {
  await withDatabase(async (_admin, app) => {
    const { memory, pg, db } = createPair(app);
    try {
      for (const environment of [memory, pg]) {
        await environment.commands.setCurrency(USD);
        await environment.commands.setConfig({ method: "weighted-average" });
      }
      const memoryFirst = await memory.commands.recordEntry(
        entryDto({
          source: { kind: "purchase", referenceId: "purchase-1" },
          quantity: "10",
          documentMoney: money("1000.00"),
          occurredAt: "2026-01-01T10:00:00.000Z",
        }),
      );
      const pgFirst = await pg.commands.recordEntry(
        entryDto({
          source: { kind: "purchase", referenceId: "purchase-1" },
          quantity: "10",
          documentMoney: money("1000.00"),
          occurredAt: "2026-01-01T10:00:00.000Z",
        }),
      );
      assert.deepEqual(pgFirst, memoryFirst);
      for (const environment of [memory, pg]) {
        await environment.commands.recordEntry(
          entryDto({
            source: { kind: "purchase", referenceId: "purchase-2" },
            quantity: "10",
            documentMoney: money("1500.00"),
            occurredAt: "2026-01-02T10:00:00.000Z",
          }),
        );
      }
      const targetEntryId = memoryFirst.entry.id;
      const dto = outflowDto({
        referenceId: "purchase-return-wa",
        quantity: "4",
        targetEntryId,
        occurredAt: "2026-01-10T10:00:00.000Z",
        idempotencyKey: "purchase-return-wa-key",
      });
      const memoryCreated = await memory.commands.recordPurchaseReturn(dto);
      const pgCreated = await pg.commands.recordPurchaseReturn(dto);
      assert.deepEqual(pgCreated, memoryCreated);
      assert.equal(pgCreated.record.method, "weighted-average");
      assert.equal(pgCreated.record.targetEntryId, targetEntryId);
      assert.deepEqual(pgCreated.record.cost, money("500.00"));
      assert.deepEqual(pgCreated.record.consumedLayers, []);

      const pgReplay = await pg.commands.recordPurchaseReturn(dto);
      const memoryReplay = await memory.commands.recordPurchaseReturn(dto);
      assert.deepEqual(pgReplay, memoryReplay);
      assert.equal(pgReplay.status, "alreadyRecorded");

      assert.deepEqual(await snapshot(pg), await snapshot(memory));
      const current = await pg.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(current.quantity, "16");
      assert.deepEqual(current.value, money("2000.00"));

      const pgMessages = await pgOutbox(app);
      assert.deepEqual(pgMessages, await memoryOutbox(memory));
      assert.equal(pgMessages.length, 1);
      assert.equal(pgMessages[0].topic, "valuation.purchase-return-cost-recorded");
      assert.equal(pgMessages[0].payloadVersion, 1);
      assert.equal(pgMessages[0].payload.targetEntryId, targetEntryId);

      const sourceConflict = { ...dto, quantity: "5", idempotencyKey: "pr-wa-conflict" };
      assert.deepEqual(
        await errorOutcome(() => pg.commands.recordPurchaseReturn(sourceConflict)),
        await errorOutcome(() => memory.commands.recordPurchaseReturn(sourceConflict)),
      );
      const keyConflict = { ...dto, quantity: "5" };
      assert.deepEqual(
        await errorOutcome(() => pg.commands.recordPurchaseReturn(keyConflict)),
        await errorOutcome(() => memory.commands.recordPurchaseReturn(keyConflict)),
      );
    } finally {
      await db.close();
    }
  });
});

test("parity: costOutflows filters, totals, chronology and lastMovementAt match memory", async () => {
  await withDatabase(async (_admin, app) => {
    const { memory, pg, db } = createPair(app);
    try {
      await seedWeightedStock(memory);
      await seedWeightedStock(pg);
      const steps = [
        {
          run: (environment) =>
            environment.commands.recordLoss(
              outflowDto({
                referenceId: "loss-jan10",
                quantity: "4",
                occurredAt: "2026-01-10T10:00:00.000Z",
              }),
            ),
          last: "2026-01-10T10:00:00.000Z",
        },
        {
          run: (environment) =>
            environment.commands.recordServiceConsumption(
              outflowDto({
                referenceId: "service-jan15",
                quantity: "2",
                occurredAt: "2026-01-15T10:00:00.000Z",
              }),
            ),
          last: "2026-01-15T10:00:00.000Z",
        },
        {
          run: (environment) =>
            environment.commands.recordPurchaseReturn(
              outflowDto({
                referenceId: "return-feb1",
                quantity: "2",
                occurredAt: "2026-02-01T00:00:00.000Z",
              }),
            ),
          last: "2026-02-01T00:00:00.000Z",
        },
      ];
      for (const step of steps) {
        const memoryResult = await step.run(memory);
        const pgResult = await step.run(pg);
        assert.deepEqual(stripRecordedAt(pgResult), stripRecordedAt(memoryResult));
        for (const environment of [memory, pg]) {
          const last = await environment.unitOfWork.run(environment.scope, (tx) =>
            tx.ledger.lastMovementAt(ArticleId.from("article-1"), WarehouseId.from("warehouse-1")),
          );
          assert.equal(last?.toISOString(), step.last);
        }
      }

      const queries = [
        {},
        { purpose: "loss" },
        { from: "2026-01-01T00:00:00.000Z", to: "2026-02-01T00:00:00.000Z" },
        { articleId: "article-1", warehouseId: "warehouse-1" },
        { articleId: "missing" },
      ];
      for (const query of queries) {
        const memoryResult = await memory.queries.costOutflows(query);
        const pgResult = await pg.queries.costOutflows(query);
        assert.deepEqual(stripRecordedAt(pgResult), stripRecordedAt(memoryResult));
      }
      const all = await pg.queries.costOutflows({});
      assert.equal(all.records.length, 3);
      assert.deepEqual(
        all.records.map((record) => record.purpose),
        ["loss", "service-consumption", "purchase-return"],
      );
      assert.deepEqual(all.total, money("1000.00"));
      assert.deepEqual((await pg.queries.costOutflows({ purpose: "loss" })).total, money("500.00"));
      assert.equal(
        (
          await pg.queries.costOutflows({
            from: "2026-01-01T00:00:00.000Z",
            to: "2026-02-01T00:00:00.000Z",
          })
        ).records.length,
        2,
      );

      const retroactive = outflowDto({
        referenceId: "loss-retroactive",
        quantity: "1",
        occurredAt: "2026-01-31T00:00:00.000Z",
      });
      const memoryError = await errorOutcome(() => memory.commands.recordLoss(retroactive));
      const pgError = await errorOutcome(() => pg.commands.recordLoss(retroactive));
      assert.deepEqual(pgError, memoryError);
      assert.equal(pgError.name, "RetroactiveMovementDateError");
      assert.deepEqual(await snapshot(pg), await snapshot(memory));
      assert.deepEqual(await pgOutbox(app), await memoryOutbox(memory));
    } finally {
      await db.close();
    }
  });
});

test("parity: customer return converts foreign currency (DV3), replays and emits outbox v1 once", async () => {
  await withDatabase(async (_admin, app) => {
    const { memory, pg, db } = createPair(app);
    try {
      for (const environment of [memory, pg]) {
        await environment.commands.setCurrency(USD);
        await environment.commands.setConfig({ method: "weighted-average" });
      }
      const dto = entryDto({
        source: { kind: "purchase", referenceId: "customer-return-ars" },
        quantity: "10",
        documentMoney: money("100000.00", ARS),
        exchangeRate: exchangeRate("0.001", ARS, USD),
        occurredAt: "2026-01-10T10:00:00.000Z",
        idempotencyKey: "customer-return-key-1",
      });
      const memoryCreated = await memory.commands.recordCustomerReturn(dto);
      const pgCreated = await pg.commands.recordCustomerReturn(dto);
      assert.deepEqual(pgCreated, memoryCreated);
      assert.equal(pgCreated.status, "created");
      assert.equal(pgCreated.entry.documentMoney.currency.code, "ARS");
      assert.deepEqual(pgCreated.entry.functionalMoney, money("100.00"));
      assert.equal(pgCreated.entry.exchangeRate.factor, "0.001");
      assert.equal(pgCreated.entry.unitCost, "10.000000000000");

      const memoryReplay = await memory.commands.recordCustomerReturn(dto);
      const pgReplay = await pg.commands.recordCustomerReturn(dto);
      assert.deepEqual(pgReplay, memoryReplay);
      assert.equal(pgReplay.status, "alreadyRecorded");
      assert.equal(pgReplay.entry.id, pgCreated.entry.id);

      const bySourceDto = { ...dto, idempotencyKey: "customer-return-key-2" };
      const memoryBySource = await memory.commands.recordCustomerReturn(bySourceDto);
      const pgBySource = await pg.commands.recordCustomerReturn(bySourceDto);
      assert.deepEqual(pgBySource, memoryBySource);
      assert.equal(pgBySource.status, "alreadyRecorded");
      assert.equal(pgBySource.entry.id, pgCreated.entry.id);

      const sourceConflictDto = {
        ...dto,
        quantity: "11",
        idempotencyKey: "customer-return-key-3",
      };
      const sourceError = await errorOutcome(() =>
        pg.commands.recordCustomerReturn(sourceConflictDto),
      );
      assert.deepEqual(
        sourceError,
        await errorOutcome(() => memory.commands.recordCustomerReturn(sourceConflictDto)),
      );
      assert.equal(sourceError.name, "SourceReferenceConflictError");

      const keyConflictDto = entryDto({
        source: { kind: "purchase", referenceId: "customer-return-usd" },
        occurredAt: "2026-01-11T10:00:00.000Z",
        idempotencyKey: "customer-return-key-1",
      });
      const keyError = await errorOutcome(() => pg.commands.recordCustomerReturn(keyConflictDto));
      assert.deepEqual(
        keyError,
        await errorOutcome(() => memory.commands.recordCustomerReturn(keyConflictDto)),
      );
      assert.equal(keyError.name, "IdempotencyKeyConflictError");
      assert.equal(keyError.code, "IDEMPOTENCY_KEY_CONFLICT");

      assert.deepEqual(await snapshot(pg), await snapshot(memory));
      const current = await pg.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(current.quantity, "10");
      assert.deepEqual(current.value, money("100.00"));

      const pgMessages = await pgOutbox(app);
      assert.deepEqual(pgMessages, await memoryOutbox(memory));
      assert.equal(pgMessages.length, 1);
      assert.equal(pgMessages[0].topic, "valuation.customer-return-cost-recorded");
      assert.equal(pgMessages[0].payloadVersion, 1);
      assert.equal(pgMessages[0].payload.payloadVersion, 1);
      assert.equal(pgMessages[0].payload.entryId, pgCreated.entry.id);
      assert.deepEqual(pgMessages[0].payload.cost, money("100.00"));
    } finally {
      await db.close();
    }
  });
});

test("parity: customer return receives into a FIFO layer identically", async () => {
  await withDatabase(async (_admin, app) => {
    const { memory, pg, db } = createPair(app);
    try {
      await seedFifo(memory);
      await seedFifo(pg);
      const dto = entryDto({
        source: { kind: "movement", referenceId: "customer-return-fifo" },
        quantity: "5",
        documentMoney: money("500.00"),
        occurredAt: "2026-01-10T10:00:00.000Z",
        idempotencyKey: "customer-return-fifo-key",
      });
      const memoryCreated = await memory.commands.recordCustomerReturn(dto);
      const pgCreated = await pg.commands.recordCustomerReturn(dto);
      assert.deepEqual(pgCreated, memoryCreated);
      assert.equal(pgCreated.status, "created");

      assert.deepEqual(await snapshot(pg), await snapshot(memory));
      const layers = await pg.queries.costLayers({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(layers.length, 3);
      assert.equal(layers[2].entryId, pgCreated.entry.id);
      assert.equal(layers[2].remainingQuantity, "5");
      assert.deepEqual(layers[2].remainingCost, money("500.00"));
      assert.deepEqual(await pgOutbox(app), await memoryOutbox(memory));
    } finally {
      await db.close();
    }
  });
});
