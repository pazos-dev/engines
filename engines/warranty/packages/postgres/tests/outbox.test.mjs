import test from "node:test";
import assert from "node:assert/strict";
import {
  CompanyScope,
  GrantCommands,
  OutboxError,
  PolicyCommands,
} from "../../core/dist/internal.js";
import { PostgresWarrantyPolicyStore } from "../dist/index.js";
import { appRole, withDatabase } from "./support/database.mjs";

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function scopeOf(companyId = "company-a") {
  return CompanyScope.from({ companyId, actorId: "scope-actor" });
}

function setup(app, companyId = "company-a") {
  const scope = scopeOf(companyId);
  const store = new PostgresWarrantyPolicyStore(app, scope);
  const run = (work) => store.run(scope, work);
  return { scope, store, run };
}

function message(id, overrides = {}) {
  return {
    id,
    topic: "warranty.test-event",
    aggregateId: `agg-${id}`,
    idempotencyKey: `fact:${id}`,
    payload: { payloadVersion: 1, id },
    ...overrides,
  };
}

function createIds(prefix = "id") {
  let next = 0;
  return {
    newId() {
      next += 1;
      return `${prefix}-${next}`;
    },
  };
}

function fixedClock(iso = "2026-05-01T10:00:00.000Z") {
  const instant = new Date(iso);
  return { now: () => new Date(instant.getTime()) };
}

function customSnapshot(overrides = {}) {
  return {
    source: "custom",
    name: "Custom 1 month",
    startsOn: "manual",
    term: { length: 1, unit: "month" },
    coverage: { description: "Cobertura a medida" },
    replacementPolicy: "manual",
    tracking: "quantity",
    ...overrides,
  };
}

test("outbox: validates requests, claims with lease, conditions transitions and rolls back", async () => {
  await withDatabase(async (admin, app) => {
    const { store, run } = setup(app);

    for (const [field, value] of [
      ["id", ""],
      ["topic", " "],
      ["aggregateId", ""],
      ["idempotencyKey", ""],
    ]) {
      await assert.rejects(
        () => run(() => store.outbox.enqueue(message("m", { [field]: value }))),
        (error) =>
          error instanceof OutboxError &&
          error.code === "INVALID_OUTBOX_REQUEST" &&
          error.name === "InvalidOutboxRequestError",
      );
    }
    for (const payload of [
      { id: "no-version" },
      { payloadVersion: 0 },
      { payloadVersion: 1.5 },
      { payloadVersion: "1" },
      { payloadVersion: null },
      null,
      [],
    ]) {
      await assert.rejects(
        () => run(() => store.outbox.enqueue(message("m-bad", { payload }))),
        (error) =>
          error instanceof OutboxError &&
          error.code === "INVALID_OUTBOX_PAYLOAD" &&
          error.name === "InvalidOutboxPayloadError",
      );
    }

    await run(async () => {
      await store.outbox.enqueue(
        message("msg-1", {
          payload: { payloadVersion: 1, documentId: "doc-1", quantity: "2.50" },
        }),
      );
      await store.outbox.addDelivery({ messageId: "msg-1", consumer: "accounting" });
      await store.outbox.addDelivery({ messageId: "msg-1", consumer: "accounting" });
    });

    const before = Date.now();
    const claimed = await run(() =>
      store.outbox.claim({
        consumer: "accounting",
        worker: "worker-1",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 3,
      }),
    );
    assert.equal(claimed.length, 1);
    const delivery = claimed[0];
    assert.equal(delivery.producer, "warranty");
    assert.equal(delivery.companyId, "company-a");
    assert.equal(delivery.messageId, "msg-1");
    assert.equal(delivery.consumer, "accounting");
    assert.equal(delivery.topic, "warranty.test-event");
    assert.equal(delivery.aggregateId, "agg-msg-1");
    assert.equal(delivery.idempotencyKey, "fact:msg-1");
    assert.deepEqual(delivery.payload, {
      payloadVersion: 1,
      documentId: "doc-1",
      quantity: "2.50",
    });
    assert.match(delivery.claimId, /^[0-9a-f-]{36}$/);
    assert.equal(delivery.attempts, 1);
    assert.ok(delivery.lockedUntil.getTime() > before);

    assert.deepEqual(
      await run(() =>
        store.outbox.claim({
          consumer: "accounting",
          worker: "worker-2",
          limit: 10,
          leaseMs: 60_000,
          maxAttempts: 3,
        }),
      ),
      [],
    );
    assert.equal(
      await run(() =>
        store.outbox.markDone({
          messageId: "msg-1",
          consumer: "accounting",
          claimId: "not-the-claim",
        }),
      ),
      false,
    );
    assert.equal(
      await run(() =>
        store.outbox.renewLease({
          messageId: "msg-1",
          consumer: "accounting",
          claimId: "not-the-claim",
          leaseMs: 120_000,
        }),
      ),
      null,
    );
    const renewed = await run(() =>
      store.outbox.renewLease({
        messageId: "msg-1",
        consumer: "accounting",
        claimId: delivery.claimId,
        leaseMs: 120_000,
      }),
    );
    assert.ok(renewed instanceof Date);
    assert.ok(renewed.getTime() > delivery.lockedUntil.getTime());
    assert.equal(
      await run(() =>
        store.outbox.markDone({
          messageId: "msg-1",
          consumer: "accounting",
          claimId: delivery.claimId,
        }),
      ),
      true,
    );
    assert.equal(
      await run(() =>
        store.outbox.markDone({
          messageId: "msg-1",
          consumer: "accounting",
          claimId: delivery.claimId,
        }),
      ),
      false,
    );
    const status = await admin.query(
      "select status from warranty.outbox_message where company_id = 'company-a' and id = 'msg-1'",
    );
    assert.equal(status.rows[0].status, "done");

    await assert.rejects(
      () => run(() => store.outbox.enqueue(message("msg-1"))),
      (error) => error instanceof OutboxError && error.code === "OUTBOX_DUPLICATE_MESSAGE",
    );
    await assert.rejects(
      () =>
        run(() =>
          store.outbox.enqueue(
            message("msg-dup-key", {
              topic: "warranty.test-event",
              idempotencyKey: "fact:msg-1",
            }),
          ),
        ),
      (error) => error instanceof OutboxError && error.code === "OUTBOX_DUPLICATE_MESSAGE",
    );
    await assert.rejects(
      () => run(() => store.outbox.addDelivery({ messageId: "missing", consumer: "accounting" })),
      (error) => error instanceof OutboxError && error.code === "OUTBOX_MESSAGE_NOT_FOUND",
    );

    await assert.rejects(
      () =>
        run(async () => {
          await store.outbox.enqueue(message("msg-rollback"));
          throw new Error("abort");
        }),
      /abort/,
    );
    const rolledBack = await admin.query(
      "select count(*)::int as count from warranty.outbox_message where id = 'msg-rollback'",
    );
    assert.equal(rolledBack.rows[0].count, 0);
  });
});

test("outbox: concurrent deliveries for different consumers on one message avoid deadlock", async () => {
  await withDatabase(async (admin, app) => {
    const first = setup(app);
    const second = setup(app);
    const messageId = "msg-delivery-concurrency";
    await first.run(() => first.store.outbox.enqueue(message(messageId)));

    let ready = 0;
    let openGate;
    const gate = new Promise((resolve) => {
      openGate = resolve;
    });
    const add = (ctx, consumer) =>
      ctx.run(async () => {
        ready += 1;
        if (ready === 2) openGate();
        await gate;
        await ctx.store.outbox.addDelivery({ messageId, consumer });
      });
    await Promise.all([add(first, "accounting"), add(second, "treasury")]);

    const deliveries = await admin.query(
      `select consumer from warranty.outbox_delivery
        where message_id = $1 order by consumer`,
      [messageId],
    );
    assert.deepEqual(deliveries.rows, [{ consumer: "accounting" }, { consumer: "treasury" }]);
    const parent = await admin.query("select status from warranty.outbox_message where id = $1", [
      messageId,
    ]);
    assert.equal(parent.rows[0].status, "processing");
  });
});

test("outbox: concurrent workers skip locked rows and expired leases grant a new claim", async () => {
  await withDatabase(async (_admin, app) => {
    const first = setup(app);
    const second = setup(app);

    await first.run(async () => {
      await first.store.outbox.enqueue(message("msg-shared"));
      await first.store.outbox.addDelivery({ messageId: "msg-shared", consumer: "accounting" });
    });

    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let announce;
    const announced = new Promise((resolve) => {
      announce = resolve;
    });
    const holding = first.run(async () => {
      const claimed = await first.store.outbox.claim({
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

    const skipped = await second.run(() =>
      second.store.outbox.claim({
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

    await first.run(async () => {
      await first.store.outbox.enqueue(message("msg-lease"));
      await first.store.outbox.addDelivery({ messageId: "msg-lease", consumer: "accounting" });
    });
    const firstClaim = await first.run(() =>
      first.store.outbox.claim({
        consumer: "accounting",
        worker: "worker-1",
        limit: 10,
        leaseMs: 50,
        maxAttempts: 5,
      }),
    );
    assert.equal(firstClaim.length, 1);
    await sleep(100);
    const secondClaim = await second.run(() =>
      second.store.outbox.claim({
        consumer: "accounting",
        worker: "worker-2",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 5,
      }),
    );
    assert.equal(secondClaim.length, 1);
    assert.equal(secondClaim[0].attempts, 2);
    assert.notEqual(secondClaim[0].claimId, firstClaim[0].claimId);

    assert.equal(
      await second.run(() =>
        second.store.outbox.markDone({
          messageId: "msg-lease",
          consumer: "accounting",
          claimId: firstClaim[0].claimId,
        }),
      ),
      false,
    );
    assert.equal(
      await second.run(() =>
        second.store.outbox.renewLease({
          messageId: "msg-lease",
          consumer: "accounting",
          claimId: firstClaim[0].claimId,
          leaseMs: 60_000,
        }),
      ),
      null,
    );
    assert.equal(
      await second.run(() =>
        second.store.outbox.markDone({
          messageId: "msg-lease",
          consumer: "accounting",
          claimId: secondClaim[0].claimId,
        }),
      ),
      true,
    );
  });
});

test("outbox: dead worker leases fail at max attempts and only requeue recovers them", async () => {
  await withDatabase(async (admin, app) => {
    const { store, run } = setup(app);

    await run(async () => {
      await store.outbox.enqueue(message("msg-dead-worker"));
      await store.outbox.addDelivery({ messageId: "msg-dead-worker", consumer: "accounting" });
    });

    const first = await run(() =>
      store.outbox.claim({
        consumer: "accounting",
        worker: "worker-1",
        limit: 10,
        leaseMs: 50,
        maxAttempts: 2,
      }),
    );
    assert.equal(first.length, 1);
    await sleep(90);
    const second = await run(() =>
      store.outbox.claim({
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

    assert.deepEqual(
      await run(() =>
        store.outbox.claim({
          consumer: "accounting",
          worker: "worker-3",
          limit: 10,
          leaseMs: 60_000,
          maxAttempts: 2,
        }),
      ),
      [],
    );
    assert.equal(
      await run(() =>
        store.outbox.markDone({
          messageId: "msg-dead-worker",
          consumer: "accounting",
          claimId: second[0].claimId,
        }),
      ),
      false,
    );
    const failed = await admin.query(
      "select status, last_error from warranty.outbox_delivery where message_id = 'msg-dead-worker'",
    );
    assert.equal(failed.rows[0].status, "failed");
    assert.equal(failed.rows[0].last_error, "lease expired after maximum attempts");
    const parent = await admin.query(
      "select status from warranty.outbox_message where id = 'msg-dead-worker'",
    );
    assert.equal(parent.rows[0].status, "failed");

    assert.equal(
      await run(() =>
        store.outbox.requeue({ messageId: "msg-dead-worker", consumer: "accounting" }),
      ),
      1,
    );
    const recovered = await run(() =>
      store.outbox.claim({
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

test("outbox: failure applies capped exponential backoff and exhausts attempts", async () => {
  await withDatabase(async (admin, app) => {
    const { store, run } = setup(app);

    await run(async () => {
      await store.outbox.enqueue(message("msg-retry"));
      await store.outbox.addDelivery({ messageId: "msg-retry", consumer: "accounting" });
    });
    const retryClaim = await run(() =>
      store.outbox.claim({
        consumer: "accounting",
        worker: "worker-1",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 3,
      }),
    );
    assert.equal(
      await run(() =>
        store.outbox.markFailed({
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
    const failure = await run(() =>
      store.outbox.markFailed({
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

    assert.deepEqual(
      await run(() =>
        store.outbox.claim({
          consumer: "accounting",
          worker: "worker-2",
          limit: 10,
          leaseMs: 60_000,
          maxAttempts: 3,
        }),
      ),
      [],
    );

    await run(async () => {
      await store.outbox.enqueue(message("msg-exhausted"));
      await store.outbox.addDelivery({ messageId: "msg-exhausted", consumer: "accounting" });
    });
    const exhaustedClaim = await run(() =>
      store.outbox.claim({
        consumer: "accounting",
        worker: "worker-1",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 1,
      }),
    );
    assert.equal(exhaustedClaim.length, 1);
    const exhausted = await run(() =>
      store.outbox.markFailed({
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
      "select status from warranty.outbox_delivery where message_id = 'msg-exhausted'",
    );
    assert.equal(status.rows[0].status, "failed");
    assert.deepEqual(
      await run(() =>
        store.outbox.claim({
          consumer: "accounting",
          worker: "worker-2",
          limit: 10,
          leaseMs: 60_000,
          maxAttempts: 1,
        }),
      ),
      [],
    );
    assert.equal(
      await run(() => store.outbox.requeue({ messageId: "msg-exhausted", consumer: "accounting" })),
      1,
    );
    assert.equal(
      await run(() => store.outbox.requeue({ messageId: "msg-exhausted", consumer: "accounting" })),
      0,
    );
    const reopened = await run(() =>
      store.outbox.claim({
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

test("outbox: lowering maxAttempts fails exhausted pending deliveries until manual requeue", async () => {
  await withDatabase(async (admin, app) => {
    const { store, run } = setup(app);
    const messageId = "msg-pending-exhausted";
    await run(() => store.outbox.enqueue(message(messageId)));
    await run(() => store.outbox.addDelivery({ messageId, consumer: "accounting" }));

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const claimed = await run(() =>
        store.outbox.claim({
          consumer: "accounting",
          worker: `worker-${attempt}`,
          limit: 10,
          leaseMs: 60_000,
          maxAttempts: 5,
        }),
      );
      assert.equal(claimed.length, 1);
      assert.equal(claimed[0].attempts, attempt);
      const failed = await run(() =>
        store.outbox.markFailed({
          messageId,
          consumer: "accounting",
          claimId: claimed[0].claimId,
          error: `offline-${attempt}`,
          maxAttempts: 5,
          baseDelayMs: 0,
          maxDelayMs: 0,
        }),
      );
      assert.equal(failed.status, "pending");
      assert.equal(failed.attempts, attempt);
    }

    const blocked = await run(() =>
      store.outbox.claim({
        consumer: "accounting",
        worker: "worker-lowered",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 3,
      }),
    );
    assert.deepEqual(blocked, []);
    const delivery = await admin.query(
      `select status, attempts, last_error from warranty.outbox_delivery
        where message_id = $1`,
      [messageId],
    );
    assert.deepEqual(delivery.rows[0], {
      status: "failed",
      attempts: 4,
      last_error: "offline-4",
    });
    const parent = await admin.query("select status from warranty.outbox_message where id = $1", [
      messageId,
    ]);
    assert.equal(parent.rows[0].status, "failed");
    assert.deepEqual(
      await run(() =>
        store.outbox.claim({
          consumer: "accounting",
          worker: "worker-lowered-2",
          limit: 10,
          leaseMs: 60_000,
          maxAttempts: 3,
        }),
      ),
      [],
    );
    assert.equal(await run(() => store.outbox.requeue({ messageId, consumer: "accounting" })), 1);
    const requeued = await admin.query(
      `select status, attempts, last_error, available_at <= now() as ready
         from warranty.outbox_delivery where message_id = $1`,
      [messageId],
    );
    assert.deepEqual(requeued.rows[0], {
      status: "pending",
      attempts: 0,
      last_error: null,
      ready: true,
    });
    const recovered = await run(() =>
      store.outbox.claim({
        consumer: "accounting",
        worker: "worker-recovered",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 3,
      }),
    );
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].messageId, messageId);
    assert.equal(recovered[0].attempts, 1);
  });
});

test("outbox: stale exhausted cleanup respects the claim batch limit", async () => {
  await withDatabase(async (admin, app) => {
    const { store, run } = setup(app);
    const messageIds = ["msg-stale-a", "msg-stale-b"];
    for (const messageId of messageIds) {
      await run(() => store.outbox.enqueue(message(messageId)));
      await run(() => store.outbox.addDelivery({ messageId, consumer: "accounting" }));
    }
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const claimed = await run(() =>
        store.outbox.claim({
          consumer: "accounting",
          worker: `worker-${attempt}`,
          limit: 10,
          leaseMs: 60_000,
          maxAttempts: 3,
        }),
      );
      assert.equal(claimed.length, 2);
      for (const target of claimed) {
        assert.equal(target.attempts, attempt);
        const failed = await run(() =>
          store.outbox.markFailed({
            messageId: target.messageId,
            consumer: "accounting",
            claimId: target.claimId,
            error: "offline",
            maxAttempts: 3,
            baseDelayMs: 0,
            maxDelayMs: 0,
          }),
        );
        assert.equal(failed.status, "pending");
      }
    }

    const firstSweep = await run(() =>
      store.outbox.claim({
        consumer: "accounting",
        worker: "worker-sweep-1",
        limit: 1,
        leaseMs: 60_000,
        maxAttempts: 2,
      }),
    );
    assert.deepEqual(firstSweep, []);
    let rows = await admin.query(
      `select message_id, status from warranty.outbox_delivery
        where message_id = any($1::text[]) order by message_id`,
      [messageIds],
    );
    assert.deepEqual(rows.rows, [
      { message_id: "msg-stale-a", status: "failed" },
      { message_id: "msg-stale-b", status: "pending" },
    ]);

    const secondSweep = await run(() =>
      store.outbox.claim({
        consumer: "accounting",
        worker: "worker-sweep-2",
        limit: 1,
        leaseMs: 60_000,
        maxAttempts: 2,
      }),
    );
    assert.deepEqual(secondSweep, []);
    rows = await admin.query(
      `select message_id, status from warranty.outbox_delivery
        where message_id = any($1::text[]) order by message_id`,
      [messageIds],
    );
    assert.deepEqual(rows.rows, [
      { message_id: "msg-stale-a", status: "failed" },
      { message_id: "msg-stale-b", status: "failed" },
    ]);
  });
});

test("outbox: multi-consumer parent summary follows independent deliveries and requeue", async () => {
  await withDatabase(async (admin, app) => {
    const { store, run } = setup(app);

    await run(async () => {
      await store.outbox.enqueue(message("msg-multi"));
      await store.outbox.addDelivery({ messageId: "msg-multi", consumer: "accounting" });
      await store.outbox.addDelivery({ messageId: "msg-multi", consumer: "treasury" });
    });
    const initial = await admin.query(
      "select status from warranty.outbox_message where id = 'msg-multi'",
    );
    assert.equal(initial.rows[0].status, "processing");

    for (const consumer of ["accounting", "treasury"]) {
      const claimed = await run(() =>
        store.outbox.claim({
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
          await run(() =>
            store.outbox.markDone({
              messageId: "msg-multi",
              consumer,
              claimId: claimed[0].claimId,
            }),
          ),
          true,
        );
      } else {
        const failed = await run(() =>
          store.outbox.markFailed({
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
      "select status from warranty.outbox_message where id = 'msg-multi'",
    );
    assert.equal(failedSummary.rows[0].status, "failed");

    assert.equal(await run(() => store.outbox.requeue({ messageId: "msg-multi" })), 1);
    const afterRequeue = await admin.query(
      "select status from warranty.outbox_message where id = 'msg-multi'",
    );
    assert.equal(afterRequeue.rows[0].status, "processing");

    const claimed = await run(() =>
      store.outbox.claim({
        consumer: "treasury",
        worker: "worker-treasury",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 1,
      }),
    );
    assert.equal(claimed.length, 1);
    assert.equal(
      await run(() =>
        store.outbox.markDone({
          messageId: "msg-multi",
          consumer: "treasury",
          claimId: claimed[0].claimId,
        }),
      ),
      true,
    );
    const doneSummary = await admin.query(
      "select status from warranty.outbox_message where id = 'msg-multi'",
    );
    assert.equal(doneSummary.rows[0].status, "done");

    await run(async () => {
      await store.outbox.enqueue(message("msg-concurrent"));
      await store.outbox.addDelivery({ messageId: "msg-concurrent", consumer: "accounting" });
      await store.outbox.addDelivery({ messageId: "msg-concurrent", consumer: "treasury" });
    });
    const claims = {};
    for (const consumer of ["accounting", "treasury"]) {
      const claimedOne = await run(() =>
        store.outbox.claim({
          consumer,
          worker: `worker-${consumer}`,
          limit: 10,
          leaseMs: 60_000,
          maxAttempts: 1,
        }),
      );
      assert.equal(claimedOne.length, 1);
      claims[consumer] = claimedOne[0];
    }
    const finished = await Promise.all(
      ["accounting", "treasury"].map((consumer) =>
        run(() =>
          store.outbox.markDone({
            messageId: "msg-concurrent",
            consumer,
            claimId: claims[consumer].claimId,
          }),
        ),
      ),
    );
    assert.deepEqual(finished, [true, true]);
    const concurrentSummary = await admin.query(
      "select status from warranty.outbox_message where id = 'msg-concurrent'",
    );
    assert.equal(concurrentSummary.rows[0].status, "done");
    const deliveries = await admin.query(
      `select consumer, status from warranty.outbox_delivery
        where message_id = 'msg-concurrent' order by consumer`,
    );
    assert.deepEqual(deliveries.rows, [
      { consumer: "accounting", status: "done" },
      { consumer: "treasury", status: "done" },
    ]);
  });
});

test("outbox: grant commands emit versioned events only for created facts and keep distinct keys", async () => {
  await withDatabase(async (admin, app) => {
    const { store } = setup(app);
    const grants = new GrantCommands(store, {
      idGenerator: createIds("grant"),
      clock: fixedClock(),
    });
    const policies = new PolicyCommands(store, { idGenerator: createIds("policy") });

    const manualInput = {
      id: "grant-events",
      direction: "issued",
      subject: { kind: "quantity", sellableId: "sellable-1", quantity: "2.50" },
      counterpartyId: "counterparty-1",
      snapshot: customSnapshot(),
      actorId: "actor-manual",
      reason: "alta manual",
      idempotencyKey: "manual-events-1",
      recordedAt: "2026-05-01T10:00:00.000Z",
    };
    await grants.registerCustomGrant(manualInput);
    await grants.registerCustomGrant({ ...manualInput, recordedAt: "2026-05-02T00:00:00.000Z" });

    let rows = await admin.query(
      `select id, producer, topic, aggregate_id, idempotency_key, payload, status
         from warranty.outbox_message where company_id = 'company-a' order by id`,
    );
    assert.equal(rows.rows.length, 1);
    assert.equal(rows.rows[0].id, "grant-registered:grant-events");
    assert.equal(rows.rows[0].producer, "warranty");
    assert.equal(rows.rows[0].topic, "warranty.grant-registered");
    assert.equal(rows.rows[0].aggregate_id, "grant-events");
    assert.equal(rows.rows[0].idempotency_key, "grant:grant-events:registered");
    assert.equal(rows.rows[0].payload.payloadVersion, 1);
    assert.equal(rows.rows[0].payload.origin, "manual");
    assert.deepEqual(rows.rows[0].payload.subject, {
      kind: "quantity",
      sellableId: "sellable-1",
      quantity: "2.50",
    });
    assert.deepEqual(rows.rows[0].payload.snapshotRef, {
      schemaVersion: 1,
      tracking: "quantity",
    });
    assert.equal(rows.rows[0].status, "pending");

    await grants.activateGrant({
      grantId: "grant-events",
      startsAt: null,
      pendingReason: "waiting",
      actorId: "actor-manual",
      reason: "activacion",
      idempotencyKey: "act-pending",
      recordedAt: "2026-05-02T00:00:00.000Z",
    });
    rows = await admin.query(
      `select id from warranty.outbox_message where company_id = 'company-a' order by id`,
    );
    assert.equal(rows.rows.length, 1);

    const activated = await grants.activateGrant({
      grantId: "grant-events",
      startsAt: "2026-05-10T00:00:00.000Z",
      actorId: "actor-manual",
      reason: "activacion",
      idempotencyKey: "act-complete",
      recordedAt: "2026-05-03T00:00:00.000Z",
    });
    const activationId = activated.history.activations[1].id;
    rows = await admin.query(
      `select id, topic, aggregate_id, idempotency_key, payload
         from warranty.outbox_message where company_id = 'company-a' order by id`,
    );
    assert.equal(rows.rows.length, 2);
    const activatedRow = rows.rows.find((row) => row.id.startsWith("grant-activated:"));
    assert.equal(activatedRow.id, `grant-activated:grant-events:${activationId}`);
    assert.equal(activatedRow.topic, "warranty.grant-activated");
    assert.equal(activatedRow.aggregate_id, "grant-events");
    assert.equal(activatedRow.idempotency_key, `grant:grant-events:activated:${activationId}`);
    assert.deepEqual(activatedRow.payload, {
      payloadVersion: 1,
      grantId: "grant-events",
      activationId,
      trigger: "manual",
      startsAt: "2026-05-10T00:00:00.000Z",
      endsAt: "2026-06-10T00:00:00.000Z",
      recordedAt: "2026-05-03T00:00:00.000Z",
    });

    await grants.activateGrant({
      grantId: "grant-events",
      startsAt: "2026-05-10T00:00:00.000Z",
      actorId: "actor-manual",
      reason: "activacion",
      idempotencyKey: "act-complete",
      recordedAt: "2026-05-04T00:00:00.000Z",
    });
    rows = await admin.query(
      "select count(*)::int as count from warranty.outbox_message where company_id = 'company-a'",
    );
    assert.equal(rows.rows[0].count, 2);

    const cancelled = await grants.cancelGrant({
      grantId: "grant-events",
      actorId: "actor-cancel",
      reason: "anulacion autorizada",
      idempotencyKey: "cancel-1",
      recordedAt: "2026-05-11T00:00:00.000Z",
    });
    const cancellationId = cancelled.history.cancellation.id;
    await grants.cancelGrant({
      grantId: "grant-events",
      actorId: "actor-cancel",
      reason: "anulacion autorizada",
      idempotencyKey: "cancel-1",
      recordedAt: "2026-05-12T00:00:00.000Z",
    });
    rows = await admin.query(
      `select id, topic, idempotency_key, payload
         from warranty.outbox_message where company_id = 'company-a' order by id`,
    );
    assert.equal(rows.rows.length, 3);
    const cancelledRow = rows.rows.find((row) => row.id.startsWith("grant-cancelled:"));
    assert.equal(cancelledRow.id, `grant-cancelled:grant-events:${cancellationId}`);
    assert.equal(cancelledRow.topic, "warranty.grant-cancelled");
    assert.equal(cancelledRow.idempotency_key, `grant:grant-events:cancelled:${cancellationId}`);
    assert.deepEqual(cancelledRow.payload, {
      payloadVersion: 1,
      grantId: "grant-events",
      cancellationId,
      actorId: "actor-cancel",
      reason: "anulacion autorizada",
      recordedAt: "2026-05-11T00:00:00.000Z",
    });

    await policies.createPolicy({
      id: "policy-outbox",
      name: "Standard 1 month",
      description: "Cobertura base",
      direction: "issued",
      startsOn: "delivery",
      term: { length: 1, unit: "month" },
      coverage: {
        description: "Falla mecanica cubierta",
        inclusions: ["Repuesto"],
        exclusions: ["Golpe"],
      },
      replacementPolicy: "remaining",
    });
    await policies.createPolicySnapshot({ policyId: "policy-outbox", tracking: "quantity" });
    for (const [lineId, grantId] of [
      ["line-a", "grant-doc-a"],
      ["line-b", "grant-doc-b"],
    ]) {
      await grants.registerGrant({
        id: grantId,
        direction: "issued",
        subject: { kind: "quantity", sellableId: "sellable-1", quantity: "1" },
        counterpartyId: "counterparty-1",
        snapshot: {
          source: "policy",
          policyId: "policy-outbox",
          policyVersion: 1,
          tracking: "quantity",
        },
        sourceFact: {
          producer: "billing",
          factKind: "product-delivery",
          factId: "delivery-shared",
          sourceDocumentId: "doc-shared",
          sourceLineId: lineId,
        },
        recordedAt: "2026-05-01T10:00:00.000Z",
      });
    }
    const distinct = await admin.query(
      `select idempotency_key from warranty.outbox_message
        where aggregate_id in ('grant-doc-a', 'grant-doc-b')
        order by idempotency_key`,
    );
    assert.deepEqual(
      distinct.rows.map((row) => row.idempotency_key),
      ["grant:grant-doc-a:registered", "grant:grant-doc-b:registered"],
    );
  });
});

test("outbox: failed grant transaction rolls back fact, idempotency and outbox together", async () => {
  await withDatabase(async (admin, app) => {
    const { store, run } = setup(app);
    const grants = new GrantCommands(store, {
      idGenerator: createIds("grant"),
      clock: fixedClock(),
    });

    await run(() =>
      store.outbox.enqueue({
        id: "grant-registered:atomic-grant",
        topic: "warranty.grant-registered",
        aggregateId: "atomic-grant",
        idempotencyKey: "grant:atomic-grant:registered",
        payload: { payloadVersion: 1 },
      }),
    );
    await assert.rejects(
      () =>
        grants.registerCustomGrant({
          id: "atomic-grant",
          direction: "issued",
          subject: { kind: "quantity", sellableId: "sellable-1", quantity: "1" },
          counterpartyId: "counterparty-1",
          snapshot: customSnapshot(),
          actorId: "actor-manual",
          reason: "alta",
          idempotencyKey: "atomic-key",
          recordedAt: "2026-05-01T10:00:00.000Z",
        }),
      (error) => error instanceof OutboxError && error.code === "OUTBOX_DUPLICATE_MESSAGE",
    );
    const counts = await admin.query(
      `select (select count(*)::int from warranty.grants where id = 'atomic-grant') as grants,
              (select count(*)::int from warranty.outbox_message) as messages,
              (select count(*)::int from warranty.idempotency_keys) as keys`,
    );
    assert.deepEqual(counts.rows[0], { grants: 0, messages: 1, keys: 0 });
  });
});

test("outbox: RLS isolates companies, coordinator reads all without BYPASSRLS and scope comes from the row", async () => {
  await withDatabase(
    async (admin, app) => {
      const companyA = setup(app, "company-a");
      const companyB = setup(app, "company-b");
      await companyA.run(async () => {
        await companyA.store.outbox.enqueue(message("msg-a"));
        await companyA.store.outbox.addDelivery({ messageId: "msg-a", consumer: "accounting" });
      });
      await companyB.run(async () => {
        await companyB.store.outbox.enqueue(message("msg-b"));
        await companyB.store.outbox.addDelivery({ messageId: "msg-b", consumer: "accounting" });
      });

      const probe = await app.connect();
      try {
        for (const table of ["warranty.outbox_message", "warranty.outbox_delivery"]) {
          const counted = await probe.query(`select count(*)::int as count from ${table}`);
          assert.equal(counted.rows[0].count, 0, `${table} without context`);
        }
      } finally {
        probe.release();
      }

      const withA = await app.connect();
      try {
        await withA.query("begin");
        await withA.query("select set_config('app.company_id', $1, true)", ["company-a"]);
        const visible = await withA.query("select id from warranty.outbox_message order by id");
        assert.deepEqual(visible.rows, [{ id: "msg-a" }]);
        const visibleDeliveries = await withA.query(
          "select message_id from warranty.outbox_delivery order by message_id",
        );
        assert.deepEqual(visibleDeliveries.rows, [{ message_id: "msg-a" }]);
        await withA.query("savepoint expected_error");
        await assert.rejects(
          withA.query(
            `insert into warranty.outbox_message
               (company_id, producer, id, topic, aggregate_id, payload, idempotency_key)
             values ('company-b', 'warranty', 'forged', 'warranty.test-event', 'agg',
                     '{"payloadVersion":1}'::jsonb, 'fact:forged')`,
          ),
          (error) => error.code === "42501",
        );
        await withA.query("rollback to savepoint expected_error");
        await withA.query("rollback");
      } finally {
        withA.release();
      }

      const role = await admin.query(
        `select rolbypassrls, rolsuper, rolcanlogin
           from pg_roles where rolname = 'erp_outbox_coordinator'`,
      );
      assert.deepEqual(role.rows[0], {
        rolbypassrls: false,
        rolsuper: false,
        rolcanlogin: false,
      });
      for (const table of ["outbox_message", "outbox_delivery"]) {
        const owner = await admin.query(
          "select tableowner from pg_tables where schemaname = 'warranty' and tablename = $1",
          [table],
        );
        assert.notEqual(owner.rows[0].tableowner, appRole);
      }

      const coordinator = await admin.connect();
      let deliveries;
      try {
        await coordinator.query("begin");
        await coordinator.query("set local role erp_outbox_coordinator");
        const current = await coordinator.query("select current_user as role");
        assert.equal(current.rows[0].role, "erp_outbox_coordinator");
        const messages = await coordinator.query(
          `select company_id, id from warranty.outbox_message order by company_id, id`,
        );
        assert.deepEqual(messages.rows, [
          { company_id: "company-a", id: "msg-a" },
          { company_id: "company-b", id: "msg-b" },
        ]);
        const deliveryRows = await coordinator.query(
          `select company_id, producer, message_id, consumer
             from warranty.outbox_delivery order by company_id`,
        );
        deliveries = deliveryRows.rows;
        assert.deepEqual(deliveries, [
          {
            company_id: "company-a",
            producer: "warranty",
            message_id: "msg-a",
            consumer: "accounting",
          },
          {
            company_id: "company-b",
            producer: "warranty",
            message_id: "msg-b",
            consumer: "accounting",
          },
        ]);
        await coordinator.query("commit");
      } finally {
        coordinator.release();
      }

      // El consumidor arma su CompanyScope desde la fila y solo reclama su empresa.
      for (const row of deliveries) {
        const scoped = setup(app, row.company_id);
        const claimed = await scoped.run(() =>
          scoped.store.outbox.claim({
            consumer: row.consumer,
            worker: `worker-${row.company_id}`,
            limit: 10,
            leaseMs: 60_000,
            maxAttempts: 3,
          }),
        );
        assert.equal(claimed.length, 1);
        assert.equal(claimed[0].companyId, row.company_id);
        assert.equal(claimed[0].messageId, row.message_id);
      }
    },
    { max: 1 },
  );
});
