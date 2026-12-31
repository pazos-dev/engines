import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { CompanyScope, IdempotencyError } from "@pazos-dev/treasury-core";

import { withDatabase } from "./support/database.mjs";
import { accountDto, createPostgresEnvironment } from "./support/environment.mjs";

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
