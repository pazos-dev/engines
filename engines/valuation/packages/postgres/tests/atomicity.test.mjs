import test from "node:test";
import assert from "node:assert/strict";

import {
  ClosedPeriod,
  ClosedPeriodId,
  CostMethodConfig,
  CostMethodConfigId,
} from "@pazos-dev/valuation-core";

import { PgValuationDb } from "../dist/index.js";
import { withCompanyClient, withDatabase } from "./support/database.mjs";
import {
  USD,
  createPgEnvironment,
  deterministicClock,
  deterministicIds,
  entryDto,
  issueDto,
  money,
  seedWeightedStock,
} from "./support/environment.mjs";

async function tableCount(app, companyId, table) {
  return withCompanyClient(app, companyId, async (client) => {
    const result = await client.query(
      `select count(*)::int as count from valuation.${table} where company_id = $1`,
      [companyId],
    );
    return result.rows[0].count;
  });
}

test("atomicity: a failing unit of work leaves no config, period, idempotency, outbox or business rows", async () => {
  await withDatabase(async (app) => {
    const db = PgValuationDb.fromPool(app, {
      clock: deterministicClock(),
      idGenerator: deterministicIds(),
    });
    const environment = createPgEnvironment(db, { companyId: "company-a" });
    try {
      await assert.rejects(
        db.unitOfWork.run(environment.scope, async (tx) => {
          await tx.methodConfigs.save(
            CostMethodConfig.create({
              id: CostMethodConfigId.from("rolled-back-config"),
              method: "fifo",
              recordedAt: tx.clock.now(),
            }),
          );
          await tx.closedPeriods.save(
            ClosedPeriod.create({
              id: ClosedPeriodId.from("rolled-back-period"),
              startsAt: "2026-01-01T00:00:00.000Z",
              endsAt: "2026-02-01T00:00:00.000Z",
              closedAt: "2026-02-02T00:00:00.000Z",
            }),
          );
          const claimed = await tx.idempotency.claim({
            scope: "costing",
            operation: "rollback-test",
            key: "rollback-key",
            fingerprint: "fingerprint",
          });
          assert.equal(claimed.status, "acquired");
          await tx.outbox.enqueue({
            producer: "valuation",
            messageId: "rolled-back-message",
            topic: "valuation.cost-of-sale-recorded",
            companyId: "company-a",
            aggregateId: "aggregate-1",
            idempotencyKey: "rolled-back-fact",
            payloadVersion: 1,
            payload: { payloadVersion: 1 },
          });
          throw new Error("rollback");
        }),
        /rollback/,
      );

      for (const table of [
        "method_configs",
        "closed_periods",
        "idempotency_keys",
        "outbox_message",
        "cost_entries",
        "cost_of_sale_records",
      ]) {
        assert.equal(await tableCount(app, "company-a", table), 0, `${table} rolled back`);
      }

      const reclaimed = await db.unitOfWork.run(environment.scope, (tx) =>
        tx.idempotency.claim({
          scope: "costing",
          operation: "rollback-test",
          key: "rollback-key",
          fingerprint: "fingerprint",
        }),
      );
      assert.equal(reclaimed.status, "acquired");
    } finally {
      await db.close();
    }
  });
});

test("atomicity: an outbox write failure rolls back the whole issue", async () => {
  await withDatabase(async (app) => {
    const seedDb = PgValuationDb.fromPool(app, {
      clock: deterministicClock(),
      idGenerator: deterministicIds("seed"),
    });
    const seedEnvironment = createPgEnvironment(seedDb, { companyId: "company-a" });
    await seedWeightedStock(seedEnvironment);

    const issueDb = PgValuationDb.fromPool(app, {
      clock: deterministicClock(),
      idGenerator: { newId: () => "issue-fail" },
    });
    const issueEnvironment = createPgEnvironment(issueDb, { companyId: "company-a" });
    try {
      await withCompanyClient(app, "company-a", (client) =>
        client.query(
          `insert into valuation.outbox_message
             (company_id, producer, id, topic, aggregate_id, payload, idempotency_key, status)
           values ('company-a', 'valuation', 'cost-of-sale:issue-fail',
                   'valuation.cost-of-sale-recorded', 'issue-fail', $1::jsonb,
                   'pre-seeded-message', 'pending')`,
          [JSON.stringify({ payloadVersion: 1 })],
        ),
      );

      await assert.rejects(
        issueEnvironment.commands.recordIssue(
          issueDto({
            source: { kind: "movement", referenceId: "sale-rollback" },
            quantity: "4",
            occurredAt: "2026-01-05T10:00:00.000Z",
            idempotencyKey: "issue-rollback-key",
          }),
        ),
        (error) => {
          assert.equal(error.name, "OutboxDuplicateMessageError");
          assert.equal(error.code, "OUTBOX_DUPLICATE_MESSAGE");
          return true;
        },
      );

      const current = await issueEnvironment.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(current.quantity, "20");
      assert.deepEqual(current.value, money("2500.00"));
      assert.equal(await tableCount(app, "company-a", "cost_of_sale_records"), 0);
      assert.equal(await tableCount(app, "company-a", "idempotency_keys"), 0);
      assert.equal(await tableCount(app, "company-a", "outbox_message"), 1);
    } finally {
      await seedDb.close();
      await issueDb.close();
    }
  });
});

test("atomicity: an issue rejected for insufficient stock leaves no cost of sale or idempotency record", async () => {
  await withDatabase(async (app) => {
    const db = PgValuationDb.fromPool(app, {
      clock: deterministicClock(),
      idGenerator: deterministicIds(),
    });
    const environment = createPgEnvironment(db, { companyId: "company-a" });
    try {
      await seedWeightedStock(environment);

      await assert.rejects(
        environment.commands.recordIssue(
          issueDto({
            source: { kind: "movement", referenceId: "sale-too-much" },
            quantity: "20.01",
            occurredAt: "2026-01-05T10:00:00.000Z",
            idempotencyKey: "retry-key",
          }),
        ),
        (error) => error.name === "InsufficientWeightedAverageQuantityError",
      );
      const current = await environment.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(current.quantity, "20");
      assert.deepEqual(current.value, money("2500.00"));
      assert.equal(await tableCount(app, "company-a", "cost_of_sale_records"), 0);
      assert.equal(await tableCount(app, "company-a", "idempotency_keys"), 0);

      const retried = await environment.commands.recordIssue(
        issueDto({
          source: { kind: "movement", referenceId: "sale-too-much" },
          quantity: "4",
          occurredAt: "2026-01-05T10:00:00.000Z",
          idempotencyKey: "retry-key",
        }),
      );
      assert.equal(retried.status, "created");
    } finally {
      await db.close();
    }
  });
});

test("atomicity: entry validation failure leaves no partial configuration state", async () => {
  await withDatabase(async (app) => {
    const db = PgValuationDb.fromPool(app, {
      clock: deterministicClock(),
      idGenerator: deterministicIds(),
    });
    const environment = createPgEnvironment(db, { companyId: "company-a" });
    try {
      await environment.commands.setCurrency(USD);
      await environment.commands.setConfig({ method: "weighted-average" });
      await assert.rejects(
        environment.commands.recordEntry(
          entryDto({
            source: { kind: "purchase", referenceId: "purchase-bad" },
            quantity: "0",
          }),
        ),
        (error) => error.name === "NonPositiveQuantityError",
      );
      assert.equal(await tableCount(app, "company-a", "cost_entries"), 0);
      assert.equal(await tableCount(app, "company-a", "weighted_average_states"), 0);
    } finally {
      await db.close();
    }
  });
});
