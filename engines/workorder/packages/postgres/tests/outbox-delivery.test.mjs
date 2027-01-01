import test from "node:test";
import assert from "node:assert/strict";

import { PgOutboxDeliveryStore, PgSession } from "../dist/index.js";
import { coordinatorUrl, poolFor, withDatabase } from "./support/database.mjs";
import { other, postgresEnvironment, scope } from "./support/environment.mjs";

const message = (id = "m1", extra = {}) => ({
  producer: "workorder",
  messageId: id,
  topic: "workorder.order-closed",
  companyId: "c1",
  aggregateId: "o",
  idempotencyKey: id,
  payloadVersion: 1,
  payload: { payloadVersion: 1 },
  ...extra,
});
const routes = { "workorder.order-closed": ["accounting", "inventory"] };
const claimOf = (consumer, extra = {}) => ({
  consumer,
  worker: "w1",
  limit: 10,
  leaseMs: 60_000,
  maxAttempts: 3,
  ...extra,
});
const refOf = ({ producer, messageId, consumer, claimId }) => ({
  producer,
  messageId,
  consumer,
  claimId,
});
const failureOf = (claimed, extra = {}) => ({
  ...refOf(claimed),
  error: "boom",
  maxAttempts: 3,
  baseDelayMs: 0,
  maxDelayMs: 0,
  ...extra,
});

/** Productor con el rol de la aplicacion y coordinador con su rol dedicado. */
async function withCoordinator(work) {
  await withDatabase(async ({ app, admin }) => {
    const pool = poolFor(coordinatorUrl());
    const env = postgresEnvironment(app);
    const store = new PgOutboxDeliveryStore(new PgSession(pool));
    const enqueue = (value, who = scope) =>
      env.unitOfWork.run(who, (tx) => tx.outbox.enqueue(value));
    const states = async () =>
      (
        await admin.query(
          `select m.id, m.status as message, d.consumer, d.status, d.attempts, d.last_error
             from workorder.outbox_message m
             left join workorder.outbox_delivery d
               on d.company_id = m.company_id and d.producer = m.producer and d.message_id = m.id
            where m.company_id = 'c1'
            order by m.id, d.consumer`,
        )
      ).rows.map((row) => [
        row.id,
        row.message,
        row.consumer,
        row.status,
        row.attempts,
        row.last_error,
      ]);
    const expire = () =>
      admin.query(
        "update workorder.outbox_delivery set locked_until = now() - interval '1 second'",
      );
    try {
      await work({ store, enqueue, states, expire, admin, app, env, pool });
    } finally {
      await pool.end();
    }
  });
}

test("routing creates one delivery per consumer once and never changes routed messages", async () => {
  await withCoordinator(async ({ store, enqueue, states }) => {
    await enqueue(message("m1"));
    await enqueue(message("m2", { topic: "unrouted" }));
    const routed = await Promise.all([
      store.route(scope, { routes, limit: 10 }),
      store.route(scope, { routes, limit: 10 }),
    ]);
    assert.equal(routed[0] + routed[1], 1);
    const wider = { "workorder.order-closed": [...routes["workorder.order-closed"], "late"] };
    assert.equal(await store.route(scope, { routes: wider, limit: 10 }), 0);
    assert.deepEqual(await states(), [
      ["m1", "processing", "accounting", "pending", 0, null],
      ["m1", "processing", "inventory", "pending", 0, null],
      ["m2", "pending", null, null, null, null],
    ]);
  });
});

test("claims are exclusive, carry the envelope and close the parent only when all are done", async () => {
  await withCoordinator(async ({ store, enqueue, states }) => {
    await enqueue(message("m1"));
    await store.route(scope, { routes, limit: 10 });
    const concurrent = await Promise.all([
      store.claim(scope, claimOf("accounting")),
      store.claim(scope, claimOf("accounting", { worker: "w2" })),
    ]);
    assert.equal(concurrent.flat().length, 1);
    const [accounting] = concurrent.flat();
    const { claimId, lockedUntil, ...envelope } = accounting;
    assert.deepEqual(envelope, { ...message("m1"), consumer: "accounting", attempts: 1 });
    assert.ok(claimId && lockedUntil instanceof Date);

    const [inventory] = await store.claim(scope, claimOf("inventory"));
    const renewed = await store.renewLease(scope, { ...refOf(accounting), leaseMs: 120_000 });
    assert.ok(renewed > lockedUntil);
    const stale = { ...refOf(accounting), claimId: inventory.claimId };
    assert.equal(await store.markDone(scope, stale), false);
    assert.equal(await store.renewLease(scope, { ...stale, leaseMs: 1 }), null);
    assert.equal(await store.markFailed(scope, failureOf(stale)), null);

    const both = await Promise.all([
      store.markDone(scope, refOf(accounting)),
      store.markDone(scope, refOf(inventory)),
    ]);
    assert.deepEqual(both, [true, true]);
    assert.deepEqual(await states(), [
      ["m1", "done", "accounting", "done", 1, null],
      ["m1", "done", "inventory", "done", 1, null],
    ]);
    assert.deepEqual(await store.claim(scope, claimOf("accounting")), []);
  });
});

test("an expired lease consumes attempts until the delivery fails", async () => {
  await withCoordinator(async ({ store, enqueue, states, expire }) => {
    await enqueue(message("m1"));
    await store.route(scope, { routes: { "workorder.order-closed": ["inventory"] }, limit: 10 });
    const claims = [];
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const [claimed] = await store.claim(scope, claimOf("inventory"));
      assert.equal(claimed.attempts, attempt);
      claims.push(claimed);
      await expire();
    }
    assert.equal(new Set(claims.map((claimed) => claimed.claimId)).size, 3);
    assert.equal(await store.markDone(scope, refOf(claims[0])), false);
    assert.deepEqual(await store.claim(scope, claimOf("inventory")), []);
    assert.deepEqual(await states(), [
      ["m1", "failed", "inventory", "failed", 3, "lease expired after maximum attempts"],
    ]);
  });
});

test("retries back off, stop at the maximum and only a manual requeue recovers", async () => {
  await withCoordinator(async ({ store, enqueue, states, admin }) => {
    await enqueue(message("m1"));
    await store.route(scope, { routes, limit: 10 });
    const [accounting] = await store.claim(scope, claimOf("accounting"));
    await store.markDone(scope, refOf(accounting));

    const backoff = { baseDelayMs: 60_000, maxDelayMs: 90_000 };
    const delays = [];
    const due = () =>
      admin.query("update workorder.outbox_delivery set available_at = now() where attempts > 0");
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const [claimed] = await store.claim(scope, claimOf("inventory"));
      const before = Date.now();
      const outcome = await store.markFailed(scope, failureOf(claimed, backoff));
      assert.equal(outcome.status, attempt < 3 ? "pending" : "failed");
      assert.equal(outcome.attempts, attempt);
      assert.equal(outcome.lastError, "boom");
      if (attempt < 3) {
        delays.push(outcome.availableAt.getTime() - before);
        assert.deepEqual(await store.claim(scope, claimOf("inventory")), []);
        await due();
      }
    }
    assert.ok(Math.abs(delays[0] - 60_000) < 5_000, `${delays[0]}`);
    assert.ok(Math.abs(delays[1] - 90_000) < 5_000, `${delays[1]}`);
    assert.deepEqual(await states(), [
      ["m1", "failed", "accounting", "done", 1, null],
      ["m1", "failed", "inventory", "failed", 3, "boom"],
    ]);

    assert.equal(await store.requeue(scope, { producer: "workorder", messageId: "m1" }), 1);
    assert.deepEqual(await states(), [
      ["m1", "processing", "accounting", "done", 1, null],
      ["m1", "processing", "inventory", "pending", 0, null],
    ]);
    assert.equal(await store.requeue(scope, { producer: "workorder", messageId: "m1" }), 0);
  });
});

test("invalid requests are rejected and change nothing", async () => {
  await withCoordinator(async ({ store, enqueue, states }) => {
    await enqueue(message("m1"));
    const before = await states();
    for (const operation of [
      () => store.route(scope, { routes: { "workorder.order-closed": [] }, limit: 1 }),
      () => store.route(scope, { routes, limit: 0 }),
      () => store.claim(scope, claimOf(" ")),
      () => store.claim(scope, claimOf("a", { leaseMs: 1.5 })),
      () =>
        store.markFailed(
          scope,
          failureOf(
            { ...message(), claimId: "c", consumer: "a" },
            {
              baseDelayMs: 2,
              maxDelayMs: 1,
            },
          ),
        ),
      () => store.requeue(scope, { producer: "workorder", messageId: "" }),
    ]) {
      await assert.rejects(operation(), { name: "InvalidOutboxRequestError" });
    }
    assert.deepEqual(await states(), before);
  });
});

test("the coordinator sees every company without bypassing RLS and reaches only the outbox", async () => {
  await withCoordinator(async ({ store, enqueue, pool, app, admin }) => {
    await enqueue(message("m1"));
    await enqueue(message("m1", { companyId: "c2" }), other);
    const all = await pool.query("select company_id from workorder.outbox_message order by 1");
    assert.deepEqual(
      all.rows.map((row) => row.company_id),
      ["c1", "c2"],
    );
    const role = await admin.query(
      "select rolbypassrls, rolsuper from pg_roles where rolname = 'erp_outbox_coordinator'",
    );
    assert.deepEqual(role.rows[0], { rolbypassrls: false, rolsuper: false });
    await assert.rejects(pool.query("select 1 from workorder.orders"), /permission denied/);
    const unscoped = await app.query("select 1 from workorder.outbox_message");
    assert.equal(unscoped.rowCount, 0);
    // Las entregas de una empresa no se reclaman con el ambito de otra.
    await store.route(scope, { routes, limit: 10 });
    assert.deepEqual(await store.claim(other, claimOf("accounting")), []);
  });
});

test("the serialized payload that gets stored is the one validated", async () => {
  await withCoordinator(async ({ enqueue, states }) => {
    for (const stored of [null, undefined, ["a"], {}, { payloadVersion: 2 }]) {
      const payload = { payloadVersion: 1, toJSON: () => stored };
      await assert.rejects(enqueue(message("m1", { payload })), {
        name: "InvalidOutboxPayloadError",
      });
    }
    await assert.rejects(enqueue(message("m1", { payload: { payloadVersion: 1, big: 1n } })), {
      name: "InvalidOutboxPayloadError",
    });
    assert.deepEqual(await states(), []);
  });
});
