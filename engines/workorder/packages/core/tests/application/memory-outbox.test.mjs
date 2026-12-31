import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryWorkOrderStore } from "../../dist/index.js";
import { OPENED, other, scope } from "./support.mjs";

const message = (extra = {}) => ({
  producer: "workorder",
  messageId: "m1",
  topic: "workorder.test",
  companyId: "c1",
  aggregateId: "o1",
  idempotencyKey: "k1",
  payloadVersion: 1,
  payload: { payloadVersion: 1, nested: { list: ["a"] } },
  ...extra,
});

function store() {
  const memory = createMemoryWorkOrderStore({ clock: { now: () => new Date(OPENED) } });
  const enqueue = (entry, who = scope) =>
    memory.unitOfWork.run(who, (tx) => tx.outbox.enqueue(entry));
  return { enqueue, list: (who = scope) => memory.listOutboxMessages(who) };
}

async function rejects(extra, name) {
  const { enqueue, list } = store();
  await assert.rejects(enqueue(message(extra)), { name });
  assert.deepEqual(list(), []);
}

test("outbox: the payload is an object with a positive payloadVersion matching the envelope", async () => {
  for (const extra of [
    { payload: {} },
    { payload: null },
    { payload: ["a"] },
    { payload: { payloadVersion: "1" } },
    { payload: { payloadVersion: 2 } },
    { payloadVersion: 0, payload: { payloadVersion: 0 } },
    { payloadVersion: 1.5, payload: { payloadVersion: 1.5 } },
  ]) {
    await rejects(extra, "InvalidOutboxPayloadError");
  }
});

test("outbox: the company is the transaction scope and the identifiers are not empty", async () => {
  for (const field of [
    "companyId",
    "producer",
    "messageId",
    "topic",
    "aggregateId",
    "idempotencyKey",
  ]) {
    await rejects({ [field]: "" }, "InvalidOutboxRequestError");
  }
  await rejects({ companyId: "c2" }, "InvalidOutboxRequestError");
});

test("outbox: a topic and idempotency key are unique per company", async () => {
  const { enqueue, list } = store();
  await enqueue(message());
  for (const extra of [{ messageId: "m2" }, { idempotencyKey: "k2" }]) {
    await assert.rejects(enqueue(message(extra)), { name: "OutboxDuplicateMessageError" });
  }
  assert.equal(list().length, 1);

  await enqueue(message({ messageId: "m2", topic: "workorder.other" }));
  await enqueue(message({ messageId: "m3", idempotencyKey: "k3" }));
  await enqueue(message({ producer: "another", idempotencyKey: "k4" }));
  await enqueue(message({ companyId: "c2" }), other);
  assert.equal(list().length, 4);
  assert.equal(list(other).length, 1);
});

test("outbox: nested payloads are copied on write and on read", async () => {
  const { enqueue, list } = store();
  const entry = message();
  await enqueue(entry);
  entry.payload.nested.list.push("written");
  list()[0].payload.nested.list.push("read");
  list()[0].createdAt.setTime(0);
  assert.deepEqual(list()[0].payload, { payloadVersion: 1, nested: { list: ["a"] } });
  assert.deepEqual(list()[0].createdAt, OPENED);
});
