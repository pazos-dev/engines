import test from "node:test";
import assert from "node:assert/strict";
import * as core from "@pazos-dev/workorder-core";

import { withDatabase } from "./support/database.mjs";
import { failure, parity } from "./support/parity.mjs";
import { hour, item, line, other, postgresEnvironment, scope } from "./support/environment.mjs";

const { ClosingCommands, OutputCommands, TimeCommands, TimeQueries, WorkOrderQueries } = core;

function timing(env) {
  const { unitOfWork, key } = env;
  const command = async (name, input, who = scope) =>
    (await TimeCommands[name](unitOfWork, who, { idempotencyKey: key(), ...input })).entry;
  const start = (order, technicianId = "tec", lineId = "l1", who = scope) =>
    command("startTimer", { orderId: order.id, lineId, technicianId }, who);
  const change = (name, entry, extra = {}) =>
    command(name, { entryId: entry.id, expectedVersion: entry.version, ...extra });
  const manual = (order, from, to, technicianId = "tec", lineId = "l1") =>
    command("addManualTime", { orderId: order.id, lineId, technicianId, from, to });
  const correct = (entry, periods) => change("correctTime", entry, { periods, reason: "ajuste" });
  const list = (filter, page, who = scope) =>
    TimeQueries.listTimeEntries(unitOfWork, who, filter, page);
  const close = (order, unit = unitOfWork) =>
    ClosingCommands.closeOrder(unit, scope, {
      idempotencyKey: key(),
      orderId: order.id,
      expectedRevision: order.revision,
    });
  /** Orden interna terminada que solo necesita cerrarse. */
  const closable = async () => {
    let order = await env.open({
      type: "internal",
      customer: undefined,
      items: [item("i1", "scrap")],
      lines: [line()],
    });
    order = await env.run("cancelLine", order, { lineId: "l1", reason: "no" });
    order = (
      await OutputCommands.recordDestination(unitOfWork, scope, {
        idempotencyKey: key(),
        orderId: order.id,
        expectedRevision: order.revision,
        target: { kind: "item", id: "i1" },
        destination: "scrap",
        reason: "roto",
      })
    ).order;
    return order;
  };
  return { command, start, change, manual, correct, list, close, closable };
}

test("parity: timers, manual time, corrections, totals, listing, closing and history", async () => {
  await parity(async (env) => {
    const { unitOfWork, at } = env;
    const kit = timing(env);
    const results = [];
    let order = await env.open({ lines: [line("l1"), line("l2")] });
    at(hour(1));
    let first = await kit.start(order);
    const second = await kit.start(order, "tec", "l2");
    at(hour(2));
    first = await kit.change("pauseTimer", first);
    results.push(first, second);
    results.push(await failure(kit.change("pauseTimer", first)));
    results.push(await failure(kit.change("stopTimer", { ...first, version: 1 })));
    at(hour(3));
    first = await kit.change("resumeTimer", first);
    at(hour(4));
    results.push(await TimeQueries.technicianTime(unitOfWork, scope, "tec"));
    results.push(await TimeQueries.orderTime(unitOfWork, scope, order.id));
    first = await kit.change("stopTimer", first);
    results.push(first, await failure(kit.change("resumeTimer", first)));
    let loaded = await kit.manual(order, hour(0), hour(2), "eva", "l2");
    loaded = await kit.correct(loaded, [{ from: hour(0), to: hour(1) }]);
    loaded = await kit.correct(loaded, []);
    loaded = await kit.correct(loaded, [
      { from: hour(0), to: hour(1) },
      { from: hour(2), to: hour(3) },
    ]);
    results.push(loaded, await failure(kit.manual(order, hour(9), hour(10))));
    const stopped = await kit.change("pauseTimer", second);
    results.push(await kit.change("stopTimer", stopped));

    const page = await kit.list({}, { limit: 2, total: true });
    results.push(page, await kit.list({}, { limit: 2, cursor: page.nextCursor }));
    for (const filter of [
      { orderId: order.id, lineId: "l2" },
      { technicianId: "eva" },
      { open: true },
      { open: false },
    ]) {
      results.push(await kit.list(filter, { total: true }));
    }
    results.push(await kit.list({}, { total: true }, other));
    results.push(await TimeQueries.getTimeEntry(unitOfWork, scope, loaded.id));
    results.push(await TimeQueries.getTimeEntry(unitOfWork, other, loaded.id));
    results.push(await TimeQueries.orderTime(unitOfWork, scope, order.id));
    results.push(await TimeQueries.orderTime(unitOfWork, other, order.id));
    for (const technician of ["tec", "eva", "nadie"]) {
      results.push(await TimeQueries.technicianTime(unitOfWork, scope, technician));
    }
    results.push(await failure(kit.start(order, "tec", "l1", other)));
    results.push(await WorkOrderQueries.history(unitOfWork, scope, order.id));

    order = await kit.closable();
    const open = await kit.manual(order, hour(0), hour(1));
    results.push(await failure(kit.start(order)), open);
    results.push((await kit.close(order)).order);
    results.push(await failure(kit.manual(order, hour(0), hour(1))));
    results.push(await kit.correct(open, [{ from: hour(1), to: hour(2) }]));
    return results;
  });
});

/** Unidad de trabajo que no confirma hasta que se la suelta. */
function holding(unitOfWork) {
  let reached;
  let release;
  const done = new Promise((resolve) => (reached = resolve));
  const gate = new Promise((resolve) => (release = resolve));
  const held = {
    run: (who, work) =>
      unitOfWork.run(who, async (tx) => {
        const result = await work(tx);
        reached();
        await gate;
        return result;
      }),
  };
  return { held, done, release };
}

async function isWaiting(promise) {
  let settled = false;
  promise.then(
    () => (settled = true),
    () => (settled = true),
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
  return !settled;
}

test("a timer start waits for a line cancellation in progress and then is rejected", async () => {
  await withDatabase(async ({ app }) => {
    const env = postgresEnvironment(app);
    const kit = timing(env);
    const order = await env.open();
    const { held, done, release } = holding(env.unitOfWork);
    const cancelling = core.WorkOrderCommands.cancelLine(held, scope, {
      idempotencyKey: "held",
      orderId: order.id,
      expectedRevision: order.revision,
      lineId: "l1",
      reason: "no",
    });
    let starting;
    try {
      await done;
      starting = failure(kit.start(order));
      assert.equal(await isWaiting(starting), true);
    } finally {
      release();
    }
    await cancelling;
    assert.equal(await starting, "LineNotTimeableError");
    assert.deepEqual((await kit.list({})).items, []);
  });
});

test("a line cancellation waits for a stop in progress and does not stop it again", async () => {
  await withDatabase(async ({ app }) => {
    const env = postgresEnvironment(app);
    const kit = timing(env);
    const order = await env.open();
    const entry = await kit.start(order);
    const { held, done, release } = holding(env.unitOfWork);
    const stopping = TimeCommands.stopTimer(held, scope, {
      idempotencyKey: "held",
      entryId: entry.id,
      expectedVersion: entry.version,
    });
    let cancelling;
    try {
      await done;
      cancelling = env.run("cancelLine", order, { lineId: "l1", reason: "no" });
      assert.equal(await isWaiting(cancelling), true);
    } finally {
      release();
    }
    await stopping;
    await cancelling;
    const [stopped] = (await kit.list({})).items;
    assert.deepEqual([stopped.status, stopped.version], ["stopped", 2]);
    const history = await WorkOrderQueries.history(env.unitOfWork, scope, order.id);
    assert.equal(history.filter((record) => record.operation === "stop-timer").length, 1);
  });
});

test("a finished order: closing and loading time are serialized both ways", async () => {
  await withDatabase(async ({ app }) => {
    const env = postgresEnvironment(app);
    const kit = timing(env);
    const order = await kit.closable();
    const { held, done, release } = holding(env.unitOfWork);
    const closing = kit.close(order, held);
    let loading;
    try {
      await done;
      loading = failure(kit.manual(order, hour(0), hour(1)));
      assert.equal(await isWaiting(loading), true);
    } finally {
      release();
    }
    await closing;
    assert.equal(await loading, "OrderClosedError");
    assert.deepEqual((await kit.list({})).items, []);
  });
});

test("closing that waits for a start sees the committed timer", async () => {
  await withDatabase(async ({ app, admin }) => {
    const env = postgresEnvironment(app);
    const kit = timing(env);
    const order = await kit.closable();
    // Cronometro insertado por otra transaccion que tiene la orden bloqueada, como startTimer.
    const blocker = await admin.connect();
    let closing;
    try {
      await blocker.query("begin");
      await blocker.query("select 1 from workorder.orders for no key update");
      await blocker.query(
        `insert into workorder.time_entries (company_id, id, order_id, line_id, technician_id,
           source, status, version, periods, counted_ms, open_since, created_by, created_at,
           position)
         values ('c1', 't1', $1, 'l1', 'tec', 'stopwatch', 'running', 1, '[{"from":0}]', 0, now(),
           'ana', now(), 1)`,
        [order.id],
      );
      closing = failure(kit.close(order));
      assert.equal(await isWaiting(closing), true);
      await blocker.query("commit");
    } finally {
      blocker.release();
    }
    assert.equal(await closing, "OpenTimersError");
    const saved = await WorkOrderQueries.getOrder(env.unitOfWork, scope, order.id);
    assert.equal(saved.closed, false);
  });
});

test("concurrent starts all run, and only one of two stops or corrections wins", async () => {
  await withDatabase(async ({ app }) => {
    const env = postgresEnvironment(app);
    const kit = timing(env);
    const first = await env.open();
    const second = await env.open();
    const started = await Promise.all(
      [first, first, first, second, second].map((order) => kit.start(order)),
    );
    const all = await kit.list({ technicianId: "tec", open: true }, { total: true });
    assert.equal(all.total, 5);
    env.at(hour(1));
    const outcome = (results) => results.map((result) => result.reason?.name ?? "ok").toSorted();
    const stops = await Promise.allSettled([
      kit.change("stopTimer", started[0]),
      kit.change("stopTimer", started[0]),
    ]);
    assert.deepEqual(outcome(stops), ["StaleTimeEntryVersionError", "ok"]);
    const stopped = stops.find((result) => result.status === "fulfilled").value;
    const corrections = await Promise.allSettled([
      kit.correct(stopped, []),
      kit.correct(stopped, []),
    ]);
    assert.deepEqual(outcome(corrections), ["StaleTimeEntryVersionError", "ok"]);
    const input = {
      idempotencyKey: "same",
      orderId: first.id,
      lineId: "l1",
      technicianId: "eva",
    };
    const replays = await Promise.all(
      [1, 2, 3].map(() => TimeCommands.startTimer(env.unitOfWork, scope, input)),
    );
    assert.deepEqual(replays.map((result) => result.status).toSorted(), [
      "applied",
      "replayed",
      "replayed",
    ]);
    assert.equal((await kit.list({ technicianId: "eva" })).items.length, 1);
  });
});

test("measured time of a stopped entry and its corrections cannot be overwritten", async () => {
  await withDatabase(async ({ app, admin }) => {
    const env = postgresEnvironment(app);
    const kit = timing(env);
    const order = await env.open();
    env.at(hour(2));
    const entry = await kit.manual(order, hour(0), hour(1));
    await kit.correct(entry, [{ from: hour(0), to: hour(2) }]);
    for (const statement of [
      "update workorder.time_entries set periods = '[]'",
      "update workorder.time_entries set status = 'paused'",
      "update workorder.time_entries set technician_id = 'x'",
      "delete from workorder.time_entries",
      "update workorder.time_corrections set reason = 'x'",
      "delete from workorder.time_corrections",
    ]) {
      await assert.rejects(admin.query(statement), /append-only/, statement);
    }
  });
});
