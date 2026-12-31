import test from "node:test";
import assert from "node:assert/strict";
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
} from "./support.mjs";

test("recordIssue computes cost of sale 500 for 4 units and leaves value 2000 (weighted average)", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);

  const result = await environment.commands.recordIssue(issueDto({ quantity: "4" }));
  assert.equal(result.status, "created");
  assert.equal(result.record.method, "weighted-average");
  assert.equal(result.record.quantity, "4");
  assertMoney(result.record.cost, "500.00");
  assert.deepEqual(result.record.consumedLayers, []);

  const current = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(current.quantity, "16");
  assertMoney(current.value, "2000.00");
  assert.equal(current.unitCost, "125.000000000000");
});

test("FIFO receives layers and issues across layers through commands", async () => {
  const environment = createEnvironment();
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

  const issued = await environment.commands.recordIssue(issueDto({ quantity: "12" }));
  assert.equal(issued.status, "created");
  assert.equal(issued.record.method, "fifo");
  assertMoney(issued.record.cost, "1300.00");
  assert.equal(issued.record.consumedLayers.length, 2);
  assert.equal(issued.record.consumedLayers[0].quantity, "10");
  assertMoney(issued.record.consumedLayers[0].cost, "1000.00");
  assert.equal(issued.record.consumedLayers[1].quantity, "2");
  assertMoney(issued.record.consumedLayers[1].cost, "300.00");

  const current = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(current.quantity, "8");
  assertMoney(current.value, "1200.00");
  assert.equal(current.unitCost, "150.000000000000");
  const layers = await environment.queries.costLayers({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(layers.length, 2);
  assert.equal(layers[0].remainingQuantity, "0");
  assert.equal(layers[1].remainingQuantity, "8");
  assertMoney(layers[1].remainingCost, "1200.00");
});

test("recordIssue replay by source does not consume stock again or emit a second outbox message", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);
  const dto = issueDto({ referenceId: "sale-dup", quantity: "4" });

  const first = await environment.commands.recordIssue(dto);
  const replay = await environment.commands.recordIssue(dto);
  assert.equal(first.status, "created");
  assert.equal(replay.status, "alreadyRecorded");
  assert.equal(replay.record.id, first.record.id);

  const current = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(current.quantity, "16");
  assertMoney(current.value, "2000.00");
  const outbox = environment.store.listOutboxMessages(environment.scope);
  assert.equal(outbox.length, 1);
});

test("recordIssue emits one versioned valuation.cost-of-sale-recorded outbox message (DV5)", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);
  const created = await environment.commands.recordIssue(
    issueDto({ referenceId: "sale-outbox", quantity: "4", idempotencyKey: "issue-key-1" }),
  );

  const outbox = environment.store.listOutboxMessages(environment.scope);
  assert.equal(outbox.length, 1);
  const [message] = outbox;
  assert.equal(message.producer, "valuation");
  assert.equal(message.topic, "valuation.cost-of-sale-recorded");
  assert.equal(message.companyId, environment.scope.companyId);
  assert.equal(message.aggregateId, created.record.id);
  assert.equal(message.payloadVersion, 1);
  assert.equal(message.payload.payloadVersion, 1);
  assert.equal(message.payload.costOfSaleRecordId, created.record.id);
  assert.equal(message.payload.articleId, "article-1");
  assert.equal(message.payload.warehouseId, "warehouse-1");
  assert.deepEqual(message.payload.source, { kind: "movement", referenceId: "sale-outbox" });
  assert.equal(message.payload.quantity, "4");
  assert.deepEqual(message.payload.cost, moneyDto("500.00"));
  assert.equal(message.payload.method, "weighted-average");
  assert.equal(message.payload.occurredAt, "2026-01-05T10:00:00.000Z");

  const replay = await environment.commands.recordIssue(
    issueDto({ referenceId: "sale-outbox", quantity: "4", idempotencyKey: "issue-key-1" }),
  );
  assert.equal(replay.status, "alreadyRecorded");
  assert.equal(replay.record.id, created.record.id);
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 1);
});

test("recordIssue rejects the same source with a different payload and keeps stock untouched", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);
  const dto = issueDto({ referenceId: "sale-conflict", quantity: "4" });
  await environment.commands.recordIssue(dto);

  await assert.rejects(environment.commands.recordIssue({ ...dto, quantity: "5" }), (error) =>
    assertApplicationError(error, "SourceReferenceConflictError"),
  );
  const current = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(current.quantity, "16");
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 1);
});

test("recordIssue idempotency key replays and conflicts on different payload", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);
  const dto = issueDto({ referenceId: "sale-key", quantity: "4", idempotencyKey: "issue-key-2" });

  const first = await environment.commands.recordIssue(dto);
  const replay = await environment.commands.recordIssue(dto);
  assert.equal(first.status, "created");
  assert.equal(replay.status, "alreadyRecorded");
  assert.equal(replay.record.id, first.record.id);
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 1);

  await assert.rejects(environment.commands.recordIssue({ ...dto, quantity: "5" }), (error) =>
    assertApplicationError(error, "IdempotencyKeyConflictError", "IDEMPOTENCY_KEY_CONFLICT"),
  );
  assert.equal(
    (await environment.queries.unitCost({ articleId: "article-1", warehouseId: "warehouse-1" }))
      .quantity,
    "16",
  );
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 1);
});

test("recordIssue rejects insufficient stock and leaves state, outbox and idempotency key unchanged", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);

  await assert.rejects(
    environment.commands.recordIssue(
      issueDto({ referenceId: "sale-too-much", quantity: "20.01", idempotencyKey: "retry-key" }),
    ),
    (error) => assertDomainError(error, "InsufficientWeightedAverageQuantityError"),
  );
  const current = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(current.quantity, "20");
  assertMoney(current.value, "2500.00");
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 0);

  // La clave no queda registrada tras el rollback: el reintento corregido ejecuta.
  const retried = await environment.commands.recordIssue(
    issueDto({ referenceId: "sale-too-much", quantity: "4", idempotencyKey: "retry-key" }),
  );
  assert.equal(retried.status, "created");
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 1);
});

test("recordIssue rejects a missing state and retroactive dates (DV2)", async () => {
  const environment = createEnvironment();
  await configure(environment, { method: "weighted-average" });

  await assert.rejects(
    environment.commands.recordIssue(issueDto({ referenceId: "sale-missing" })),
    (error) => assertApplicationError(error, "CostStateNotFoundError"),
  );

  await seedWeightedStock(environment);
  await assert.rejects(
    environment.commands.recordIssue(
      issueDto({ referenceId: "sale-old", occurredAt: "2026-01-01T09:00:00.000Z" }),
    ),
    (error) => assertDomainError(error, "RetroactiveMovementDateError"),
  );
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 0);
  assert.equal(
    (await environment.queries.unitCost({ articleId: "article-1", warehouseId: "warehouse-1" }))
      .quantity,
    "20",
  );
});
