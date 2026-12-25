import test from "node:test";
import assert from "node:assert/strict";
import { CompanyScope, InMemoryWarrantyPolicyStore, OutboxError } from "../../dist/index.js";

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function setup(companyId = "company-a") {
  const scope = new CompanyScope(companyId, "scope-actor");
  const store = new InMemoryWarrantyPolicyStore(scope);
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

function assertOutboxError(code, name) {
  return (error) => {
    assert.ok(error instanceof OutboxError);
    assert.equal(error.code, code);
    assert.equal(error.name, name);
    return true;
  };
}

test("outbox: validates request fields, payloadVersion and duplicates", async () => {
  const { store, run } = setup();

  for (const [field, value] of [
    ["id", ""],
    ["topic", "   "],
    ["aggregateId", ""],
    ["idempotencyKey", " "],
  ]) {
    await assert.rejects(
      () => run(() => store.outbox.enqueue(message("m", { [field]: value }))),
      assertOutboxError("INVALID_OUTBOX_REQUEST", "InvalidOutboxRequestError"),
    );
  }

  for (const payload of [
    { id: "no-version" },
    { payloadVersion: 0 },
    { payloadVersion: -1 },
    { payloadVersion: 1.5 },
    { payloadVersion: "1" },
    { payloadVersion: null },
    null,
    [],
  ]) {
    await assert.rejects(
      () => run(() => store.outbox.enqueue(message("m-bad", { payload }))),
      assertOutboxError("INVALID_OUTBOX_PAYLOAD", "InvalidOutboxPayloadError"),
    );
  }

  await run(() => store.outbox.enqueue(message("msg-1")));
  let messages = store.outbox.listMessages();
  assert.equal(messages.length, 1);
  assert.equal(messages[0].status, "pending");

  await assert.rejects(
    () => run(() => store.outbox.enqueue(message("msg-1"))),
    assertOutboxError("OUTBOX_DUPLICATE_MESSAGE", "OutboxDuplicateMessageError"),
  );
  await assert.rejects(
    () =>
      run(() =>
        store.outbox.enqueue(
          message("msg-2", {
            topic: "warranty.test-event",
            idempotencyKey: "fact:msg-1",
          }),
        ),
      ),
    assertOutboxError("OUTBOX_DUPLICATE_MESSAGE", "OutboxDuplicateMessageError"),
  );

  await assert.rejects(
    () => run(() => store.outbox.addDelivery({ messageId: "missing", consumer: "accounting" })),
    assertOutboxError("OUTBOX_MESSAGE_NOT_FOUND", "OutboxMessageNotFoundError"),
  );

  await run(() => store.outbox.addDelivery({ messageId: "msg-1", consumer: "accounting" }));
  await run(() => store.outbox.addDelivery({ messageId: "msg-1", consumer: "accounting" }));
  assert.equal(store.outbox.listDeliveries().length, 1);
  messages = store.outbox.listMessages();
  assert.equal(messages[0].status, "processing");

  await assert.rejects(
    () =>
      run(() =>
        store.outbox.claim({
          consumer: "accounting",
          worker: "worker-1",
          limit: 0,
          leaseMs: 100,
          maxAttempts: 3,
        }),
      ),
    assertOutboxError("INVALID_OUTBOX_REQUEST", "InvalidOutboxRequestError"),
  );
  await assert.rejects(
    () =>
      run(() =>
        store.outbox.markFailed({
          messageId: "msg-1",
          consumer: "accounting",
          claimId: "claim",
          error: "boom",
          maxAttempts: 2,
          baseDelayMs: 20,
          maxDelayMs: 10,
        }),
      ),
    assertOutboxError("INVALID_OUTBOX_REQUEST", "InvalidOutboxRequestError"),
  );
});

test("outbox: claim lease, renewal, conditional transitions and multi-consumer parent summary", async () => {
  const { store, run } = setup();
  await run(() => store.outbox.enqueue(message("msg-multi", { payload: { payloadVersion: 1 } })));
  await run(() => store.outbox.addDelivery({ messageId: "msg-multi", consumer: "accounting" }));
  await run(() => store.outbox.addDelivery({ messageId: "msg-multi", consumer: "treasury" }));
  assert.equal(store.outbox.listMessages()[0].status, "processing");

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
  assert.equal(delivery.messageId, "msg-multi");
  assert.equal(delivery.consumer, "accounting");
  assert.deepEqual(delivery.payload, { payloadVersion: 1 });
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
      store.outbox.renewLease({
        messageId: "msg-multi",
        consumer: "accounting",
        claimId: "wrong",
        leaseMs: 120_000,
      }),
    ),
    null,
  );
  const renewed = await run(() =>
    store.outbox.renewLease({
      messageId: "msg-multi",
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
        messageId: "msg-multi",
        consumer: "accounting",
        claimId: "wrong",
      }),
    ),
    false,
  );
  assert.equal(
    await run(() =>
      store.outbox.markDone({
        messageId: "msg-multi",
        consumer: "accounting",
        claimId: delivery.claimId,
      }),
    ),
    true,
  );
  assert.equal(
    await run(() =>
      store.outbox.markDone({
        messageId: "msg-multi",
        consumer: "accounting",
        claimId: delivery.claimId,
      }),
    ),
    false,
  );
  assert.equal(store.outbox.listMessages()[0].status, "processing");

  const treasuryClaim = await run(() =>
    store.outbox.claim({
      consumer: "treasury",
      worker: "worker-treasury",
      limit: 10,
      leaseMs: 60_000,
      maxAttempts: 2,
    }),
  );
  assert.equal(treasuryClaim.length, 1);
  assert.equal(
    await run(() =>
      store.outbox.markFailed({
        messageId: "msg-multi",
        consumer: "treasury",
        claimId: "wrong",
        error: "ignored",
        maxAttempts: 2,
        baseDelayMs: 5,
        maxDelayMs: 10,
      }),
    ),
    null,
  );
  const firstFailure = await run(() =>
    store.outbox.markFailed({
      messageId: "msg-multi",
      consumer: "treasury",
      claimId: treasuryClaim[0].claimId,
      error: "treasury down",
      maxAttempts: 2,
      baseDelayMs: 5,
      maxDelayMs: 10,
    }),
  );
  assert.equal(firstFailure.status, "pending");
  assert.equal(firstFailure.attempts, 1);
  assert.equal(firstFailure.lastError, "treasury down");
  assert.equal(store.outbox.listMessages()[0].status, "processing");
  assert.equal(
    await run(() => store.outbox.requeue({ messageId: "msg-multi", consumer: "treasury" })),
    0,
  );

  await sleep(15);
  const retry = await run(() =>
    store.outbox.claim({
      consumer: "treasury",
      worker: "worker-treasury-2",
      limit: 10,
      leaseMs: 60_000,
      maxAttempts: 2,
    }),
  );
  assert.equal(retry.length, 1);
  assert.equal(retry[0].attempts, 2);
  const exhausted = await run(() =>
    store.outbox.markFailed({
      messageId: "msg-multi",
      consumer: "treasury",
      claimId: retry[0].claimId,
      error: "treasury still down",
      maxAttempts: 2,
      baseDelayMs: 5,
      maxDelayMs: 10,
    }),
  );
  assert.equal(exhausted.status, "failed");
  assert.equal(exhausted.attempts, 2);
  assert.equal(store.outbox.listMessages()[0].status, "failed");

  assert.equal(
    await run(() => store.outbox.requeue({ messageId: "msg-multi", consumer: "treasury" })),
    1,
  );
  assert.equal(store.outbox.listMessages()[0].status, "processing");
  const recovered = await run(() =>
    store.outbox.claim({
      consumer: "treasury",
      worker: "worker-treasury-3",
      limit: 10,
      leaseMs: 60_000,
      maxAttempts: 1,
    }),
  );
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].attempts, 1);
  assert.equal(
    await run(() =>
      store.outbox.markDone({
        messageId: "msg-multi",
        consumer: "treasury",
        claimId: recovered[0].claimId,
      }),
    ),
    true,
  );
  assert.equal(store.outbox.listMessages()[0].status, "done");
});

test("outbox: concurrent claims skip locked deliveries and stale leases fail at max attempts", async () => {
  const { store, run } = setup();
  await run(() => store.outbox.enqueue(message("msg-concurrent")));
  await run(() =>
    store.outbox.addDelivery({ messageId: "msg-concurrent", consumer: "accounting" }),
  );

  const concurrent = await Promise.all([
    run(() =>
      store.outbox.claim({
        consumer: "accounting",
        worker: "worker-1",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 3,
      }),
    ),
    run(() =>
      store.outbox.claim({
        consumer: "accounting",
        worker: "worker-2",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 3,
      }),
    ),
  ]);
  assert.equal(concurrent.flat().length, 1);
  assert.deepEqual(concurrent.map((entry) => entry.length).toSorted(), [0, 1]);

  await run(() => store.outbox.enqueue(message("msg-dead")));
  await run(() => store.outbox.addDelivery({ messageId: "msg-dead", consumer: "accounting" }));
  const firstClaim = await run(() =>
    store.outbox.claim({
      consumer: "accounting",
      worker: "worker-1",
      limit: 10,
      leaseMs: 20,
      maxAttempts: 2,
    }),
  );
  assert.equal(firstClaim.length, 1);
  await sleep(35);
  const secondClaim = await run(() =>
    store.outbox.claim({
      consumer: "accounting",
      worker: "worker-2",
      limit: 10,
      leaseMs: 20,
      maxAttempts: 2,
    }),
  );
  assert.equal(secondClaim.length, 1);
  assert.equal(secondClaim[0].attempts, 2);
  assert.notEqual(secondClaim[0].claimId, firstClaim[0].claimId);
  await sleep(35);

  const exhausted = await run(() =>
    store.outbox.claim({
      consumer: "accounting",
      worker: "worker-3",
      limit: 10,
      leaseMs: 60_000,
      maxAttempts: 2,
    }),
  );
  assert.deepEqual(exhausted, []);
  assert.equal(
    await run(() =>
      store.outbox.markDone({
        messageId: "msg-dead",
        consumer: "accounting",
        claimId: secondClaim[0].claimId,
      }),
    ),
    false,
  );
  assert.equal(
    await run(() =>
      store.outbox.renewLease({
        messageId: "msg-dead",
        consumer: "accounting",
        claimId: firstClaim[0].claimId,
        leaseMs: 60_000,
      }),
    ),
    null,
  );
  const deadMessage = store.outbox.listMessages().find((entry) => entry.id === "msg-dead");
  assert.equal(deadMessage.status, "failed");

  assert.equal(
    await run(() => store.outbox.requeue({ messageId: "msg-dead", consumer: "accounting" })),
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

test("outbox: exponential backoff is capped and failed deliveries recover only by manual requeue", async () => {
  const { store, run } = setup();
  await run(() => store.outbox.enqueue(message("msg-retry")));
  await run(() => store.outbox.addDelivery({ messageId: "msg-retry", consumer: "accounting" }));

  const claimFor = (maxAttempts) =>
    run(() =>
      store.outbox.claim({
        consumer: "accounting",
        worker: "worker-1",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts,
      }),
    );
  const failWith = (claimId, maxAttempts, baseDelayMs, maxDelayMs) =>
    run(() =>
      store.outbox.markFailed({
        messageId: "msg-retry",
        consumer: "accounting",
        claimId,
        error: "offline",
        maxAttempts,
        baseDelayMs,
        maxDelayMs,
      }),
    );

  const firstClaim = await claimFor(3);
  const beforeFirst = Date.now();
  const first = await failWith(firstClaim[0].claimId, 3, 25, 40);
  assert.equal(first.status, "pending");
  assert.equal(first.attempts, 1);
  assert.ok(first.availableAt.getTime() >= beforeFirst + 20);
  assert.deepEqual(await claimFor(3), []);

  await sleep(40);
  const secondClaim = await claimFor(3);
  assert.equal(secondClaim.length, 1);
  assert.equal(secondClaim[0].attempts, 2);
  const beforeSecond = Date.now();
  const second = await failWith(secondClaim[0].claimId, 3, 25, 40);
  assert.equal(second.status, "pending");
  assert.equal(second.attempts, 2);
  // El backoff exponencial 25 * 2 = 50 se limita al tope de 40 ms.
  assert.ok(second.availableAt.getTime() >= beforeSecond + 35);
  assert.ok(second.availableAt.getTime() <= beforeSecond + 200);

  await sleep(55);
  const thirdClaim = await claimFor(3);
  assert.equal(thirdClaim.length, 1);
  assert.equal(thirdClaim[0].attempts, 3);
  const failed = await failWith(thirdClaim[0].claimId, 3, 25, 40);
  assert.equal(failed.status, "failed");
  assert.equal(failed.attempts, 3);
  assert.deepEqual(await claimFor(3), []);

  assert.equal(await run(() => store.outbox.requeue({ messageId: "msg-retry" })), 1);
  assert.equal(await run(() => store.outbox.requeue({ messageId: "msg-retry" })), 0);
  const reopened = await claimFor(3);
  assert.equal(reopened.length, 1);
  assert.equal(reopened[0].attempts, 1);
});
