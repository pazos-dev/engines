import test from "node:test";
import assert from "node:assert/strict";

import { ArticleId, WarehouseId } from "@pazos-dev/valuation-core";

import { PgValuationDb } from "../dist/index.js";
import { withDatabase } from "./support/database.mjs";
import {
  USD,
  createMemoryEnvironment,
  createPgEnvironment,
  deterministicClock,
  deterministicIds,
  entryDto,
  issueDto,
  listPgOutbox,
  money,
  outflowDto,
  seedWeightedStock,
  transferDto,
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

async function snapshot(environment) {
  return stripRecordedAt({
    origin: await environment.queries.unitCost({
      articleId: "article-1",
      warehouseId: "warehouse-1",
    }),
    destination: await environment.queries.unitCost({
      articleId: "article-1",
      warehouseId: "warehouse-2",
    }),
    originLayers: await environment.queries.costLayers({
      articleId: "article-1",
      warehouseId: "warehouse-1",
    }),
    destinationLayers: await environment.queries.costLayers({
      articleId: "article-1",
      warehouseId: "warehouse-2",
    }),
    inventoryValue: await environment.queries.inventoryValue({}),
    costOfSales: await environment.queries.costOfSales({
      from: "2026-01-01T00:00:00.000Z",
      to: "2026-02-01T00:00:00.000Z",
    }),
    costOutflows: await environment.queries.costOutflows({}),
    costTransfers: await environment.queries.costTransfers({}),
  });
}

async function seedFifoOrigin(environment) {
  await environment.commands.setCurrency(USD);
  await environment.commands.setConfig({ method: "weighted-average" });
  await environment.commands.setConfig({ method: "fifo", warehouseId: "warehouse-1" });
  await environment.commands.recordEntry(
    entryDto({
      warehouseId: "warehouse-1",
      source: { kind: "purchase", referenceId: "layer-1" },
      quantity: "10",
      documentMoney: money("1000.00"),
      occurredAt: "2026-01-01T10:00:00.000Z",
    }),
  );
  await environment.commands.recordEntry(
    entryDto({
      warehouseId: "warehouse-1",
      source: { kind: "purchase", referenceId: "layer-2" },
      quantity: "10",
      documentMoney: money("1500.00"),
      occurredAt: "2026-01-02T10:00:00.000Z",
    }),
  );
}

test("parity: WA to WA transfer preserves cost, replays and emits outbox v1 once", async () => {
  await withDatabase(async (_admin, app) => {
    const { memory, pg, db } = createPair(app);
    try {
      await seedWeightedStock(memory);
      await seedWeightedStock(pg);
      const dto = transferDto({
        referenceId: "transfer-wa-wa",
        quantity: "4",
        occurredAt: "2026-01-10T10:00:00.000Z",
        idempotencyKey: "transfer-key-1",
      });
      const memoryCreated = await memory.commands.recordTransfer(dto);
      const pgCreated = await pg.commands.recordTransfer(dto);
      assert.deepEqual(pgCreated, memoryCreated);
      assert.equal(pgCreated.status, "created");
      assert.equal(pgCreated.record.originWarehouseId, "warehouse-1");
      assert.equal(pgCreated.record.destinationWarehouseId, "warehouse-2");
      assert.equal(pgCreated.record.originMethod, "weighted-average");
      assert.equal(pgCreated.record.destinationMethod, "weighted-average");
      assert.equal(pgCreated.record.quantity, "4");
      assert.deepEqual(pgCreated.record.cost, money("500.00"));
      assert.deepEqual(pgCreated.record.consumedLayers, []);

      const origin = await pg.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      const destination = await pg.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-2",
      });
      assert.equal(origin.quantity, "16");
      assert.deepEqual(origin.value, money("2000.00"));
      assert.equal(destination.quantity, "4");
      assert.deepEqual(destination.value, money("500.00"));

      const replayDto = { ...dto, idempotencyKey: "transfer-key-different" };
      const memoryReplay = await memory.commands.recordTransfer(replayDto);
      const pgReplay = await pg.commands.recordTransfer(replayDto);
      assert.deepEqual(pgReplay, memoryReplay);
      assert.equal(pgReplay.status, "alreadyRecorded");
      assert.equal(pgReplay.record.id, pgCreated.record.id);

      const sourceConflict = {
        ...dto,
        quantity: "5",
        idempotencyKey: "transfer-conflict-source",
      };
      assert.deepEqual(
        await errorOutcome(() => pg.commands.recordTransfer(sourceConflict)),
        await errorOutcome(() => memory.commands.recordTransfer(sourceConflict)),
      );
      const keyConflict = { ...dto, quantity: "5" };
      const keyError = await errorOutcome(() => pg.commands.recordTransfer(keyConflict));
      assert.deepEqual(
        keyError,
        await errorOutcome(() => memory.commands.recordTransfer(keyConflict)),
      );
      assert.equal(keyError.name, "IdempotencyKeyConflictError");
      assert.equal(keyError.code, "IDEMPOTENCY_KEY_CONFLICT");

      assert.deepEqual(await snapshot(pg), await snapshot(memory));
      const sales = await pg.queries.costOfSales({
        from: "2026-01-01T00:00:00.000Z",
        to: "2026-02-01T00:00:00.000Z",
      });
      assert.equal(sales.records.length, 0);

      for (const warehouseId of ["warehouse-1", "warehouse-2"]) {
        const memoryLast = await memory.unitOfWork.run(memory.scope, (tx) =>
          tx.ledger.lastMovementAt(ArticleId.from("article-1"), WarehouseId.from(warehouseId)),
        );
        const pgLast = await pg.unitOfWork.run(pg.scope, (tx) =>
          tx.ledger.lastMovementAt(ArticleId.from("article-1"), WarehouseId.from(warehouseId)),
        );
        assert.equal(pgLast?.toISOString(), memoryLast?.toISOString());
        assert.equal(pgLast?.toISOString(), "2026-01-10T10:00:00.000Z");
      }

      const pgMessages = await pgOutbox(app);
      assert.deepEqual(pgMessages, await memoryOutbox(memory));
      assert.equal(pgMessages.length, 1);
      assert.equal(pgMessages[0].topic, "valuation.cost-transferred-recorded");
      assert.equal(pgMessages[0].payloadVersion, 1);
      assert.equal(pgMessages[0].payload.payloadVersion, 1);
      assert.equal(pgMessages[0].payload.recordId, pgCreated.record.id);
      assert.deepEqual(pgMessages[0].payload.source, {
        kind: "movement",
        referenceId: "transfer-wa-wa",
      });
      assert.deepEqual(pgMessages[0].payload.cost, money("500.00"));
    } finally {
      await db.close();
    }
  });
});

test("parity: WA to FIFO transfer creates one destination chunk layer with exact cost", async () => {
  await withDatabase(async (_admin, app) => {
    const { memory, pg, db } = createPair(app);
    try {
      await seedWeightedStock(memory);
      await seedWeightedStock(pg);
      for (const environment of [memory, pg]) {
        await environment.commands.setConfig({ method: "fifo", warehouseId: "warehouse-2" });
      }
      const dto = transferDto({
        referenceId: "transfer-wa-fifo",
        quantity: "4",
        occurredAt: "2026-01-10T10:00:00.000Z",
      });
      const memoryCreated = await memory.commands.recordTransfer(dto);
      const pgCreated = await pg.commands.recordTransfer(dto);
      assert.deepEqual(pgCreated, memoryCreated);
      assert.equal(pgCreated.status, "created");
      assert.equal(pgCreated.record.originMethod, "weighted-average");
      assert.equal(pgCreated.record.destinationMethod, "fifo");
      assert.deepEqual(pgCreated.record.cost, money("500.00"));

      const destination = await pg.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-2",
      });
      assert.equal(destination.method, "fifo");
      assert.equal(destination.quantity, "4");
      assert.deepEqual(destination.value, money("500.00"));
      const layers = await pg.queries.costLayers({
        articleId: "article-1",
        warehouseId: "warehouse-2",
      });
      assert.equal(layers.length, 1);
      assert.equal(layers[0].entryId, `${pgCreated.record.id}:0`);
      assert.equal(layers[0].remainingQuantity, "4");
      assert.deepEqual(layers[0].remainingCost, money("500.00"));
      assert.equal(layers[0].sequence, 0);

      const issue = issueDto({
        warehouseId: "warehouse-2",
        source: { kind: "movement", referenceId: "dest-sale-1" },
        quantity: "1",
        occurredAt: "2026-01-11T10:00:00.000Z",
      });
      const memoryIssue = await memory.commands.recordIssue(issue);
      const pgIssue = await pg.commands.recordIssue(issue);
      assert.deepEqual(stripRecordedAt(pgIssue), stripRecordedAt(memoryIssue));
      assert.deepEqual(pgIssue.record.cost, money("125.00"));
      const origin = await pg.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(origin.quantity, "16");
      assert.deepEqual(origin.value, money("2000.00"));

      assert.deepEqual(await snapshot(pg), await snapshot(memory));
      const pgMessages = await pgOutbox(app);
      assert.deepEqual(pgMessages, await memoryOutbox(memory));
      const transferMessage = pgMessages.find(
        (message) => message.topic === "valuation.cost-transferred-recorded",
      );
      assert.equal(transferMessage?.payloadVersion, 1);
      assert.equal(transferMessage?.payload.destinationMethod, "fifo");
    } finally {
      await db.close();
    }
  });
});

test("parity: FIFO to WA transfer preserves consumed chunks and exact cost", async () => {
  await withDatabase(async (_admin, app) => {
    const { memory, pg, db } = createPair(app);
    try {
      await seedFifoOrigin(memory);
      await seedFifoOrigin(pg);
      const dto = transferDto({
        referenceId: "transfer-fifo-wa",
        quantity: "12",
        occurredAt: "2026-01-10T10:00:00.000Z",
        idempotencyKey: "transfer-fifo-wa-key",
      });
      const memoryCreated = await memory.commands.recordTransfer(dto);
      const pgCreated = await pg.commands.recordTransfer(dto);
      assert.deepEqual(pgCreated, memoryCreated);
      assert.equal(pgCreated.status, "created");
      assert.equal(pgCreated.record.originMethod, "fifo");
      assert.equal(pgCreated.record.destinationMethod, "weighted-average");
      assert.deepEqual(pgCreated.record.cost, money("1300.00"));
      assert.equal(pgCreated.record.consumedLayers.length, 2);
      assert.equal(pgCreated.record.consumedLayers[0].quantity, "10");
      assert.deepEqual(pgCreated.record.consumedLayers[0].cost, money("1000.00"));
      assert.equal(pgCreated.record.consumedLayers[1].quantity, "2");
      assert.deepEqual(pgCreated.record.consumedLayers[1].cost, money("300.00"));

      const pgReplay = await pg.commands.recordTransfer(dto);
      const memoryReplay = await memory.commands.recordTransfer(dto);
      assert.deepEqual(pgReplay, memoryReplay);
      assert.equal(pgReplay.status, "alreadyRecorded");

      const origin = await pg.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      const destination = await pg.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-2",
      });
      assert.equal(origin.quantity, "8");
      assert.deepEqual(origin.value, money("1200.00"));
      assert.equal(destination.method, "weighted-average");
      assert.equal(destination.quantity, "12");
      assert.deepEqual(destination.value, money("1300.00"));

      const issue = issueDto({
        warehouseId: "warehouse-2",
        source: { kind: "movement", referenceId: "dest-sale-1" },
        quantity: "6",
        occurredAt: "2026-01-11T10:00:00.000Z",
      });
      const memoryIssue = await memory.commands.recordIssue(issue);
      const pgIssue = await pg.commands.recordIssue(issue);
      assert.deepEqual(stripRecordedAt(pgIssue), stripRecordedAt(memoryIssue));
      assert.deepEqual(pgIssue.record.cost, money("650.00"));

      assert.deepEqual(await snapshot(pg), await snapshot(memory));
      assert.deepEqual(await pgOutbox(app), await memoryOutbox(memory));
    } finally {
      await db.close();
    }
  });
});

test("parity: FIFO to FIFO transfer recreates destination layers and sequence exactly", async () => {
  await withDatabase(async (_admin, app) => {
    const { memory, pg, db } = createPair(app);
    try {
      await seedFifoOrigin(memory);
      await seedFifoOrigin(pg);
      for (const environment of [memory, pg]) {
        await environment.commands.setConfig({ method: "fifo", warehouseId: "warehouse-2" });
      }
      const dto = transferDto({
        referenceId: "transfer-fifo-fifo",
        quantity: "12",
        occurredAt: "2026-01-10T10:00:00.000Z",
      });
      const memoryCreated = await memory.commands.recordTransfer(dto);
      const pgCreated = await pg.commands.recordTransfer(dto);
      assert.deepEqual(pgCreated, memoryCreated);
      assert.equal(pgCreated.status, "created");
      assert.equal(pgCreated.record.originMethod, "fifo");
      assert.equal(pgCreated.record.destinationMethod, "fifo");
      assert.deepEqual(pgCreated.record.cost, money("1300.00"));

      const destinationLayers = await pg.queries.costLayers({
        articleId: "article-1",
        warehouseId: "warehouse-2",
      });
      assert.equal(destinationLayers.length, 2);
      assert.equal(destinationLayers[0].entryId, `${pgCreated.record.id}:0`);
      assert.equal(destinationLayers[0].quantity, "10");
      assert.equal(destinationLayers[0].remainingQuantity, "10");
      assert.deepEqual(destinationLayers[0].remainingCost, money("1000.00"));
      assert.equal(destinationLayers[0].sequence, 0);
      assert.equal(destinationLayers[1].entryId, `${pgCreated.record.id}:1`);
      assert.equal(destinationLayers[1].quantity, "2");
      assert.equal(destinationLayers[1].remainingQuantity, "2");
      assert.deepEqual(destinationLayers[1].remainingCost, money("300.00"));
      assert.equal(destinationLayers[1].sequence, 1);

      const originLayers = await pg.queries.costLayers({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(originLayers[0].remainingQuantity, "0");
      assert.equal(originLayers[1].remainingQuantity, "8");
      assert.deepEqual(originLayers[1].remainingCost, money("1200.00"));

      const issue = issueDto({
        warehouseId: "warehouse-2",
        source: { kind: "movement", referenceId: "dest-sale-1" },
        quantity: "8",
        occurredAt: "2026-01-11T10:00:00.000Z",
      });
      const memoryIssue = await memory.commands.recordIssue(issue);
      const pgIssue = await pg.commands.recordIssue(issue);
      assert.deepEqual(stripRecordedAt(pgIssue), stripRecordedAt(memoryIssue));
      assert.deepEqual(pgIssue.record.cost, money("800.00"));
      assert.deepEqual(await snapshot(pg), await snapshot(memory));
      assert.deepEqual(await pgOutbox(app), await memoryOutbox(memory));
    } finally {
      await db.close();
    }
  });
});

test("parity: FIFO transfer with repeating decimal preserves every minor unit", async () => {
  await withDatabase(async (_admin, app) => {
    const { memory, pg, db } = createPair(app);
    try {
      for (const environment of [memory, pg]) {
        await environment.commands.setCurrency(USD);
        await environment.commands.setConfig({ method: "fifo" });
        await environment.commands.recordEntry(
          entryDto({
            source: { kind: "purchase", referenceId: "odd-layer" },
            quantity: "3",
            documentMoney: money("100.00"),
            occurredAt: "2026-01-01T10:00:00.000Z",
          }),
        );
      }
      const dto = transferDto({
        referenceId: "odd-transfer",
        quantity: "2",
        occurredAt: "2026-01-10T10:00:00.000Z",
      });
      const memoryCreated = await memory.commands.recordTransfer(dto);
      const pgCreated = await pg.commands.recordTransfer(dto);
      assert.deepEqual(pgCreated, memoryCreated);
      const originLayers = await pg.queries.costLayers({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      const destinationLayers = await pg.queries.costLayers({
        articleId: "article-1",
        warehouseId: "warehouse-2",
      });
      assert.equal(
        BigInt(pgCreated.record.cost.minorUnits) + BigInt(originLayers[0].remainingCost.minorUnits),
        10000n,
      );
      assert.deepEqual(destinationLayers[0].remainingCost, pgCreated.record.cost);
      assert.deepEqual(await snapshot(pg), await snapshot(memory));
    } finally {
      await db.close();
    }
  });
});

test("parity: costTransfers filters, origin or destination matching, chronology and lastMovementAt match memory", async () => {
  await withDatabase(async (_admin, app) => {
    const { memory, pg, db } = createPair(app);
    try {
      for (const environment of [memory, pg]) {
        await seedWeightedStock(environment);
        await environment.commands.recordEntry(
          entryDto({
            articleId: "article-2",
            warehouseId: "warehouse-3",
            source: { kind: "purchase", referenceId: "article-2-entry" },
            quantity: "10",
            documentMoney: money("1000.00"),
            occurredAt: "2026-01-01T10:00:00.000Z",
          }),
        );
      }

      const transfers = [
        transferDto({
          referenceId: "transfer-1",
          quantity: "4",
          occurredAt: "2026-01-10T10:00:00.000Z",
        }),
        transferDto({
          referenceId: "transfer-2",
          originWarehouseId: "warehouse-2",
          destinationWarehouseId: "warehouse-1",
          quantity: "2",
          occurredAt: "2026-01-15T10:00:00.000Z",
        }),
        transferDto({
          articleId: "article-2",
          originWarehouseId: "warehouse-3",
          destinationWarehouseId: "warehouse-4",
          referenceId: "transfer-3",
          quantity: "1",
          occurredAt: "2026-01-12T10:00:00.000Z",
        }),
      ];
      const memoryRecords = [];
      const pgRecords = [];
      for (const dto of transfers) {
        const memoryResult = await memory.commands.recordTransfer(dto);
        const pgResult = await pg.commands.recordTransfer(dto);
        assert.deepEqual(stripRecordedAt(pgResult), stripRecordedAt(memoryResult));
        memoryRecords.push(memoryResult.record);
        pgRecords.push(pgResult.record);
      }

      const queries = [
        {},
        { articleId: "article-2" },
        { warehouseId: "warehouse-2" },
        { warehouseId: "warehouse-3" },
        {
          from: "2026-01-01T00:00:00.000Z",
          to: "2026-01-15T00:00:00.000Z",
        },
      ];
      for (const query of queries) {
        const memoryResult = await memory.queries.costTransfers(query);
        const pgResult = await pg.queries.costTransfers(query);
        assert.deepEqual(stripRecordedAt(pgResult), stripRecordedAt(memoryResult));
      }
      const all = await pg.queries.costTransfers({});
      assert.deepEqual(
        all.records.map((record) => record.id),
        [pgRecords[0].id, pgRecords[2].id, pgRecords[1].id],
      );
      const byWarehouse = await pg.queries.costTransfers({ warehouseId: "warehouse-2" });
      assert.equal(byWarehouse.records.length, 2);
      assert.deepEqual(
        byWarehouse.records.map((record) => record.id).toSorted(),
        [pgRecords[0].id, pgRecords[1].id].toSorted(),
      );
      const period = await pg.queries.costTransfers({
        from: "2026-01-01T00:00:00.000Z",
        to: "2026-01-15T00:00:00.000Z",
      });
      assert.deepEqual(
        period.records.map((record) => record.id),
        [pgRecords[0].id, pgRecords[2].id],
      );

      for (const [articleId, warehouseId, expected] of [
        ["article-1", "warehouse-1", "2026-01-15T10:00:00.000Z"],
        ["article-1", "warehouse-2", "2026-01-15T10:00:00.000Z"],
        ["article-2", "warehouse-3", "2026-01-12T10:00:00.000Z"],
        ["article-2", "warehouse-4", "2026-01-12T10:00:00.000Z"],
      ]) {
        const memoryLast = await memory.unitOfWork.run(memory.scope, (tx) =>
          tx.ledger.lastMovementAt(ArticleId.from(articleId), WarehouseId.from(warehouseId)),
        );
        const pgLast = await pg.unitOfWork.run(pg.scope, (tx) =>
          tx.ledger.lastMovementAt(ArticleId.from(articleId), WarehouseId.from(warehouseId)),
        );
        assert.equal(pgLast?.toISOString(), memoryLast?.toISOString());
        assert.equal(pgLast?.toISOString(), expected);
      }

      const retroOrigin = outflowDto({
        articleId: "article-1",
        warehouseId: "warehouse-1",
        referenceId: "loss-old-origin",
        occurredAt: "2026-01-14T10:00:00.000Z",
      });
      assert.deepEqual(
        await errorOutcome(() => pg.commands.recordLoss(retroOrigin)),
        await errorOutcome(() => memory.commands.recordLoss(retroOrigin)),
      );
      const retroDestination = entryDto({
        articleId: "article-1",
        warehouseId: "warehouse-2",
        source: { kind: "purchase", referenceId: "entry-old-destination" },
        occurredAt: "2026-01-14T10:00:00.000Z",
      });
      assert.deepEqual(
        await errorOutcome(() => pg.commands.recordEntry(retroDestination)),
        await errorOutcome(() => memory.commands.recordEntry(retroDestination)),
      );
      const retroTransfer = transferDto({
        referenceId: "transfer-retroactive",
        occurredAt: "2026-01-09T10:00:00.000Z",
      });
      const memoryRetroTransfer = await errorOutcome(() =>
        memory.commands.recordTransfer(retroTransfer),
      );
      const pgRetroTransfer = await errorOutcome(() => pg.commands.recordTransfer(retroTransfer));
      assert.deepEqual(pgRetroTransfer, memoryRetroTransfer);
      assert.equal(pgRetroTransfer.name, "RetroactiveMovementDateError");

      assert.deepEqual(await snapshot(pg), await snapshot(memory));
      assert.deepEqual(await pgOutbox(app), await memoryOutbox(memory));
      assert.equal(pgRecords.length, 3);
    } finally {
      await db.close();
    }
  });
});
