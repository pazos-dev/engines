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
  issueDto,
  listPgOutbox,
  money,
  seedWeightedStock,
} from "./support/environment.mjs";

function createEnvironment(app, prefix = "id") {
  const db = PgValuationDb.fromPool(app, {
    clock: deterministicClock(),
    idGenerator: deterministicIds(prefix),
  });
  return { db, environment: createPgEnvironment(db, { companyId: "company-a" }) };
}

async function countRows(app, companyId, table) {
  return withCompanyClient(app, companyId, async (client) => {
    const result = await client.query(
      `select count(*)::int as count from valuation.${table} where company_id = $1`,
      [companyId],
    );
    return result.rows[0].count;
  });
}

test("concurrency: two simultaneous entries for the same article persist with consistent chronology", async () => {
  await withDatabase(async (admin, app) => {
    const { db, environment } = createEnvironment(app);
    try {
      await environment.commands.setCurrency(USD);
      await environment.commands.setConfig({ method: "weighted-average" });

      const results = await Promise.all([
        environment.commands.recordEntry(
          entryDto({
            source: { kind: "purchase", referenceId: "purchase-a" },
            quantity: "10",
            documentMoney: money("1000.00"),
            occurredAt: "2026-01-01T10:00:00.000Z",
          }),
        ),
        environment.commands.recordEntry(
          entryDto({
            source: { kind: "purchase", referenceId: "purchase-b" },
            quantity: "10",
            documentMoney: money("1500.00"),
            occurredAt: "2026-01-01T10:00:00.000Z",
          }),
        ),
      ]);
      assert.deepEqual(
        results.map((result) => result.status),
        ["created", "created"],
      );
      assert.notEqual(results[0].entry.id, results[1].entry.id);

      const current = await environment.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(current.quantity, "20");
      assert.deepEqual(current.value, money("2500.00"));
      assert.equal(current.unitCost, "125.000000000000");
      assert.equal(await countRows(app, "company-a", "cost_entries"), 2);
      const latest = await admin.query(
        `select max(occurred_at) as latest from valuation.cost_entries where company_id = 'company-a'`,
      );
      assert.equal(latest.rows[0].latest.toISOString(), "2026-01-01T10:00:00.000Z");
    } finally {
      await db.close();
    }
  });
});

test("concurrency: two issues for the last remaining units have one winner and never go negative", async () => {
  await withDatabase(async (admin, app) => {
    const { db, environment } = createEnvironment(app);
    try {
      await environment.commands.setCurrency(USD);
      await environment.commands.setConfig({ method: "weighted-average" });
      await environment.commands.recordEntry(
        entryDto({
          source: { kind: "purchase", referenceId: "purchase-last" },
          quantity: "10",
          documentMoney: money("1000.00"),
          occurredAt: "2026-01-01T10:00:00.000Z",
        }),
      );

      const settled = await Promise.allSettled([
        environment.commands.recordIssue(
          issueDto({
            source: { kind: "movement", referenceId: "sale-a" },
            quantity: "7",
            occurredAt: "2026-01-05T10:00:00.000Z",
          }),
        ),
        environment.commands.recordIssue(
          issueDto({
            source: { kind: "movement", referenceId: "sale-b" },
            quantity: "7",
            occurredAt: "2026-01-05T10:00:00.000Z",
          }),
        ),
      ]);
      const fulfilled = settled.filter((result) => result.status === "fulfilled");
      const rejected = settled.filter((result) => result.status === "rejected");
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.equal(fulfilled[0].value.status, "created");
      assert.equal(rejected[0].reason.name, "InsufficientWeightedAverageQuantityError");

      const current = await environment.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(current.quantity, "3");
      assert.deepEqual(current.value, money("300.00"));
      assert.equal(await countRows(app, "company-a", "cost_of_sale_records"), 1);
      assert.equal((await listPgOutbox(app, "company-a")).length, 1);
      const stored = await admin.query(
        "select count(*)::int as count from valuation.cost_of_sale_records",
      );
      assert.equal(stored.rows[0].count, 1);
    } finally {
      await db.close();
    }
  });
});

test("concurrency: duplicate source entries and issues produce one effect and one outbox row", async () => {
  await withDatabase(async (_admin, app) => {
    const { db, environment } = createEnvironment(app);
    try {
      await seedWeightedStock(environment);

      const entryPayload = entryDto({
        source: { kind: "purchase", referenceId: "purchase-dup-concurrent" },
        quantity: "5",
        documentMoney: money("500.00"),
        occurredAt: "2026-01-03T10:00:00.000Z",
      });
      const entries = await Promise.all([
        environment.commands.recordEntry(entryPayload),
        environment.commands.recordEntry(entryPayload),
      ]);
      assert.deepEqual(entries.map((result) => result.status).toSorted(), [
        "alreadyRecorded",
        "created",
      ]);
      assert.equal(entries[0].entry.id, entries[1].entry.id);

      const issuePayload = issueDto({
        source: { kind: "movement", referenceId: "sale-dup-concurrent" },
        quantity: "4",
        occurredAt: "2026-01-05T10:00:00.000Z",
      });
      const issues = await Promise.all([
        environment.commands.recordIssue(issuePayload),
        environment.commands.recordIssue(issuePayload),
      ]);
      assert.deepEqual(issues.map((result) => result.status).toSorted(), [
        "alreadyRecorded",
        "created",
      ]);
      assert.equal(issues[0].record.id, issues[1].record.id);

      const current = await environment.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(current.quantity, "21");
      assert.deepEqual(current.value, money("2520.00"));
      assert.equal(await countRows(app, "company-a", "cost_entries"), 3);
      assert.equal(await countRows(app, "company-a", "cost_of_sale_records"), 1);
      assert.equal((await listPgOutbox(app, "company-a")).length, 1);
    } finally {
      await db.close();
    }
  });
});

test("concurrency: same idempotency key replays on equal payload and conflicts on a different payload", async () => {
  await withDatabase(async (app) => {
    const { db, environment } = createEnvironment(app);
    try {
      await seedWeightedStock(environment);

      const issuePayload = issueDto({
        source: { kind: "movement", referenceId: "sale-key-concurrent" },
        quantity: "4",
        occurredAt: "2026-01-05T10:00:00.000Z",
        idempotencyKey: "issue-key-concurrent",
      });
      const replay = await Promise.all([
        environment.commands.recordIssue(issuePayload),
        environment.commands.recordIssue(issuePayload),
      ]);
      assert.deepEqual(replay.map((result) => result.status).toSorted(), [
        "alreadyRecorded",
        "created",
      ]);
      assert.equal(replay[0].record.id, replay[1].record.id);
      assert.equal((await listPgOutbox(app, "company-a")).length, 1);

      const conflicting = await Promise.allSettled([
        environment.commands.recordEntry(
          entryDto({
            source: { kind: "purchase", referenceId: "purchase-key-a" },
            quantity: "10",
            documentMoney: money("1000.00"),
            occurredAt: "2026-01-06T10:00:00.000Z",
            idempotencyKey: "entry-key-concurrent",
          }),
        ),
        environment.commands.recordEntry(
          entryDto({
            source: { kind: "purchase", referenceId: "purchase-key-b" },
            quantity: "11",
            documentMoney: money("1100.00"),
            occurredAt: "2026-01-06T10:00:00.000Z",
            idempotencyKey: "entry-key-concurrent",
          }),
        ),
      ]);
      const fulfilled = conflicting.filter((result) => result.status === "fulfilled");
      const rejected = conflicting.filter((result) => result.status === "rejected");
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.equal(rejected[0].reason.name, "IdempotencyKeyConflictError");
      assert.equal(rejected[0].reason.code, "IDEMPOTENCY_KEY_CONFLICT");

      const current = await environment.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(current.quantity, fulfilled[0].value.entry.quantity === "10" ? "26" : "27");
    } finally {
      await db.close();
    }
  });
});
