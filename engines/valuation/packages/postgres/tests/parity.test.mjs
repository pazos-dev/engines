import test from "node:test";
import assert from "node:assert/strict";

import { ClosedPeriod, ClosedPeriodId } from "@pazos-dev/valuation-core";

import { PgValuationDb } from "../dist/index.js";
import { withDatabase } from "./support/database.mjs";
import {
  ARS,
  USD,
  adjustmentDto,
  createMemoryEnvironment,
  createPgEnvironment,
  deterministicClock,
  deterministicIds,
  entryDto,
  exchangeRate,
  issueDto,
  listPgOutbox,
  money,
  seedWeightedStock,
} from "./support/environment.mjs";

function createPair(app) {
  const memory = createMemoryEnvironment({ companyId: "company-a" });
  const db = PgValuationDb.fromPool(app, {
    clock: deterministicClock(),
    idGenerator: deterministicIds(),
  });
  const pg = createPgEnvironment(db, { companyId: "company-a" });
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

async function memoryOutbox(environment) {
  return environment.store
    .listOutboxMessages(environment.scope)
    .map((message) => comparableOutbox(message));
}

async function pgOutbox(app, companyId = "company-a") {
  return (await listPgOutbox(app, companyId)).map((message) => comparableOutbox(message));
}

async function errorOutcome(action) {
  try {
    await action();
    return null;
  } catch (error) {
    return { name: error.name, code: error.code ?? null };
  }
}

async function snapshot(environment) {
  return {
    unitCost: await environment.queries.unitCost({
      articleId: "article-1",
      warehouseId: "warehouse-1",
    }),
    inventoryValue: await environment.queries.inventoryValue({}),
    costOfSales: await environment.queries.costOfSales({
      from: "2026-01-01T00:00:00.000Z",
      to: "2026-02-01T00:00:00.000Z",
    }),
    costLayers: await environment.queries.costLayers({
      articleId: "article-1",
      warehouseId: "warehouse-1",
    }),
    costAdjustments: await environment.queries.costAdjustments({}),
  };
}

test("parity: weighted average acceptance vector, issue, replay and outbox match the memory adapter", async () => {
  await withDatabase(async (admin, app) => {
    const { memory, pg, db } = createPair(app);
    try {
      for (const environment of [memory, pg]) {
        await seedWeightedStock(environment);
      }

      const memoryBefore = await snapshot(memory);
      const pgBefore = await snapshot(pg);
      assert.deepEqual(pgBefore, memoryBefore);
      assert.equal(pgBefore.unitCost.quantity, "20");
      assert.deepEqual(pgBefore.unitCost.value, money("2500.00"));
      assert.equal(pgBefore.unitCost.unitCost, "125.000000000000");

      const memoryIssue = await memory.commands.recordIssue(
        issueDto({ referenceId: "sale-outbox", quantity: "4" }),
      );
      const pgIssue = await pg.commands.recordIssue(
        issueDto({ referenceId: "sale-outbox", quantity: "4" }),
      );
      assert.deepEqual(pgIssue, memoryIssue);
      assert.equal(pgIssue.status, "created");
      assert.deepEqual(pgIssue.record.cost, money("500.00"));

      const memoryReplay = await memory.commands.recordIssue(
        issueDto({ referenceId: "sale-outbox", quantity: "4" }),
      );
      const pgReplay = await pg.commands.recordIssue(
        issueDto({ referenceId: "sale-outbox", quantity: "4" }),
      );
      assert.deepEqual(pgReplay, memoryReplay);
      assert.equal(pgReplay.status, "alreadyRecorded");
      assert.equal(pgReplay.record.id, pgIssue.record.id);

      const memoryAfter = await snapshot(memory);
      const pgAfter = await snapshot(pg);
      assert.deepEqual(pgAfter, memoryAfter);
      assert.equal(pgAfter.unitCost.quantity, "16");
      assert.deepEqual(pgAfter.unitCost.value, money("2000.00"));
      assert.equal(pgAfter.unitCost.unitCost, "125.000000000000");
      assert.equal(pgAfter.costOfSales.records.length, 1);
      assert.deepEqual(pgAfter.costOfSales.total, money("500.00"));

      const memoryMessages = await memoryOutbox(memory);
      const pgMessages = await pgOutbox(app);
      assert.equal(pgMessages.length, 1);
      assert.deepEqual(pgMessages, memoryMessages);
      const [message] = pgMessages;
      assert.equal(message.producer, "valuation");
      assert.equal(message.topic, "valuation.cost-of-sale-recorded");
      assert.equal(message.companyId, "company-a");
      assert.equal(message.payloadVersion, 1);
      assert.equal(message.payload.payloadVersion, 1);
      assert.equal(message.payload.costOfSaleRecordId, pgIssue.record.id);
      assert.deepEqual(message.payload.source, { kind: "movement", referenceId: "sale-outbox" });
      assert.deepEqual(message.payload.cost, money("500.00"));
      assert.equal(message.status, "pending");

      const stored = await admin.query(
        "select count(*)::int as count from valuation.outbox_delivery",
      );
      assert.equal(stored.rows[0].count, 0, "producer does not route deliveries by itself");
    } finally {
      await db.close();
    }
  });
});

test("parity: FIFO layers, consumption and exhausted layers match the memory adapter", async () => {
  await withDatabase(async (_admin, app) => {
    const { memory, pg, db } = createPair(app);
    try {
      for (const environment of [memory, pg]) {
        await environment.commands.setCurrency(USD);
        await environment.commands.setConfig({ method: "fifo" });
        await environment.commands.recordEntry(
          entryDto({
            source: { kind: "purchase", referenceId: "layer-1" },
            quantity: "10",
            documentMoney: money("1000.00"),
            occurredAt: "2026-01-01T10:00:00.000Z",
          }),
        );
        await environment.commands.recordEntry(
          entryDto({
            source: { kind: "purchase", referenceId: "layer-2" },
            quantity: "10",
            documentMoney: money("1500.00"),
            occurredAt: "2026-01-02T10:00:00.000Z",
          }),
        );
      }

      const memoryIssue = await memory.commands.recordIssue(
        issueDto({ referenceId: "sale-fifo", quantity: "12" }),
      );
      const pgIssue = await pg.commands.recordIssue(
        issueDto({ referenceId: "sale-fifo", quantity: "12" }),
      );
      assert.deepEqual(pgIssue, memoryIssue);
      assert.equal(pgIssue.status, "created");
      assert.deepEqual(pgIssue.record.cost, money("1300.00"));
      assert.equal(pgIssue.record.consumedLayers.length, 2);
      assert.deepEqual(pgIssue.record.consumedLayers[0].cost, money("1000.00"));
      assert.deepEqual(pgIssue.record.consumedLayers[1].cost, money("300.00"));

      assert.deepEqual(await snapshot(pg), await snapshot(memory));
      const layers = await pg.queries.costLayers({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(layers.length, 2);
      assert.equal(layers[0].remainingQuantity, "0");
      assert.deepEqual(layers[0].remainingCost, money("0.00"));
      assert.equal(layers[1].remainingQuantity, "8");
      assert.deepEqual(layers[1].remainingCost, money("1200.00"));
      assert.deepEqual(await listPgOutbox(app, "company-a"), await memoryOutbox(memory));
    } finally {
      await db.close();
    }
  });
});

test("parity: DV3 foreign currency conversion, DV2 chronology and DV4 closed period match", async () => {
  await withDatabase(async (_admin, app) => {
    const { memory, pg, db } = createPair(app);
    try {
      for (const environment of [memory, pg]) {
        await environment.commands.setCurrency(USD);
        await environment.commands.setConfig({ method: "weighted-average" });
      }

      const memoryEntry = await memory.commands.recordEntry(
        entryDto({
          source: { kind: "purchase", referenceId: "purchase-ars" },
          quantity: "10",
          documentMoney: money("100000.00", ARS),
          exchangeRate: exchangeRate("0.001", ARS, USD),
          occurredAt: "2026-01-10T10:00:00.000Z",
        }),
      );
      const pgEntry = await pg.commands.recordEntry(
        entryDto({
          source: { kind: "purchase", referenceId: "purchase-ars" },
          quantity: "10",
          documentMoney: money("100000.00", ARS),
          exchangeRate: exchangeRate("0.001", ARS, USD),
          occurredAt: "2026-01-10T10:00:00.000Z",
        }),
      );
      assert.deepEqual(pgEntry, memoryEntry);
      assert.equal(pgEntry.entry.unitCost, "10.000000000000");
      assert.deepEqual(pgEntry.entry.functionalMoney, money("100.00"));
      assert.equal(pgEntry.entry.exchangeRate.factor, "0.001");

      const memoryRetroError = await errorOutcome(() =>
        memory.commands.recordEntry(
          entryDto({
            source: { kind: "purchase", referenceId: "purchase-old" },
            occurredAt: "2026-01-10T09:59:59.999Z",
          }),
        ),
      );
      const pgRetroError = await errorOutcome(() =>
        pg.commands.recordEntry(
          entryDto({
            source: { kind: "purchase", referenceId: "purchase-old" },
            occurredAt: "2026-01-10T09:59:59.999Z",
          }),
        ),
      );
      assert.deepEqual(pgRetroError, memoryRetroError);
      assert.equal(pgRetroError.name, "RetroactiveMovementDateError");
      assert.equal(
        (
          await pg.queries.unitCost({
            articleId: "article-1",
            warehouseId: "warehouse-1",
          })
        ).quantity,
        "10",
      );

      for (const environment of [memory, pg]) {
        await environment.unitOfWork.run(environment.scope, (tx) =>
          tx.closedPeriods.save(
            ClosedPeriod.create({
              id: ClosedPeriodId.from("period-jan"),
              startsAt: "2026-01-01T00:00:00.000Z",
              endsAt: "2026-02-01T00:00:00.000Z",
              closedAt: "2026-02-02T00:00:00.000Z",
            }),
          ),
        );
      }
      const memoryClosedError = await errorOutcome(() =>
        memory.commands.recordAdjustment(
          adjustmentDto({ occurredAt: "2026-01-15T10:00:00.000Z", idempotencyKey: "closed-key" }),
        ),
      );
      const pgClosedError = await errorOutcome(() =>
        pg.commands.recordAdjustment(
          adjustmentDto({ occurredAt: "2026-01-15T10:00:00.000Z", idempotencyKey: "closed-key" }),
        ),
      );
      assert.deepEqual(pgClosedError, memoryClosedError);
      assert.equal(pgClosedError.name, "CostAdjustmentClosedPeriodError");

      const memoryOutside = await memory.commands.recordAdjustment(
        adjustmentDto({
          occurredAt: "2026-02-01T00:00:00.000Z",
          amount: money("50.00"),
          idempotencyKey: "outside-key",
        }),
      );
      const pgOutside = await pg.commands.recordAdjustment(
        adjustmentDto({
          occurredAt: "2026-02-01T00:00:00.000Z",
          amount: money("50.00"),
          idempotencyKey: "outside-key",
        }),
      );
      assert.deepEqual(pgOutside, memoryOutside);
      assert.deepEqual(await snapshot(pg), await snapshot(memory));
    } finally {
      await db.close();
    }
  });
});

test("parity: source and idempotency replays, conflicts and query ordering match", async () => {
  await withDatabase(async (_admin, app) => {
    const { memory, pg, db } = createPair(app);
    try {
      for (const environment of [memory, pg]) {
        await seedWeightedStock(environment);
      }

      const memoryEntry = await memory.commands.recordEntry(
        entryDto({
          source: { kind: "purchase", referenceId: "purchase-key" },
          quantity: "5",
          documentMoney: money("500.00"),
          occurredAt: "2026-01-03T10:00:00.000Z",
          idempotencyKey: "entry-key",
        }),
      );
      const pgEntry = await pg.commands.recordEntry(
        entryDto({
          source: { kind: "purchase", referenceId: "purchase-key" },
          quantity: "5",
          documentMoney: money("500.00"),
          occurredAt: "2026-01-03T10:00:00.000Z",
          idempotencyKey: "entry-key",
        }),
      );
      assert.deepEqual(pgEntry, memoryEntry);

      const memoryReplay = await memory.commands.recordEntry(
        entryDto({
          source: { kind: "purchase", referenceId: "purchase-key" },
          quantity: "5",
          documentMoney: money("500.00"),
          occurredAt: "2026-01-03T10:00:00.000Z",
          idempotencyKey: "entry-key",
        }),
      );
      const pgReplay = await pg.commands.recordEntry(
        entryDto({
          source: { kind: "purchase", referenceId: "purchase-key" },
          quantity: "5",
          documentMoney: money("500.00"),
          occurredAt: "2026-01-03T10:00:00.000Z",
          idempotencyKey: "entry-key",
        }),
      );
      assert.deepEqual(pgReplay, memoryReplay);
      assert.equal(pgReplay.status, "alreadyRecorded");

      for (const [environment, label] of [
        [memory, "memory"],
        [pg, "pg"],
      ]) {
        const sourceConflict = await errorOutcome(() =>
          environment.commands.recordEntry(
            entryDto({
              source: { kind: "purchase", referenceId: "purchase-key" },
              quantity: "6",
              documentMoney: money("600.00"),
              occurredAt: "2026-01-03T10:00:00.000Z",
            }),
          ),
        );
        assert.deepEqual(
          sourceConflict,
          { name: "SourceReferenceConflictError", code: null },
          `${label} source conflict`,
        );
        const keyConflict = await errorOutcome(() =>
          environment.commands.recordEntry(
            entryDto({
              source: { kind: "purchase", referenceId: "purchase-other" },
              quantity: "6",
              documentMoney: money("600.00"),
              occurredAt: "2026-01-03T10:00:00.000Z",
              idempotencyKey: "entry-key",
            }),
          ),
        );
        assert.deepEqual(
          keyConflict,
          { name: "IdempotencyKeyConflictError", code: "IDEMPOTENCY_KEY_CONFLICT" },
          `${label} idempotency conflict`,
        );
      }

      for (const environment of [memory, pg]) {
        await environment.commands.recordAdjustment(
          adjustmentDto({
            occurredAt: "2026-01-15T10:00:00.000Z",
            reason: "Freight correction",
            idempotencyKey: "adjust-1",
          }),
        );
        await environment.commands.recordAdjustment(
          adjustmentDto({
            occurredAt: "2026-01-10T10:00:00.000Z",
            amount: money("-25.00"),
            reason: "Discount adjustment",
            idempotencyKey: "adjust-2",
          }),
        );
      }

      assert.deepEqual(await snapshot(pg), await snapshot(memory));
      const adjustments = await pg.queries.costAdjustments({});
      assert.deepEqual(
        adjustments.map((adjustment) => adjustment.reason),
        ["Discount adjustment", "Freight correction"],
      );
      assert.equal((await pg.queries.inventoryValue({ articleId: "article-1" })).items.length, 1);
      assert.equal(
        (
          await pg.queries.costOfSales({
            from: "2026-01-01T00:00:00.000Z",
            to: "2026-01-02T00:00:00.000Z",
          })
        ).records.length,
        0,
      );
    } finally {
      await db.close();
    }
  });
});
