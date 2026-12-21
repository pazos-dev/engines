import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { CompanyScope, IdempotencyError } from "@pazos-dev/billing-core";

import { BillingDb, PgSession } from "../dist/index.js";
import { withDatabase } from "./support/database.mjs";

function scopeOf(companyId) {
  return CompanyScope.from({ companyId });
}

function setup(app, companyId = "company-a") {
  const session = new PgSession(app);
  const db = BillingDb.fromSession(session);
  const scope = scopeOf(companyId);
  const parts = { scope: companyId, operation: "issue-document", key: "key-1" };

  return { db, scope, parts };
}

test("idempotency: replay returns the stored result without re-running the effect", async () => {
  await withDatabase(async ({ admin, app }) => {
    const { db, scope, parts } = setup(app);

    const first = await db.unitOfWork.run(scope, async () => {
      const claim = await db.idempotency.claim({ ...parts, fingerprint: "fp-1" });
      assert.equal(claim.status, "acquired");
      assert.match(claim.operationId, /^[0-9a-f-]{36}$/);
      assert.match(claim.claimId, /^[0-9a-f-]{36}$/);
      assert.equal(
        await db.idempotency.complete({
          ...parts,
          claimId: claim.claimId,
          resultRef: "invoice-1",
          result: { invoiceId: "invoice-1", totalMinorUnits: "1234" },
        }),
        true,
      );
      await db.inbox.record({ producer: "billing", consumer: "effect", messageId: "effect-1" });
      return claim;
    });

    const replay = await db.unitOfWork.run(scope, async () => {
      const claim = await db.idempotency.claim({ ...parts, fingerprint: "fp-1" });
      if (claim.status === "acquired") {
        await db.inbox.record({ producer: "billing", consumer: "effect", messageId: "effect-2" });
      }
      return claim;
    });

    assert.equal(replay.status, "replayed");
    assert.equal(replay.resultRef, "invoice-1");
    assert.deepEqual(replay.result, { invoiceId: "invoice-1", totalMinorUnits: "1234" });

    const count = await admin.query(
      "select count(*)::int as count from billing.inbox_message where consumer = 'effect'",
    );
    assert.equal(count.rows[0].count, 1);
    assert.ok(first.operationId);
  });
});

test("idempotency: a changed fingerprint conflicts and keeps the stored result", async () => {
  await withDatabase(async ({ app }) => {
    const { db, scope, parts } = setup(app);

    await db.unitOfWork.run(scope, async () => {
      const claim = await db.idempotency.claim({ ...parts, fingerprint: "fp-1" });
      await db.idempotency.complete({
        ...parts,
        claimId: claim.claimId,
        result: { version: "original" },
      });
    });

    await assert.rejects(
      () => db.unitOfWork.run(scope, () => db.idempotency.claim({ ...parts, fingerprint: "fp-2" })),
      (error) => {
        assert.ok(error instanceof IdempotencyError);
        assert.equal(error.code, "IDEMPOTENCY_KEY_CONFLICT");
        assert.equal(error.name, "IdempotencyKeyConflictError");
        return true;
      },
    );

    const replay = await db.unitOfWork.run(scope, () =>
      db.idempotency.claim({ ...parts, fingerprint: "fp-1" }),
    );
    assert.equal(replay.status, "replayed");
    assert.deepEqual(replay.result, { version: "original" });
  });
});

test("idempotency: an in-progress key is reported and a conditional complete guards the claim", async () => {
  await withDatabase(async ({ app }) => {
    const { db, scope, parts } = setup(app);

    const claim = await db.unitOfWork.run(scope, () =>
      db.idempotency.claim({ ...parts, fingerprint: "fp-1" }),
    );
    assert.equal(claim.status, "acquired");

    await assert.rejects(
      () => db.unitOfWork.run(scope, () => db.idempotency.claim({ ...parts, fingerprint: "fp-1" })),
      (error) => {
        assert.ok(error instanceof IdempotencyError);
        assert.equal(error.code, "IDEMPOTENCY_IN_PROGRESS");
        assert.equal(error.name, "IdempotencyInProgressError");
        return true;
      },
    );

    await assert.rejects(
      () => db.unitOfWork.run(scope, () => db.idempotency.claim({ ...parts, fingerprint: "fp-2" })),
      (error) => {
        assert.ok(error instanceof IdempotencyError);
        assert.equal(error.code, "IDEMPOTENCY_KEY_CONFLICT");
        return true;
      },
    );

    assert.equal(
      await db.unitOfWork.run(scope, () =>
        db.idempotency.complete({
          ...parts,
          claimId: randomUUID(),
          result: { version: "wrong-claim" },
        }),
      ),
      false,
    );
    assert.equal(
      await db.unitOfWork.run(scope, () =>
        db.idempotency.complete({
          ...parts,
          claimId: claim.claimId,
          result: { version: "completed" },
        }),
      ),
      true,
    );
    assert.equal(
      await db.unitOfWork.run(scope, () =>
        db.idempotency.complete({
          ...parts,
          claimId: claim.claimId,
          result: { version: "overwritten" },
        }),
      ),
      false,
    );

    const replay = await db.unitOfWork.run(scope, () =>
      db.idempotency.claim({ ...parts, fingerprint: "fp-1" }),
    );
    assert.equal(replay.status, "replayed");
    assert.deepEqual(replay.result, { version: "completed" });
  });
});

test("idempotency: a rollback leaves no key and the retry acquires it", async () => {
  await withDatabase(async ({ admin, app }) => {
    const { db, scope, parts } = setup(app);

    await assert.rejects(
      () =>
        db.unitOfWork.run(scope, async () => {
          const claim = await db.idempotency.claim({ ...parts, fingerprint: "fp-1" });
          assert.equal(claim.status, "acquired");
          throw new Error("operation failed");
        }),
      /operation failed/,
    );

    const count = await admin.query("select count(*)::int as count from billing.idempotency_keys");
    assert.equal(count.rows[0].count, 0);

    const retry = await db.unitOfWork.run(scope, () =>
      db.idempotency.claim({ ...parts, fingerprint: "fp-1" }),
    );
    assert.equal(retry.status, "acquired");
  });
});

test("idempotency: keys are isolated by company even with identical values", async () => {
  await withDatabase(async ({ app }) => {
    const a = setup(app, "company-a");
    const b = setup(app, "company-b");
    const parts = { scope: "shared-scope", operation: "issue-document", key: "shared-key" };

    await a.db.unitOfWork.run(a.scope, async () => {
      const claim = await a.db.idempotency.claim({ ...parts, fingerprint: "same-fp" });
      await a.db.idempotency.complete({
        ...parts,
        claimId: claim.claimId,
        result: { company: "A" },
      });
    });
    await b.db.unitOfWork.run(b.scope, async () => {
      const claim = await b.db.idempotency.claim({ ...parts, fingerprint: "same-fp" });
      assert.equal(claim.status, "acquired");
      await b.db.idempotency.complete({
        ...parts,
        claimId: claim.claimId,
        result: { company: "B" },
      });
    });

    const replayA = await a.db.unitOfWork.run(a.scope, () =>
      a.db.idempotency.claim({ ...parts, fingerprint: "same-fp" }),
    );
    const replayB = await b.db.unitOfWork.run(b.scope, () =>
      b.db.idempotency.claim({ ...parts, fingerprint: "same-fp" }),
    );
    assert.deepEqual(replayA.result, { company: "A" });
    assert.deepEqual(replayB.result, { company: "B" });
  });
});
