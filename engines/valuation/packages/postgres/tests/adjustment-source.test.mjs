import test from "node:test";
import assert from "node:assert/strict";

import { PgValuationDb } from "../dist/index.js";
import { withCompanyClient, withDatabase } from "./support/database.mjs";
import {
  adjustmentDto,
  createPgEnvironment,
  deterministicClock,
  deterministicIds,
  money,
  seedWeightedStock,
} from "./support/environment.mjs";

async function deleteIdempotencyKeys(app, companyId) {
  return withCompanyClient(app, companyId, async (client) => {
    const result = await client.query(
      "delete from valuation.idempotency_keys where company_id = $1",
      [companyId],
    );
    return result.rowCount ?? 0;
  });
}

async function persistedAdjustments(app, companyId) {
  return withCompanyClient(app, companyId, async (client) => {
    const result = await client.query(
      `select id, source_kind, source_reference_id, amount_minor_units, reason
         from valuation.cost_adjustments
        where company_id = $1
        order by occurred_at asc, id collate "C" asc`,
      [companyId],
    );
    return result.rows;
  });
}

function createEnvironment(app, companyId = "company-a") {
  const db = PgValuationDb.fromPool(app, {
    clock: deterministicClock(),
    idGenerator: deterministicIds("adjustment"),
  });
  return { db, environment: createPgEnvironment(db, { companyId }) };
}

test("adjustment source: replay after idempotency purge returns the stored adjustment and keeps state", async () => {
  await withDatabase(async (app) => {
    const { db, environment } = createEnvironment(app);
    try {
      await seedWeightedStock(environment);
      const source = { kind: "manual", referenceId: "adjustment-durable-source" };
      const created = await environment.commands.recordAdjustment(
        adjustmentDto({
          source,
          amount: money("100.00"),
          reason: "Freight correction",
          occurredAt: "2026-01-15T10:00:00.000Z",
          idempotencyKey: "adjust-ttl-1",
        }),
      );
      assert.equal(created.status, "created");
      assert.deepEqual(created.adjustment.source, source);
      assert.equal(
        (await environment.queries.unitCost({ articleId: "article-1", warehouseId: "warehouse-1" }))
          .value.minorUnits,
        "260000",
      );

      const deleted = await deleteIdempotencyKeys(app, "company-a");
      assert.equal(deleted, 1);

      const replay = await environment.commands.recordAdjustment(
        adjustmentDto({
          source,
          amount: money("100.00"),
          reason: "Freight correction",
          occurredAt: "2026-01-15T10:00:00.000Z",
          idempotencyKey: "adjust-ttl-2",
        }),
      );
      assert.equal(replay.status, "alreadyRecorded");
      assert.equal(replay.adjustment.id, created.adjustment.id);
      assert.deepEqual(replay.adjustment.source, source);

      let rows = await persistedAdjustments(app, "company-a");
      assert.equal(rows.length, 1);
      assert.equal(rows[0].id, created.adjustment.id);
      assert.equal(rows[0].source_kind, "manual");
      assert.equal(rows[0].source_reference_id, source.referenceId);
      const current = await environment.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(current.value.minorUnits, "260000");
      assert.equal(current.unitCost, "130.000000000000");

      await assert.rejects(
        environment.commands.recordAdjustment(
          adjustmentDto({
            source,
            amount: money("90.00"),
            reason: "Freight correction",
            occurredAt: "2026-01-15T10:00:00.000Z",
            idempotencyKey: "adjust-conflict-1",
          }),
        ),
        (error) => error.name === "SourceReferenceConflictError",
      );
      rows = await persistedAdjustments(app, "company-a");
      assert.equal(rows.length, 1);
      assert.equal(rows[0].amount_minor_units, "10000");
      assert.equal(
        (await environment.queries.unitCost({ articleId: "article-1", warehouseId: "warehouse-1" }))
          .value.minorUnits,
        "260000",
      );
    } finally {
      await db.close();
    }
  });
});

test("adjustment source: concurrent same-source adjustments yield one row and one replay or conflict", async () => {
  await withDatabase(async (app) => {
    const { db, environment } = createEnvironment(app);
    try {
      await seedWeightedStock(environment);
      const source = { kind: "manual", referenceId: "adjustment-concurrent-source" };
      const results = await Promise.all([
        environment.commands.recordAdjustment(
          adjustmentDto({
            source,
            amount: money("100.00"),
            reason: "Concurrent freight",
            occurredAt: "2026-01-15T10:00:00.000Z",
            idempotencyKey: "adjust-concurrent-1",
          }),
        ),
        environment.commands.recordAdjustment(
          adjustmentDto({
            source,
            amount: money("100.00"),
            reason: "Concurrent freight",
            occurredAt: "2026-01-15T10:00:00.000Z",
            idempotencyKey: "adjust-concurrent-2",
          }),
        ),
      ]);
      assert.deepEqual(results.map((result) => result.status).toSorted(), [
        "alreadyRecorded",
        "created",
      ]);
      assert.equal(results[0].adjustment.id, results[1].adjustment.id);
      assert.equal((await persistedAdjustments(app, "company-a")).length, 1);
      assert.equal(
        (await environment.queries.unitCost({ articleId: "article-1", warehouseId: "warehouse-1" }))
          .value.minorUnits,
        "260000",
      );

      const conflictingSource = { kind: "manual", referenceId: "adjustment-conflict-race" };
      const conflicting = await Promise.allSettled([
        environment.commands.recordAdjustment(
          adjustmentDto({
            source: conflictingSource,
            amount: money("100.00"),
            reason: "Conflicting concurrent freight",
            occurredAt: "2026-01-16T10:00:00.000Z",
            idempotencyKey: "adjust-conflict-race-1",
          }),
        ),
        environment.commands.recordAdjustment(
          adjustmentDto({
            source: conflictingSource,
            amount: money("90.00"),
            reason: "Conflicting concurrent freight",
            occurredAt: "2026-01-16T10:00:00.000Z",
            idempotencyKey: "adjust-conflict-race-2",
          }),
        ),
      ]);
      const fulfilled = conflicting.filter((result) => result.status === "fulfilled");
      const rejected = conflicting.filter((result) => result.status === "rejected");
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.equal(rejected[0].reason.name, "SourceReferenceConflictError");
      const winner = fulfilled[0].value.adjustment;
      const rows = await persistedAdjustments(app, "company-a");
      assert.equal(rows.length, 2);
      const winnerRow = rows.find(
        (row) => row.source_reference_id === conflictingSource.referenceId,
      );
      assert.equal(winnerRow.id, winner.id);
      assert.equal(winnerRow.amount_minor_units, winner.amount.minorUnits);
      const current = await environment.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(
        current.value.minorUnits,
        (260000n + BigInt(winner.amount.minorUnits)).toString(),
      );
    } finally {
      await db.close();
    }
  });
});
