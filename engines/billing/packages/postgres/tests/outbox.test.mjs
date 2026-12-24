import test from "node:test";
import assert from "node:assert/strict";

import { CompanyScope, OutboxError } from "@pazos-dev/billing-core";

import { BillingDb, PgSession } from "../dist/index.js";
import { withDatabase } from "./support/database.mjs";

function scopeOf(companyId) {
  return CompanyScope.from({ companyId });
}

function setup(app, companyId = "company-a") {
  const session = new PgSession(app);
  const db = BillingDb.fromSession(session);
  return { session, db, scope: scopeOf(companyId) };
}

function message(id, overrides = {}) {
  return {
    id,
    topic: "invoice-issued",
    aggregateId: `doc-${id}`,
    idempotencyKey: `invoice:doc-${id}:issued`,
    payload: { payloadVersion: 1, invoiceId: `doc-${id}` },
    ...overrides,
  };
}

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

test("outbox: enqueue, route, claim with lease and conditional done", async () => {
  await withDatabase(async ({ admin, app }) => {
    const { db, scope } = setup(app);

    await db.unitOfWork.run(scope, async () => {
      await db.outbox.enqueue(
        message("msg-1", {
          payload: {
            payloadVersion: 1,
            invoiceId: "inv-1",
            totalMinorUnits: "1234",
          },
        }),
      );
      await db.outbox.addDelivery({ messageId: "msg-1", consumer: "accounting" });
      await db.outbox.addDelivery({ messageId: "msg-1", consumer: "accounting" });

      const before = Date.now();
      const claimed = await db.outbox.claim({
        consumer: "accounting",
        worker: "worker-1",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 3,
      });
      assert.equal(claimed.length, 1);
      const delivery = claimed[0];
      assert.equal(delivery.producer, "billing");
      assert.equal(delivery.companyId, "company-a");
      assert.equal(delivery.messageId, "msg-1");
      assert.equal(delivery.consumer, "accounting");
      assert.equal(delivery.topic, "invoice-issued");
      assert.equal(delivery.aggregateId, "doc-msg-1");
      assert.equal(delivery.idempotencyKey, "invoice:doc-msg-1:issued");
      assert.deepEqual(delivery.payload, {
        payloadVersion: 1,
        invoiceId: "inv-1",
        totalMinorUnits: "1234",
      });
      assert.match(delivery.claimId, /^[0-9a-f-]{36}$/);
      assert.equal(delivery.attempts, 1);
      assert.ok(delivery.lockedUntil.getTime() > before);

      const secondClaim = await db.outbox.claim({
        consumer: "accounting",
        worker: "worker-2",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 3,
      });
      assert.deepEqual(secondClaim, []);

      assert.equal(
        await db.outbox.markDone({
          messageId: "msg-1",
          consumer: "accounting",
          claimId: "not-the-claim",
        }),
        false,
      );
      assert.equal(
        await db.outbox.renewLease({
          messageId: "msg-1",
          consumer: "accounting",
          claimId: "not-the-claim",
          leaseMs: 120_000,
        }),
        null,
      );

      const renewed = await db.outbox.renewLease({
        messageId: "msg-1",
        consumer: "accounting",
        claimId: delivery.claimId,
        leaseMs: 120_000,
      });
      assert.ok(renewed instanceof Date);
      assert.ok(renewed.getTime() > delivery.lockedUntil.getTime());

      assert.equal(
        await db.outbox.markDone({
          messageId: "msg-1",
          consumer: "accounting",
          claimId: delivery.claimId,
        }),
        true,
      );
      assert.equal(
        await db.outbox.markDone({
          messageId: "msg-1",
          consumer: "accounting",
          claimId: delivery.claimId,
        }),
        false,
      );
    });

    const status = await admin.query(
      "select status from billing.outbox_message where company_id = 'company-a' and id = 'msg-1'",
    );
    assert.equal(status.rows[0].status, "done");

    await assert.rejects(
      () =>
        db.unitOfWork.run(scope, async () => {
          await db.outbox.enqueue(message("msg-1"));
        }),
      (error) => {
        assert.ok(error instanceof OutboxError);
        assert.equal(error.code, "OUTBOX_DUPLICATE_MESSAGE");
        return true;
      },
    );
    await assert.rejects(
      () =>
        db.unitOfWork.run(scope, () =>
          db.outbox.enqueue(message("msg-bad", { payload: { invoiceId: "no-version" } })),
        ),
      (error) => {
        assert.ok(error instanceof OutboxError);
        assert.equal(error.code, "INVALID_OUTBOX_PAYLOAD");
        assert.equal(error.name, "InvalidOutboxPayloadError");
        return true;
      },
    );
    for (const payloadVersion of [0, 1.5, "1", null]) {
      await assert.rejects(
        () =>
          db.unitOfWork.run(scope, () =>
            db.outbox.enqueue(
              message(`msg-v-${String(payloadVersion)}`, {
                payload: { payloadVersion },
              }),
            ),
          ),
        (error) => error instanceof OutboxError && error.code === "INVALID_OUTBOX_PAYLOAD",
      );
    }
  });
});

test("outbox: concurrent workers skip a locked delivery and an expired lease grants a new claim", async () => {
  await withDatabase(async ({ app }) => {
    const first = setup(app);
    const second = setup(app);

    await first.db.unitOfWork.run(first.scope, async () => {
      await first.db.outbox.enqueue(message("msg-shared"));
      await first.db.outbox.addDelivery({ messageId: "msg-shared", consumer: "accounting" });
    });

    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let announce;
    const announced = new Promise((resolve) => {
      announce = resolve;
    });
    const holding = first.db.unitOfWork.run(first.scope, async () => {
      const claimed = await first.db.outbox.claim({
        consumer: "accounting",
        worker: "worker-1",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 3,
      });
      announce(claimed);
      await gate;
      return claimed;
    });
    const held = await announced;
    assert.equal(held.length, 1);

    const skipped = await second.db.unitOfWork.run(second.scope, () =>
      second.db.outbox.claim({
        consumer: "accounting",
        worker: "worker-2",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 3,
      }),
    );
    assert.deepEqual(skipped, []);
    release();
    assert.equal((await holding).length, 1);

    await first.db.unitOfWork.run(first.scope, async () => {
      await first.db.outbox.enqueue(message("msg-lease"));
      await first.db.outbox.addDelivery({ messageId: "msg-lease", consumer: "accounting" });
    });
    const firstClaim = await first.db.unitOfWork.run(first.scope, () =>
      first.db.outbox.claim({
        consumer: "accounting",
        worker: "worker-1",
        limit: 10,
        leaseMs: 60,
        maxAttempts: 5,
      }),
    );
    assert.equal(firstClaim.length, 1);
    await sleep(100);
    const secondClaim = await second.db.unitOfWork.run(second.scope, () =>
      second.db.outbox.claim({
        consumer: "accounting",
        worker: "worker-2",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 5,
      }),
    );
    assert.equal(secondClaim.length, 1);
    assert.equal(secondClaim[0].messageId, "msg-lease");
    assert.equal(secondClaim[0].attempts, 2);
    assert.notEqual(secondClaim[0].claimId, firstClaim[0].claimId);

    const oldClaim = firstClaim[0];
    assert.equal(
      await second.db.unitOfWork.run(second.scope, () =>
        second.db.outbox.markDone({
          messageId: "msg-lease",
          consumer: "accounting",
          claimId: oldClaim.claimId,
        }),
      ),
      false,
    );
    assert.equal(
      await second.db.unitOfWork.run(second.scope, () =>
        second.db.outbox.renewLease({
          messageId: "msg-lease",
          consumer: "accounting",
          claimId: oldClaim.claimId,
          leaseMs: 60_000,
        }),
      ),
      null,
    );
    assert.equal(
      await second.db.unitOfWork.run(second.scope, () =>
        second.db.outbox.markDone({
          messageId: "msg-lease",
          consumer: "accounting",
          claimId: secondClaim[0].claimId,
        }),
      ),
      true,
    );
  });
});

test("outbox: a dead worker lease at the attempt limit fails the delivery and only requeue recovers it", async () => {
  await withDatabase(async ({ app }) => {
    const { db, scope } = setup(app);

    await db.unitOfWork.run(scope, async () => {
      await db.outbox.enqueue(message("msg-dead-worker"));
      await db.outbox.addDelivery({ messageId: "msg-dead-worker", consumer: "accounting" });
    });

    const first = await db.unitOfWork.run(scope, () =>
      db.outbox.claim({
        consumer: "accounting",
        worker: "worker-1",
        limit: 10,
        leaseMs: 50,
        maxAttempts: 2,
      }),
    );
    assert.equal(first.length, 1);
    await sleep(90);
    const second = await db.unitOfWork.run(scope, () =>
      db.outbox.claim({
        consumer: "accounting",
        worker: "worker-2",
        limit: 10,
        leaseMs: 50,
        maxAttempts: 2,
      }),
    );
    assert.equal(second.length, 1);
    assert.equal(second[0].attempts, 2);
    await sleep(90);

    const exhausted = await db.unitOfWork.run(scope, () =>
      db.outbox.claim({
        consumer: "accounting",
        worker: "worker-3",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 2,
      }),
    );
    assert.deepEqual(exhausted, []);
    assert.equal(
      await db.unitOfWork.run(scope, () =>
        db.outbox.markDone({
          messageId: "msg-dead-worker",
          consumer: "accounting",
          claimId: second[0].claimId,
        }),
      ),
      false,
    );

    assert.equal(
      await db.unitOfWork.run(scope, () =>
        db.outbox.requeue({ messageId: "msg-dead-worker", consumer: "accounting" }),
      ),
      1,
    );
    const recovered = await db.unitOfWork.run(scope, () =>
      db.outbox.claim({
        consumer: "accounting",
        worker: "worker-4",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 2,
      }),
    );
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].attempts, 1);
  });
});

test("outbox: failure schedules backoff, exhausts attempts and is recovered only by manual requeue", async () => {
  await withDatabase(async ({ admin, app }) => {
    const { db, scope } = setup(app);

    await db.unitOfWork.run(scope, async () => {
      await db.outbox.enqueue(message("msg-retry"));
      await db.outbox.addDelivery({ messageId: "msg-retry", consumer: "accounting" });
    });
    const retryClaim = await db.unitOfWork.run(scope, () =>
      db.outbox.claim({
        consumer: "accounting",
        worker: "worker-1",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 3,
      }),
    );
    assert.equal(
      await db.unitOfWork.run(scope, () =>
        db.outbox.markFailed({
          messageId: "msg-retry",
          consumer: "accounting",
          claimId: "wrong",
          error: "ignored",
          maxAttempts: 3,
          baseDelayMs: 500,
          maxDelayMs: 2_000,
        }),
      ),
      null,
    );
    const beforeFailure = Date.now();
    const failure = await db.unitOfWork.run(scope, () =>
      db.outbox.markFailed({
        messageId: "msg-retry",
        consumer: "accounting",
        claimId: retryClaim[0].claimId,
        error: "accounting offline",
        maxAttempts: 3,
        baseDelayMs: 1_000,
        maxDelayMs: 2_000,
      }),
    );
    assert.equal(failure.status, "pending");
    assert.equal(failure.attempts, 1);
    assert.equal(failure.lastError, "accounting offline");
    assert.ok(failure.availableAt.getTime() > beforeFailure + 500);

    const tooEarly = await db.unitOfWork.run(scope, () =>
      db.outbox.claim({
        consumer: "accounting",
        worker: "worker-2",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 3,
      }),
    );
    assert.deepEqual(tooEarly, []);

    await db.unitOfWork.run(scope, async () => {
      await db.outbox.enqueue(message("msg-exhausted"));
      await db.outbox.addDelivery({ messageId: "msg-exhausted", consumer: "accounting" });
    });
    const exhaustedClaim = await db.unitOfWork.run(scope, () =>
      db.outbox.claim({
        consumer: "accounting",
        worker: "worker-1",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 1,
      }),
    );
    assert.equal(exhaustedClaim.length, 1);
    const exhausted = await db.unitOfWork.run(scope, () =>
      db.outbox.markFailed({
        messageId: "msg-exhausted",
        consumer: "accounting",
        claimId: exhaustedClaim[0].claimId,
        error: "permanent failure",
        maxAttempts: 1,
        baseDelayMs: 10,
        maxDelayMs: 20,
      }),
    );
    assert.equal(exhausted.status, "failed");
    assert.equal(exhausted.attempts, 1);
    assert.equal(exhausted.lastError, "permanent failure");

    const status = await admin.query(
      "select status from billing.outbox_delivery where company_id = 'company-a' and message_id = 'msg-exhausted'",
    );
    assert.equal(status.rows[0].status, "failed");

    const stillBlocked = await db.unitOfWork.run(scope, () =>
      db.outbox.claim({
        consumer: "accounting",
        worker: "worker-2",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 1,
      }),
    );
    assert.deepEqual(stillBlocked, []);

    assert.equal(
      await db.unitOfWork.run(scope, () =>
        db.outbox.requeue({ messageId: "msg-exhausted", consumer: "accounting" }),
      ),
      1,
    );
    assert.equal(
      await db.unitOfWork.run(scope, () =>
        db.outbox.requeue({ messageId: "msg-exhausted", consumer: "accounting" }),
      ),
      0,
    );
    const reopened = await db.unitOfWork.run(scope, () =>
      db.outbox.claim({
        consumer: "accounting",
        worker: "worker-2",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 1,
      }),
    );
    assert.equal(reopened.length, 1);
    assert.equal(reopened[0].messageId, "msg-exhausted");
    assert.equal(reopened[0].attempts, 1);
  });
});

test("outbox: manual requeue by message reopens every failed delivery and the parent summary follows deliveries", async () => {
  await withDatabase(async ({ admin, app }) => {
    const { db, scope } = setup(app);

    await db.unitOfWork.run(scope, async () => {
      await db.outbox.enqueue(message("msg-multi"));
      await db.outbox.addDelivery({ messageId: "msg-multi", consumer: "accounting" });
      await db.outbox.addDelivery({ messageId: "msg-multi", consumer: "treasury" });
    });
    const afterRouting = await admin.query(
      "select status from billing.outbox_message where id = 'msg-multi'",
    );
    assert.equal(afterRouting.rows[0].status, "processing");

    for (const consumer of ["accounting", "treasury"]) {
      const claimed = await db.unitOfWork.run(scope, () =>
        db.outbox.claim({
          consumer,
          worker: `worker-${consumer}`,
          limit: 10,
          leaseMs: 60_000,
          maxAttempts: 1,
        }),
      );
      assert.equal(claimed.length, 1);
      if (consumer === "accounting") {
        assert.equal(
          await db.unitOfWork.run(scope, () =>
            db.outbox.markDone({
              messageId: "msg-multi",
              consumer,
              claimId: claimed[0].claimId,
            }),
          ),
          true,
        );
      } else {
        const failed = await db.unitOfWork.run(scope, () =>
          db.outbox.markFailed({
            messageId: "msg-multi",
            consumer,
            claimId: claimed[0].claimId,
            error: "treasury down",
            maxAttempts: 1,
            baseDelayMs: 10,
            maxDelayMs: 20,
          }),
        );
        assert.equal(failed.status, "failed");
      }
    }

    const failedSummary = await admin.query(
      "select status from billing.outbox_message where id = 'msg-multi'",
    );
    assert.equal(failedSummary.rows[0].status, "failed");

    assert.equal(
      await db.unitOfWork.run(scope, () => db.outbox.requeue({ messageId: "msg-multi" })),
      1,
    );
    const afterRequeue = await admin.query(
      "select status from billing.outbox_message where id = 'msg-multi'",
    );
    assert.equal(afterRequeue.rows[0].status, "processing");

    const claimed = await db.unitOfWork.run(scope, () =>
      db.outbox.claim({
        consumer: "treasury",
        worker: "worker-treasury",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 1,
      }),
    );
    assert.equal(claimed.length, 1);
    assert.equal(
      await db.unitOfWork.run(scope, () =>
        db.outbox.markDone({
          messageId: "msg-multi",
          consumer: "treasury",
          claimId: claimed[0].claimId,
        }),
      ),
      true,
    );
    const doneSummary = await admin.query(
      "select status from billing.outbox_message where id = 'msg-multi'",
    );
    assert.equal(doneSummary.rows[0].status, "done");
  });
});
