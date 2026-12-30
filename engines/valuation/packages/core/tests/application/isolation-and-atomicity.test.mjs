import test from "node:test";
import assert from "node:assert/strict";
import {
  ClosedPeriod,
  ClosedPeriodId,
  CostMethodConfig,
  CostMethodConfigId,
} from "../../dist/index.js";
import {
  adjustmentDto,
  assertMoney,
  configure,
  createEnvironment,
  entryDto,
  issueDto,
  moneyDto,
  seedWeightedStock,
  USD,
} from "./support.mjs";

test("different company scopes cannot see each other's config, state, records or outbox", async () => {
  const companyA = createEnvironment({ companyId: "company-a" });
  const companyB = createEnvironment({ companyId: "company-b" });
  await configure(companyA, { method: "weighted-average" });
  await configure(companyB, { method: "fifo" });

  await companyA.commands.recordEntry(
    entryDto({ source: { kind: "purchase", referenceId: "purchase-shared" } }),
  );
  await companyA.commands.recordIssue(
    issueDto({ source: { kind: "movement", referenceId: "sale-shared" }, quantity: "4" }),
  );

  assert.equal(
    await companyB.queries.unitCost({ articleId: "article-1", warehouseId: "warehouse-1" }),
    null,
  );
  assert.equal((await companyB.queries.inventoryValue({})).items.length, 0);
  assert.equal(
    (
      await companyB.queries.costOfSales({
        from: "2026-01-01T00:00:00.000Z",
        to: "2026-12-31T00:00:00.000Z",
      })
    ).records.length,
    0,
  );
  assert.equal(companyB.store.listOutboxMessages(companyB.scope).length, 0);

  // La misma referencia de origen y la misma clave idempotente son independientes por empresa.
  const bEntry = await companyB.commands.recordEntry(
    entryDto({
      source: { kind: "purchase", referenceId: "purchase-shared" },
      idempotencyKey: "shared-key",
    }),
  );
  assert.equal(bEntry.status, "created");
  const bIssue = await companyB.commands.recordIssue(
    issueDto({
      source: { kind: "movement", referenceId: "sale-shared" },
      quantity: "4",
      idempotencyKey: "shared-issue-key",
    }),
  );
  assert.equal(bIssue.status, "created");
  assert.equal(bIssue.record.method, "fifo");
  assert.equal(companyA.store.listOutboxMessages(companyA.scope).length, 1);
  assert.equal(companyB.store.listOutboxMessages(companyB.scope).length, 1);
  assert.equal(companyA.store.listOutboxMessages(companyA.scope)[0].companyId, "company-a");
  assert.equal(companyB.store.listOutboxMessages(companyB.scope)[0].companyId, "company-b");
});

test("closed periods are isolated per company", async () => {
  const companyA = createEnvironment({ companyId: "company-a" });
  const companyB = createEnvironment({ companyId: "company-b" });
  await seedWeightedStock(companyA);
  await seedWeightedStock(companyB);
  await companyA.unitOfWork.run(companyA.scope, (tx) =>
    tx.closedPeriods.save(
      ClosedPeriod.create({
        id: ClosedPeriodId.from("period-a"),
        startsAt: "2026-01-01T00:00:00.000Z",
        endsAt: "2026-02-01T00:00:00.000Z",
        closedAt: "2026-02-02T00:00:00.000Z",
      }),
    ),
  );

  await assert.rejects(
    companyA.commands.recordAdjustment(
      adjustmentDto({ occurredAt: "2026-01-15T10:00:00.000Z", idempotencyKey: "a-key" }),
    ),
    (error) => error instanceof Error && error.name === "CostAdjustmentClosedPeriodError",
  );
  const inB = await companyB.commands.recordAdjustment(
    adjustmentDto({ occurredAt: "2026-01-15T10:00:00.000Z", idempotencyKey: "a-key" }),
  );
  assert.equal(inB.status, "created");
});

test("a failing unit of work rolls back every store and leaves state unchanged", async () => {
  const environment = createEnvironment();
  await configure(environment, { method: "weighted-average" });
  await environment.commands.setCurrency(USD);
  const beforeConfigs = await environment.unitOfWork.run(environment.scope, (tx) =>
    tx.methodConfigs.list(),
  );

  await assert.rejects(
    environment.unitOfWork.run(environment.scope, async (tx) => {
      const config = CostMethodConfig.create({
        id: CostMethodConfigId.from("rolled-back-config"),
        method: "fifo",
        warehouseId: undefined,
        recordedAt: tx.clock.now(),
      });
      await tx.methodConfigs.save(config);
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
        companyId: environment.scope.companyId,
        aggregateId: "aggregate-1",
        idempotencyKey: "rolled-back-fact",
        payloadVersion: 1,
        payload: { payloadVersion: 1 },
      });
      throw new Error("rollback");
    }),
    /rollback/,
  );

  const afterConfigs = await environment.unitOfWork.run(environment.scope, (tx) =>
    tx.methodConfigs.list(),
  );
  assert.equal(afterConfigs.length, beforeConfigs.length);
  const periods = await environment.unitOfWork.run(environment.scope, (tx) =>
    tx.closedPeriods.list(),
  );
  assert.equal(periods.length, 0);
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 0);

  // La clave reclamada desaparecio con el rollback y puede volver a reclamarse.
  const reclaimed = await environment.unitOfWork.run(environment.scope, (tx) =>
    tx.idempotency.claim({
      scope: "costing",
      operation: "rollback-test",
      key: "rollback-key",
      fingerprint: "fingerprint",
    }),
  );
  assert.equal(reclaimed.status, "acquired");
});

test("concurrent runs on the same store are serialized and keep one source effect", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);
  const dto = entryDto({
    source: { kind: "purchase", referenceId: "purchase-concurrent" },
    quantity: "5",
    documentMoney: moneyDto("500.00"),
    occurredAt: "2026-01-03T10:00:00.000Z",
  });

  const results = await Promise.all([
    environment.commands.recordEntry(dto),
    environment.commands.recordEntry(dto),
  ]);
  assert.deepEqual(results.map((result) => result.status).toSorted(), [
    "alreadyRecorded",
    "created",
  ]);
  assert.equal(results[0].entry.id, results[1].entry.id);
  const current = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(current.quantity, "25");
  assertMoney(current.value, "3000.00");
});
