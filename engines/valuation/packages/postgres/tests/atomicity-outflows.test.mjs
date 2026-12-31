import test from "node:test";
import assert from "node:assert/strict";

import { PgValuationDb } from "../dist/index.js";
import { withCompanyClient, withDatabase } from "./support/database.mjs";
import {
  USD,
  createPgEnvironment,
  deterministicClock,
  deterministicIds,
  entryDto,
  money,
  outflowDto,
  seedWeightedStock,
  transferDto,
} from "./support/environment.mjs";

async function tableCount(app, table, companyId = "company-a") {
  return withCompanyClient(app, companyId, async (client) => {
    const result = await client.query(
      `select count(*)::int as count from valuation.${table} where company_id = $1`,
      [companyId],
    );
    return result.rows[0].count;
  });
}

async function seedFifo(app) {
  const db = PgValuationDb.fromPool(app, {
    clock: deterministicClock(),
    idGenerator: deterministicIds("seed"),
  });
  const environment = createPgEnvironment(db, { companyId: "company-a" });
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
  return { db, environment };
}

test("atomicity: failing outflow outbox write rolls back state, record and idempotency", async () => {
  await withDatabase(async (app) => {
    const { db: seedDb, environment: seedEnvironment } = await seedFifo(app);
    const outflowDb = PgValuationDb.fromPool(app, {
      clock: deterministicClock(),
      idGenerator: { newId: () => "loss-fail" },
    });
    const outflowEnvironment = createPgEnvironment(outflowDb, { companyId: "company-a" });
    try {
      const target = (
        await seedEnvironment.queries.costLayers({
          articleId: "article-1",
          warehouseId: "warehouse-1",
        })
      )[0].entryId;
      await withCompanyClient(app, "company-a", (client) =>
        client.query(
          `insert into valuation.outbox_message
             (company_id, producer, id, topic, aggregate_id, payload, idempotency_key, status)
           values ('company-a', 'valuation', 'cost-outflow:loss-fail',
                   'valuation.cost-loss-recorded', 'loss-fail', $1::jsonb,
                   'pre-seeded-loss-message', 'pending')`,
          [JSON.stringify({ payloadVersion: 1 })],
        ),
      );

      await assert.rejects(
        outflowEnvironment.commands.recordPurchaseReturn(
          outflowDto({
            referenceId: "purchase-return-rollback",
            quantity: "4",
            targetEntryId: target,
            occurredAt: "2026-01-10T10:00:00.000Z",
            idempotencyKey: "outflow-rollback-key",
          }),
        ),
        (error) => {
          assert.equal(error.name, "OutboxDuplicateMessageError");
          assert.equal(error.code, "OUTBOX_DUPLICATE_MESSAGE");
          return true;
        },
      );

      const layers = await outflowEnvironment.queries.costLayers({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(layers[0].remainingQuantity, "10");
      assert.deepEqual(layers[0].remainingCost, money("1000.00"));
      assert.equal(await tableCount(app, "cost_outflow_records"), 0);
      assert.equal(await tableCount(app, "cost_outflow_consumptions"), 0);
      assert.equal(await tableCount(app, "idempotency_keys"), 0);
      assert.equal(await tableCount(app, "outbox_message"), 1);
    } finally {
      await seedDb.close();
      await outflowDb.close();
    }
  });
});

test("atomicity: failing transfer outbox write rolls back both warehouse states, record and idempotency", async () => {
  await withDatabase(async (app) => {
    const seedDb = PgValuationDb.fromPool(app, {
      clock: deterministicClock(),
      idGenerator: deterministicIds("seed"),
    });
    const seedEnvironment = createPgEnvironment(seedDb, { companyId: "company-a" });
    await seedWeightedStock(seedEnvironment);

    const transferDb = PgValuationDb.fromPool(app, {
      clock: deterministicClock(),
      idGenerator: { newId: () => "transfer-fail" },
    });
    const transferEnvironment = createPgEnvironment(transferDb, { companyId: "company-a" });
    try {
      await withCompanyClient(app, "company-a", (client) =>
        client.query(
          `insert into valuation.outbox_message
             (company_id, producer, id, topic, aggregate_id, payload, idempotency_key, status)
           values ('company-a', 'valuation', 'cost-transfer:transfer-fail',
                   'valuation.cost-transferred-recorded', 'transfer-fail', $1::jsonb,
                   'pre-seeded-transfer-message', 'pending')`,
          [JSON.stringify({ payloadVersion: 1 })],
        ),
      );

      await assert.rejects(
        transferEnvironment.commands.recordTransfer(
          transferDto({
            referenceId: "transfer-rollback",
            quantity: "4",
            occurredAt: "2026-01-10T10:00:00.000Z",
            idempotencyKey: "transfer-rollback-key",
          }),
        ),
        (error) => {
          assert.equal(error.name, "OutboxDuplicateMessageError");
          assert.equal(error.code, "OUTBOX_DUPLICATE_MESSAGE");
          return true;
        },
      );

      const origin = await transferEnvironment.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(origin.quantity, "20");
      assert.deepEqual(origin.value, money("2500.00"));
      assert.equal(
        await transferEnvironment.queries.unitCost({
          articleId: "article-1",
          warehouseId: "warehouse-2",
        }),
        null,
      );
      assert.equal(await tableCount(app, "cost_transfer_records"), 0);
      assert.equal(await tableCount(app, "cost_transfer_consumptions"), 0);
      assert.equal(await tableCount(app, "idempotency_keys"), 0);
      assert.equal(await tableCount(app, "outbox_message"), 1);
    } finally {
      await seedDb.close();
      await transferDb.close();
    }
  });
});

test("atomicity: insufficient FIFO target leaves outflow rows and layers unchanged, then retries", async () => {
  await withDatabase(async (app) => {
    const { db, environment } = await seedFifo(app);
    try {
      const target = (
        await environment.queries.costLayers({
          articleId: "article-1",
          warehouseId: "warehouse-1",
        })
      )[0].entryId;
      const payload = outflowDto({
        referenceId: "purchase-return-too-much",
        quantity: "11",
        targetEntryId: target,
        occurredAt: "2026-01-10T10:00:00.000Z",
        idempotencyKey: "purchase-return-retry",
      });
      await assert.rejects(
        environment.commands.recordPurchaseReturn(payload),
        (error) => error.name === "InsufficientFifoEntryQuantityError",
      );
      const layers = await environment.queries.costLayers({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(layers[0].remainingQuantity, "10");
      assert.equal(layers[1].remainingQuantity, "10");
      assert.equal(await tableCount(app, "cost_outflow_records"), 0);
      assert.equal(await tableCount(app, "cost_outflow_consumptions"), 0);
      assert.equal(await tableCount(app, "idempotency_keys"), 0);
      assert.equal(await tableCount(app, "outbox_message"), 0);

      const retried = await environment.commands.recordPurchaseReturn({
        ...payload,
        quantity: "4",
      });
      assert.equal(retried.status, "created");
      assert.equal(await tableCount(app, "cost_outflow_records"), 1);
      assert.equal(await tableCount(app, "cost_outflow_consumptions"), 1);
      assert.equal(await tableCount(app, "outbox_message"), 1);
    } finally {
      await db.close();
    }
  });
});

test("atomicity: insufficient transfer stock leaves both states unchanged and releases the idempotency key", async () => {
  await withDatabase(async (app) => {
    const db = PgValuationDb.fromPool(app, {
      clock: deterministicClock(),
      idGenerator: deterministicIds("transfer"),
    });
    const environment = createPgEnvironment(db, { companyId: "company-a" });
    try {
      await seedWeightedStock(environment);
      const payload = transferDto({
        referenceId: "transfer-too-much",
        quantity: "25",
        occurredAt: "2026-01-10T10:00:00.000Z",
        idempotencyKey: "transfer-retry",
      });
      await assert.rejects(
        environment.commands.recordTransfer(payload),
        (error) => error.name === "InsufficientWeightedAverageQuantityError",
      );
      const origin = await environment.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(origin.quantity, "20");
      assert.deepEqual(origin.value, money("2500.00"));
      assert.equal(
        await environment.queries.unitCost({
          articleId: "article-1",
          warehouseId: "warehouse-2",
        }),
        null,
      );
      assert.equal(await tableCount(app, "cost_transfer_records"), 0);
      assert.equal(await tableCount(app, "cost_transfer_consumptions"), 0);
      assert.equal(await tableCount(app, "idempotency_keys"), 0);
      assert.equal(await tableCount(app, "outbox_message"), 0);

      const retried = await environment.commands.recordTransfer({ ...payload, quantity: "4" });
      assert.equal(retried.status, "created");
      assert.equal(await tableCount(app, "cost_transfer_records"), 1);
      assert.equal(await tableCount(app, "outbox_message"), 1);
    } finally {
      await db.close();
    }
  });
});
