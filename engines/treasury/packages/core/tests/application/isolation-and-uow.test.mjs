import test from "node:test";
import assert from "node:assert/strict";

import { Account, AccountId, CompanyScope } from "../../dist/index.js";
import { assertDomainError, createEnvironment, movementDto, USD } from "./support.mjs";

test("company scopes isolate movements, availability, idempotency and outbox in the same store", async () => {
  const environment = createEnvironment({ companyId: "company-a" });
  const scopeB = new CompanyScope("company-b");
  const companyB = environment.clientFor(scopeB);
  const dto = movementDto({ idempotencyKey: "shared-key" });

  const fromA = await environment.commands.registerPayment(dto);
  const fromB = await companyB.commands.registerPayment(dto);
  assert.equal(fromA.status, "created");
  assert.equal(fromB.status, "created");
  assert.notEqual(fromA.payment.id, fromB.payment.id);

  const replayA = await environment.commands.registerPayment(dto);
  const replayB = await companyB.commands.registerPayment(dto);
  assert.equal(replayA.payment.id, fromA.payment.id);
  assert.equal(replayB.payment.id, fromB.payment.id);

  const movementsA = await environment.queries.movements({});
  const movementsB = await companyB.queries.movements({});
  assert.deepEqual(
    movementsA.items.map((item) => item.id),
    [fromA.payment.id],
  );
  assert.deepEqual(
    movementsB.items.map((item) => item.id),
    [fromB.payment.id],
  );

  const availabilityA = await environment.queries.movementAvailability({});
  const availabilityB = await companyB.queries.movementAvailability({});
  assert.deepEqual(
    availabilityA.map((item) => item.id),
    [fromA.payment.id],
  );
  assert.deepEqual(
    availabilityB.map((item) => item.id),
    [fromB.payment.id],
  );

  const outboxA = environment.store.listOutboxMessages(environment.scope);
  const outboxB = environment.store.listOutboxMessages(scopeB);
  assert.equal(outboxA.length, 1);
  assert.equal(outboxB.length, 1);
  assert.equal(outboxA[0].companyId, "company-a");
  assert.equal(outboxB[0].companyId, "company-b");
  assert.equal(outboxA[0].aggregateId, fromA.payment.id);
  assert.equal(outboxB[0].aggregateId, fromB.payment.id);
});

test("a failing unit of work rolls back entities, idempotency records and outbox together", async () => {
  const environment = createEnvironment();
  const account = new Account({
    id: "temp-account",
    kind: "cash",
    currency: USD,
  });

  await assert.rejects(
    environment.unitOfWork.run(environment.scope, async (tx) => {
      await tx.accounts.insert(account);
      const claim = await tx.idempotency.claim({
        scope: "settlement",
        operation: "rollback-test",
        key: "rollback-key",
        fingerprint: "fingerprint-a",
      });
      assert.equal(claim.status, "acquired");
      await tx.outbox.enqueue({
        producer: "treasury",
        messageId: "rollback-message",
        topic: "treasury.movement-registered",
        companyId: environment.scope.companyId,
        aggregateId: "aggregate-1",
        idempotencyKey: "rollback-fact",
        payloadVersion: 1,
        payload: { payloadVersion: 1 },
      });
      assert.equal(environment.store.listOutboxMessages(environment.scope).length, 0);
      throw new Error("rollback");
    }),
    /rollback/,
  );

  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 0);
  assert.equal(
    await environment.unitOfWork.run(environment.scope, (tx) =>
      tx.accounts.findById(new AccountId("temp-account")),
    ),
    null,
  );
  const reclaimed = await environment.unitOfWork.run(environment.scope, (tx) =>
    tx.idempotency.claim({
      scope: "settlement",
      operation: "rollback-test",
      key: "rollback-key",
      fingerprint: "fingerprint-a",
    }),
  );
  assert.equal(reclaimed.status, "acquired");
});

test("memory unit of work exposes runRead with the same transactional semantics", async () => {
  const environment = createEnvironment();
  await environment.commands.registerPayment(movementDto({ idempotencyKey: "run-read-payment" }));
  const count = await environment.unitOfWork.runRead(
    environment.scope,
    async (tx) => (await tx.payments.list()).length,
  );
  assert.equal(count, 1);

  const account = new Account({
    id: "read-temp-account",
    kind: "cash",
    currency: USD,
  });
  await assert.rejects(
    environment.unitOfWork.runRead(environment.scope, async (tx) => {
      await tx.accounts.insert(account);
      throw new Error("read rollback");
    }),
    /read rollback/,
  );
  const stored = await environment.unitOfWork.runRead(environment.scope, (tx) =>
    tx.accounts.findById(new AccountId("read-temp-account")),
  );
  assert.equal(stored, null);
});

test("outbox messages become visible only when their unit of work commits", async () => {
  const environment = createEnvironment();
  const account = new Account({
    id: "committed-account",
    kind: "bank",
    currency: USD,
  });

  await environment.unitOfWork.run(environment.scope, async (tx) => {
    await tx.accounts.insert(account);
    const claim = await tx.idempotency.claim({
      scope: "settlement",
      operation: "commit-test",
      key: "commit-key",
      fingerprint: "fingerprint-a",
    });
    assert.equal(claim.status, "acquired");
    await tx.outbox.enqueue({
      producer: "treasury",
      messageId: "commit-message",
      topic: "treasury.movement-registered",
      companyId: environment.scope.companyId,
      aggregateId: "aggregate-2",
      idempotencyKey: "commit-fact",
      payloadVersion: 1,
      payload: { payloadVersion: 1 },
    });
    const done = await tx.idempotency.complete({
      scope: "settlement",
      operation: "commit-test",
      key: "commit-key",
      claimId: claim.claimId,
      resultRef: "aggregate-2",
      result: { status: "created" },
    });
    assert.equal(done, true);
    assert.equal(environment.store.listOutboxMessages(environment.scope).length, 0);
  });

  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 1);
  const replay = await environment.unitOfWork.run(environment.scope, (tx) =>
    tx.idempotency.claim({
      scope: "settlement",
      operation: "commit-test",
      key: "commit-key",
      fingerprint: "fingerprint-a",
    }),
  );
  assert.equal(replay.status, "replayed");
  assert.deepEqual(replay.result, { status: "created" });
  await assert.rejects(
    environment.unitOfWork.run(environment.scope, (tx) =>
      tx.idempotency.claim({
        scope: "settlement",
        operation: "commit-test",
        key: "commit-key",
        fingerprint: "fingerprint-b",
      }),
    ),
    (error) => assertDomainError(error, "IdempotencyKeyConflictError"),
  );
  assert.equal(environment.store.listOutboxMessages(environment.scope).length, 1);
});
