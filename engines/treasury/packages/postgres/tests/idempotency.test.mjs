import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import {
  Allocation,
  CompanyScope,
  IdempotencyError,
  Money,
  PaymentId,
} from "@pazos-dev/treasury-core";

import { withDatabase } from "./support/database.mjs";
import {
  accountDto,
  allocationDto,
  createPostgresEnvironment,
  moneyDto,
  movementDto,
  obligationDto,
  USD,
  UYU,
} from "./support/environment.mjs";

function parts(overrides = {}) {
  return {
    scope: "settlement",
    operation: "direct-operation",
    key: "direct-key",
    ...overrides,
  };
}

test("idempotency: command replay returns stored result without repeating effects", async () => {
  await withDatabase(async ({ admin, app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    const dto = accountDto({ kind: "bank", idempotencyKey: "idempotent-account" });

    const first = await environment.commands.registerAccount(dto);
    const replay = await environment.commands.registerAccount(dto);
    assert.equal(first.status, "created");
    assert.equal(replay.status, "alreadyRecorded");
    assert.equal(replay.account.id, first.account.id);

    await assert.rejects(
      environment.commands.registerAccount({ ...dto, kind: "cash" }),
      (error) => {
        assert.ok(error instanceof IdempotencyError);
        assert.equal(error.code, "IDEMPOTENCY_KEY_CONFLICT");
        assert.equal(error.name, "IdempotencyKeyConflictError");
        return true;
      },
    );

    const counts = await admin.query(
      `select (select count(*)::int from treasury.accounts) as accounts,
              (select count(*)::int from treasury.outbox_message) as outbox,
              (select count(*)::int from treasury.idempotency_keys) as keys`,
    );
    assert.deepEqual(counts.rows[0], { accounts: 1, outbox: 1, keys: 1 });
  });
});

test("idempotency: claim/complete protocol replays, conflicts and guards the claim", async () => {
  await withDatabase(async ({ app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    const key = parts({ key: "protocol-key" });

    const claim = await environment.unitOfWork.run(environment.scope, (tx) =>
      tx.idempotency.claim({ ...key, fingerprint: "fp-1" }),
    );
    assert.equal(claim.status, "acquired");
    assert.match(claim.operationId, /^[0-9a-f-]{36}$/);

    await assert.rejects(
      () =>
        environment.unitOfWork.run(environment.scope, (tx) =>
          tx.idempotency.claim({ ...key, fingerprint: "fp-1" }),
        ),
      (error) => {
        assert.ok(error instanceof IdempotencyError);
        assert.equal(error.code, "IDEMPOTENCY_IN_PROGRESS");
        assert.equal(error.name, "IdempotencyInProgressError");
        return true;
      },
    );
    await assert.rejects(
      () =>
        environment.unitOfWork.run(environment.scope, (tx) =>
          tx.idempotency.claim({ ...key, fingerprint: "fp-2" }),
        ),
      (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
    );

    assert.equal(
      await environment.unitOfWork.run(environment.scope, (tx) =>
        tx.idempotency.complete({
          ...key,
          claimId: randomUUID(),
          result: { version: "wrong-claim" },
        }),
      ),
      false,
    );
    assert.equal(
      await environment.unitOfWork.run(environment.scope, (tx) =>
        tx.idempotency.complete({
          ...key,
          claimId: claim.claimId,
          resultRef: "account-1",
          result: { version: "completed" },
        }),
      ),
      true,
    );
    assert.equal(
      await environment.unitOfWork.run(environment.scope, (tx) =>
        tx.idempotency.complete({
          ...key,
          claimId: claim.claimId,
          result: { version: "overwritten" },
        }),
      ),
      false,
    );

    const replay = await environment.unitOfWork.run(environment.scope, (tx) =>
      tx.idempotency.claim({ ...key, fingerprint: "fp-1" }),
    );
    assert.equal(replay.status, "replayed");
    assert.equal(replay.resultRef, "account-1");
    assert.deepEqual(replay.result, { version: "completed" });
  });
});

test("idempotency: a rollback leaves no key and the retry acquires it", async () => {
  await withDatabase(async ({ admin, app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    const key = parts({ key: "rollback-key" });

    await assert.rejects(
      () =>
        environment.unitOfWork.run(environment.scope, async (tx) => {
          const claim = await tx.idempotency.claim({ ...key, fingerprint: "fp-1" });
          assert.equal(claim.status, "acquired");
          throw new Error("operation failed");
        }),
      /operation failed/,
    );

    const count = await admin.query("select count(*)::int as count from treasury.idempotency_keys");
    assert.equal(count.rows[0].count, 0);

    const retry = await environment.unitOfWork.run(environment.scope, (tx) =>
      tx.idempotency.claim({ ...key, fingerprint: "fp-1" }),
    );
    assert.equal(retry.status, "acquired");
  });
});

test("idempotency: allocation key is durable after the idempotency row is purged", async () => {
  await withDatabase(async ({ admin, app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    const payment = await environment.commands.registerPayment(
      movementDto({ amount: moneyDto("100.00", UYU), idempotencyKey: "durable-payment" }),
    );
    const dto = allocationDto({
      paymentId: payment.payment.id,
      amount: moneyDto("10.00", UYU),
      obligation: obligationDto({
        id: "durable-obligation",
        obligationAmount: moneyDto("100.00", UYU),
      }),
      idempotencyKey: "durable-allocation-key",
    });
    const created = await environment.commands.recordAllocation(dto);
    assert.equal(created.status, "created");
    const counts = () =>
      admin.query(
        `select (select count(*)::int from treasury.allocations) as allocations,
                (select count(*)::int from treasury.outbox_message) as outbox`,
      );
    const before = await counts();
    assert.deepEqual(before.rows[0], { allocations: 1, outbox: 2 });

    await admin.query("delete from treasury.idempotency_keys");
    const replay = await environment.commands.recordAllocation(dto);
    assert.equal(replay.status, "alreadyRecorded");
    assert.equal(replay.allocation.id, created.allocation.id);
    assert.deepEqual((await counts()).rows[0], before.rows[0]);

    await admin.query("delete from treasury.idempotency_keys");
    await assert.rejects(
      environment.commands.recordAllocation({
        ...dto,
        amount: moneyDto("20.00", UYU),
      }),
      (error) => {
        assert.ok(error instanceof IdempotencyError);
        assert.equal(error.code, "IDEMPOTENCY_KEY_CONFLICT");
        return true;
      },
    );
    assert.deepEqual((await counts()).rows[0], before.rows[0]);
    const keys = await admin.query(
      "select count(*)::int as count from treasury.idempotency_keys where operation = 'record-allocation'",
    );
    assert.equal(keys.rows[0].count, 0);
  });
});

test("idempotency: allocation insert reports idTaken for a duplicate id", async () => {
  await withDatabase(async ({ app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    const payment = await environment.commands.registerPayment(
      movementDto({ amount: moneyDto("10.00", USD), idempotencyKey: "id-taken-payment" }),
    );
    const obligation = {
      id: "id-taken-obligation",
      partyId: "party-1",
      direction: "payable",
      obligationAmount: Money.fromJSON(moneyDto("10.00", USD)),
    };
    const result = await environment.unitOfWork.run(environment.scope, async (tx) => {
      const source = await tx.payments.findById(new PaymentId(payment.payment.id));
      assert.ok(source);
      const first = await tx.allocations.insert(
        new Allocation(
          {
            id: "fixed-allocation",
            idempotencyKey: "fixed-key-1",
            paymentId: payment.payment.id,
            date: "2026-01-16",
            amount: Money.fromJSON(moneyDto("10.00", USD)),
            obligation,
          },
          { payment: source },
        ),
      );
      const second = await tx.allocations.insert(
        new Allocation(
          {
            id: "fixed-allocation",
            idempotencyKey: "fixed-key-2",
            paymentId: payment.payment.id,
            date: "2026-01-16",
            amount: Money.fromJSON(moneyDto("10.00", USD)),
            obligation,
          },
          { payment: source },
        ),
      );
      return { first, second };
    });
    assert.equal(result.first.status, "inserted");
    assert.equal(result.second.status, "idTaken");
    assert.equal(result.second.allocation.idempotencyKey, "fixed-key-1");
  });
});

test("idempotency: keys are isolated by company even with identical values", async () => {
  await withDatabase(async ({ app }) => {
    const a = createPostgresEnvironment(app, { companyId: "company-a" });
    const b = createPostgresEnvironment(app, { companyId: "company-b" });
    const shared = parts({ key: "shared-key" });

    const completeOn = (environment, value) =>
      environment.unitOfWork.run(environment.scope, async (tx) => {
        const claim = await tx.idempotency.claim({ ...shared, fingerprint: "same-fp" });
        assert.equal(claim.status, "acquired");
        assert.equal(
          await tx.idempotency.complete({
            ...shared,
            claimId: claim.claimId,
            result: { company: value },
          }),
          true,
        );
      });

    await completeOn(a, "A");
    await completeOn(b, "B");

    const replayA = await a.unitOfWork.run(a.scope, (tx) =>
      tx.idempotency.claim({ ...shared, fingerprint: "same-fp" }),
    );
    const replayB = await b.unitOfWork.run(b.scope, (tx) =>
      tx.idempotency.claim({ ...shared, fingerprint: "same-fp" }),
    );
    assert.deepEqual(replayA.result, { company: "A" });
    assert.deepEqual(replayB.result, { company: "B" });

    const scopeC = CompanyScope.from({ companyId: "company-c" });
    const fresh = await a.unitOfWork.run(scopeC, (tx) =>
      tx.idempotency.claim({ ...shared, fingerprint: "same-fp" }),
    );
    assert.equal(fresh.status, "acquired");
  });
});

test("idempotency: durable allocation replay rejects changed obligation metadata", async () => {
  await withDatabase(async ({ admin, app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    const payment = await environment.commands.registerPayment(
      movementDto({ amount: moneyDto("100.00", UYU), idempotencyKey: "meta-payment" }),
    );
    const baseObligation = obligationDto({
      id: "meta-obligation",
      obligationAmount: moneyDto("100.00", UYU),
      documentId: "doc-1",
      installmentId: "inst-1",
      dueDate: "2026-02-01",
      noteId: "note-1",
    });
    const dto = allocationDto({
      paymentId: payment.payment.id,
      amount: moneyDto("10.00", UYU),
      obligation: baseObligation,
      idempotencyKey: "meta-allocation-key",
    });
    const created = await environment.commands.recordAllocation(dto);
    assert.equal(created.status, "created");
    const counts = () =>
      admin.query(
        `select (select count(*)::int from treasury.allocations) as allocations,
                (select count(*)::int from treasury.outbox_message) as outbox`,
      );
    const before = await counts();
    for (const change of [
      { documentId: "doc-2" },
      { installmentId: "inst-2" },
      { dueDate: "2026-03-01" },
      { noteId: "note-2" },
    ]) {
      await admin.query("delete from treasury.idempotency_keys");
      await assert.rejects(
        environment.commands.recordAllocation({
          ...dto,
          obligation: { ...baseObligation, ...change },
        }),
        (error) => {
          assert.ok(error instanceof IdempotencyError);
          assert.equal(error.code, "IDEMPOTENCY_KEY_CONFLICT");
          return true;
        },
      );
      assert.deepEqual((await counts()).rows[0], before.rows[0]);
    }
  });
});
