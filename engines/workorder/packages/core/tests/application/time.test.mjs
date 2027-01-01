import test from "node:test";
import assert from "node:assert/strict";
import * as core from "../../dist/index.js";
import { closing } from "./closing-support.mjs";
import { qty } from "../domain/fixtures.mjs";
import { hour, line, other, scope } from "./support.mjs";

/** Motor con los comandos y consultas de tiempo. */
function timing() {
  const e = closing();
  const { unitOfWork, key } = e;
  const command = async (name, input, who = scope) =>
    (await core.TimeCommands[name](unitOfWork, who, { idempotencyKey: key(), ...input })).entry;
  const start = (order, technicianId = "tec", lineId = "l1") =>
    command("startTimer", { orderId: order.id, lineId, technicianId });
  const change = (name, entry, extra = {}, who = scope) =>
    command(name, { entryId: entry.id, expectedVersion: entry.version, ...extra }, who);
  const pause = (entry) => change("pauseTimer", entry);
  const resume = (entry) => change("resumeTimer", entry);
  const stop = (entry) => change("stopTimer", entry);
  const manual = (order, from, to, technicianId = "tec", lineId = "l1") =>
    command("addManualTime", { orderId: order.id, lineId, technicianId, from, to });
  const correct = (entry, periods, reason = "mal cargado") =>
    change("correctTime", entry, { periods, reason });
  const entry = (id, who = scope) => core.TimeQueries.getTimeEntry(unitOfWork, who, id);
  const list = (filter, page, who = scope) =>
    core.TimeQueries.listTimeEntries(unitOfWork, who, filter, page);
  const orderTime = (order, who = scope) => core.TimeQueries.orderTime(unitOfWork, who, order.id);
  const technicianTime = (technicianId, who = scope) =>
    core.TimeQueries.technicianTime(unitOfWork, who, technicianId);
  const state = async (order) => ({
    order: await e.get(order.id),
    history: await e.history(order.id),
    entries: (await list({})).items,
  });
  /** La operacion falla con ese nombre y no deja nada escrito. */
  const refuses = async (order, operation, name) => {
    const before = await state(order);
    await assert.rejects(operation(), (error) => {
      assert.equal(error.name, name, error.message);
      return true;
    });
    assert.deepEqual(await state(order), before);
  };
  const opened = () => e.open({ lines: [line("l1"), line("l2")] });
  return {
    ...e,
    command,
    start,
    change,
    pause,
    resume,
    stop,
    manual,
    correct,
    entry,
    list,
    orderTime,
    technicianTime,
    refuses,
    opened,
  };
}

const HOUR = 3600000;
const period = (from, to) => ({ from: hour(from), to: hour(to) });
const iso = (from, to) => ({
  from: hour(from).toISOString(),
  ...(to === undefined ? {} : { to: hour(to).toISOString() }),
});

test("S26: a stopwatch measures with the backend clock and pauses do not count", async () => {
  const t = timing();
  const order = await t.opened();
  t.at(hour(1));
  let entry = await t.start(order);
  assert.equal(entry.status, "running");
  assert.equal(entry.source, "stopwatch");
  assert.deepEqual([entry.technicianId, entry.lineId, entry.createdBy], ["tec", "l1", "ana"]);
  assert.deepEqual(entry.periods, [iso(1)]);
  t.at(hour(2));
  assert.equal((await t.entry(entry.id)).elapsedMs, HOUR);
  entry = await t.pause(entry);
  t.at(hour(5));
  assert.equal((await t.entry(entry.id)).elapsedMs, HOUR);
  entry = await t.resume(entry);
  t.at(hour(7));
  entry = await t.stop(entry);
  t.at(hour(20));
  assert.deepEqual([entry.status, entry.version], ["stopped", 4]);
  assert.deepEqual(entry.periods, [iso(1, 2), iso(5, 7)]);
  assert.equal((await t.entry(entry.id)).elapsedMs, 3 * HOUR);
  // El cronometro no es un cambio de la orden.
  assert.equal((await t.get(order.id)).revision, order.revision);
});

test("R8: a stopped stopwatch is never resumed and transitions are checked", async () => {
  const t = timing();
  const order = await t.opened();
  let entry = await t.start(order);
  await t.refuses(order, () => t.resume(entry), "InvalidTimeTransitionError");
  entry = await t.pause(entry);
  await t.refuses(order, () => t.pause(entry), "InvalidTimeTransitionError");
  entry = await t.stop(entry);
  for (const operation of [t.resume, t.pause, t.stop]) {
    await t.refuses(order, () => operation(entry), "InvalidTimeTransitionError");
  }
});

test("R6: changing an entry needs its current version", async () => {
  const t = timing();
  const order = await t.opened();
  const entry = await t.start(order);
  await t.pause(entry);
  await t.refuses(order, () => t.stop(entry), "StaleTimeEntryVersionError");
  await t.refuses(order, () => t.stop({ id: "nope", version: 1 }), "TimeEntryNotFoundError");
});

test("S26: a technician runs several timers at once and overlapping hours all count", async () => {
  const t = timing();
  const order = await t.opened();
  t.at(hour(1));
  await t.start(order, "tec", "l1");
  await t.start(order, "tec", "l1");
  await t.start(order, "tec", "l2");
  t.at(hour(2));
  assert.equal((await t.technicianTime("tec")).totalMs, 3 * HOUR);
  assert.equal((await t.list({ technicianId: "tec", open: true })).items.length, 3);
});

test("S26: manual time counts, and needs a past period that ends after it starts", async () => {
  const t = timing();
  const order = await t.opened();
  t.at(hour(10));
  const entry = await t.manual(order, hour(1), hour(3));
  assert.deepEqual([entry.source, entry.status, entry.version], ["manual", "stopped", 1]);
  assert.deepEqual(entry.periods, [iso(1, 3)]);
  assert.equal((await t.entry(entry.id)).elapsedMs, 2 * HOUR);
  for (const [from, to] of [
    [hour(3), hour(3)],
    [hour(4), hour(3)],
    [hour(9), hour(11)],
    [hour(1), new Date("x")],
  ]) {
    await t.refuses(order, () => t.manual(order, from, to), "InvalidTimePeriodError");
  }
  await t.refuses(order, () => t.manual(order, hour(1), hour(2), " "), "InvalidTimeEntryError");
  await t.refuses(
    order,
    () => t.manual(order, hour(1), hour(2), "tec", "nope"),
    "UnknownOrderLineError",
  );
  await t.refuses(order, () => t.resume(entry), "InvalidTimeTransitionError");
});

test("S26: a correction adds to the history of the entry and overwrites nothing", async () => {
  const t = timing();
  const order = await t.opened();
  t.at(hour(1));
  let entry = await t.start(order);
  t.at(hour(9));
  entry = await t.stop(entry);
  t.at(hour(10));
  entry = await t.correct(entry, [period(1, 2), period(3, 4)], "quedo prendido");
  assert.equal((await t.entry(entry.id)).elapsedMs, 2 * HOUR);
  t.at(hour(11));
  entry = await t.correct(entry, [], "no era de esta linea");
  assert.equal((await t.entry(entry.id)).elapsedMs, 0);
  assert.equal(entry.version, 4);
  assert.deepEqual(entry.periods, [iso(1, 9)]);
  assert.deepEqual(entry.corrections, [
    {
      periods: [iso(1, 2), iso(3, 4)],
      reason: "quedo prendido",
      actorId: "ana",
      at: hour(10).toISOString(),
    },
    { periods: [], reason: "no era de esta linea", actorId: "ana", at: hour(11).toISOString() },
  ]);
  const audited = (await t.history(order.id)).filter((h) => h.operation === "correct-time");
  assert.deepEqual(
    audited.map((h) => [h.actorId, h.details.entryId, h.details.reason]),
    [
      ["ana", entry.id, "quedo prendido"],
      ["ana", entry.id, "no era de esta linea"],
    ],
  );
});

test("R8: only a stopped entry is corrected, with a reason and valid periods", async () => {
  const t = timing();
  const order = await t.opened();
  t.at(hour(5));
  let entry = await t.start(order);
  await t.refuses(order, () => t.correct(entry, []), "TimeEntryNotStoppedError");
  entry = await t.stop(entry);
  await t.refuses(order, () => t.correct(entry, [], "  "), "TimeCorrectionReasonError");
  for (const periods of [
    [period(2, 2)],
    [period(1, 3), period(2, 4)],
    [period(3, 4), period(1, 2)],
    [period(4, 6)],
    "x",
  ]) {
    await t.refuses(order, () => t.correct(entry, periods), "InvalidTimePeriodError");
  }
});

test("S26: totals per line, order and technician include what is running", async () => {
  const t = timing();
  const order = await t.opened();
  const second = await t.open({ lines: [line("l1")] });
  t.at(hour(10));
  await t.manual(order, hour(0), hour(1), "tec", "l1");
  await t.manual(order, hour(0), hour(2), "eva", "l1");
  await t.manual(second, hour(0), hour(4), "tec", "l1");
  await t.start(order, "tec", "l2");
  t.at(hour(11));
  assert.deepEqual(await t.orderTime(order), {
    orderId: order.id,
    totalMs: 4 * HOUR,
    lines: [
      { lineId: "l1", totalMs: 3 * HOUR },
      { lineId: "l2", totalMs: HOUR },
    ],
    technicians: [
      { technicianId: "eva", totalMs: 2 * HOUR },
      { technicianId: "tec", totalMs: 2 * HOUR },
    ],
  });
  assert.deepEqual(await t.technicianTime("tec"), { technicianId: "tec", totalMs: 6 * HOUR });
  assert.equal(await t.orderTime({ id: "nope" }), null);
  assert.equal(await t.orderTime(order, other), null);
  assert.equal((await t.technicianTime("tec", other)).totalMs, 0);
});

test("S26: entries are listed in creation order with filters and a cursor", async () => {
  const t = timing();
  const order = await t.opened();
  t.at(hour(10));
  const a = await t.manual(order, hour(0), hour(1));
  const b = await t.start(order, "eva", "l2");
  const c = await t.manual(order, hour(0), hour(1), "tec", "l2");
  const ids = (page) => page.items.map((entry) => entry.id);
  const first = await t.list({ orderId: order.id }, { limit: 2, total: true });
  assert.deepEqual([ids(first), first.total], [[a.id, b.id], 3]);
  const next = await t.list({ orderId: order.id }, { limit: 2, cursor: first.nextCursor });
  assert.deepEqual([ids(next), next.nextCursor], [[c.id], undefined]);
  assert.deepEqual(ids(await t.list({ lineId: "l2", technicianId: "tec" })), [c.id]);
  assert.deepEqual(ids(await t.list({ open: true })), [b.id]);
  assert.deepEqual(ids(await t.list({ open: false })), [a.id, c.id]);
  assert.deepEqual(ids(await t.list({}, {}, other)), []);
  assert.equal(await t.entry(a.id, other), null);
  await assert.rejects(t.list({ open: "si" }), { name: "InvalidOrderQueryError" });
  await assert.rejects(t.list({}, { cursor: first.nextCursor }), {
    name: "InvalidPageCursorError",
  });
});

test("R1: closing is rejected while a timer is running or paused", async () => {
  const t = timing();
  let order = await t.open({ lines: [line()] });
  let running = await t.start(order);
  await t.refuses(order, () => t.close(order), "OrderNotFinishedError");
  running = await t.pause(running);
  order = await t.finish(order);
  order = await t.dispose(order, { kind: "item", id: "i1" }, "returned_repaired");
  await t.close(order);
  assert.equal((await t.entry(running.id)).status, "stopped");
});

test("R1: a done or cancelled line takes no new running time", async () => {
  const t = timing();
  let order = await t.opened();
  const onDone = await t.start(order, "tec", "l1");
  let onCancelled = await t.start(order, "tec", "l2");
  onCancelled = await t.pause(onCancelled);
  order = await t.finish(order);
  order = await t.run("cancelLine", order, { lineId: "l2", reason: "no" });
  for (const lineId of ["l1", "l2"]) {
    await t.refuses(order, () => t.start(order, "tec", lineId), "LineNotTimeableError");
  }
  // Ya quedaron cortados: no hay nada que reanudar ni cortar.
  for (const id of [onDone.id, onCancelled.id]) {
    const stopped = await t.entry(id);
    assert.equal(stopped.status, "stopped");
    await t.refuses(order, () => t.resume(stopped), "InvalidTimeTransitionError");
  }
  // Cargar despues lo ya trabajado sigue siendo posible.
  t.at(hour(5));
  await t.manual(order, hour(1), hour(2), "tec", "l1");
  await t.manual(order, hour(1), hour(2), "tec", "l2");
});

test("R1: a closed order only takes corrections and reopening resumes nothing", async () => {
  const t = timing();
  let order = await t.open({ lines: [line()] });
  t.at(hour(1));
  let entry = await t.start(order);
  t.at(hour(2));
  entry = await t.stop(entry);
  order = await t.finish(order);
  order = await t.dispose(order, { kind: "item", id: "i1" }, "returned_repaired");
  order = await t.close(order);
  await t.refuses(order, () => t.start(order), "OrderClosedError");
  await t.refuses(order, () => t.manual(order, hour(0), hour(1)), "OrderClosedError");
  entry = await t.correct(entry, [period(0, 1)]);
  order = await t.reopen(order);
  await t.refuses(order, () => t.resume(entry), "InvalidTimeTransitionError");
  await t.refuses(order, () => t.start(order), "LineNotTimeableError");
  order = await t.run("changeLineScope", order, {
    lineId: "l1",
    scope: { quantity: qty("2") },
  });
  assert.equal((await t.start(order)).status, "running");
});

test("R6: a time command replays with its key and requires an actor", async () => {
  const t = timing();
  const order = await t.opened();
  const input = { idempotencyKey: "t-1", orderId: order.id, lineId: "l1", technicianId: "tec" };
  const first = await core.TimeCommands.startTimer(t.unitOfWork, scope, input);
  t.at(hour(1));
  const again = await core.TimeCommands.startTimer(t.unitOfWork, scope, input);
  assert.deepEqual([first.status, again.status], ["applied", "replayed"]);
  assert.deepEqual(again.entry, first.entry);
  assert.equal((await t.list({})).items.length, 1);
  await assert.rejects(
    core.TimeCommands.startTimer(t.unitOfWork, scope, { ...input, technicianId: "eva" }),
    { name: "IdempotencyKeyConflictError" },
  );
  await assert.rejects(core.TimeCommands.startTimer(t.unitOfWork, { companyId: "c1" }, input), {
    name: "ActorRequiredError",
  });
  await assert.rejects(
    core.TimeCommands.startTimer(t.unitOfWork, other, { ...input, idempotencyKey: "t-2" }),
    { name: "OrderNotFoundError" },
  );
});

test("rehydration rejects a stored entry the domain could not have produced", () => {
  const stored = {
    id: "t1",
    orderId: "o1",
    lineId: "l1",
    technicianId: "tec",
    source: "stopwatch",
    status: "stopped",
    version: 2,
    periods: [{ from: 1, to: 2 }],
    corrections: [],
    createdBy: "ana",
    createdAt: 1,
  };
  assert.equal(core.TimeEntry.rehydrate(stored).elapsedMs(hour(0)), 1);
  const correction = { periods: [], reason: "x", actorId: "ana", at: 3 };
  for (const broken of [
    { technicianId: " " },
    { source: "other" },
    { status: "other" },
    { status: "running" },
    { periods: [{ from: 1 }] },
    { periods: [{ from: 2, to: 1 }] },
    {
      periods: [
        { from: 1, to: 3 },
        { from: 2, to: 4 },
      ],
    },
    { periods: [] },
    { source: "manual", status: "paused" },
    { status: "paused", corrections: [correction] },
    { corrections: [{ ...correction, reason: " " }] },
    { corrections: [{ ...correction, periods: [{ from: 1 }] }] },
    { corrections: [correction], version: 1 },
    { createdAt: Number.NaN },
  ]) {
    assert.throws(
      () => core.TimeEntry.rehydrate({ ...stored, ...broken }),
      { name: "InvalidStoredTimeEntryError" },
      JSON.stringify(broken),
    );
  }
});
