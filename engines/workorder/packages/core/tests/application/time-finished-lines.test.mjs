import test from "node:test";
import assert from "node:assert/strict";
import * as core from "../../dist/index.js";
import { closing } from "./closing-support.mjs";
import { qty } from "../domain/fixtures.mjs";
import { hour, line, scope } from "./support.mjs";

const HOUR = 3600000;
const iso = (from, to) => ({ from: hour(from).toISOString(), to: hour(to).toISOString() });
const luis = { companyId: "c1", actorId: "luis" };

/** Orden con dos lineas y, en l1, un cronometro corriendo y otro en pausa; l2 con uno corriendo. */
async function setup(extra = {}) {
  const e = closing();
  const command = async (name, input) =>
    (await core.TimeCommands[name](e.unitOfWork, scope, { idempotencyKey: e.key(), ...input }))
      .entry;
  const start = (order, lineId, technicianId = "tec") =>
    command("startTimer", { orderId: order.id, lineId, technicianId });
  const order = await e.open({ lines: [line("l1"), line("l2")], ...extra });
  const running = await start(order, "l1");
  let paused = await start(order, "l1", "eva");
  const untouched = await start(order, "l2");
  e.at(hour(1));
  paused = await command("pauseTimer", { entryId: paused.id, expectedVersion: paused.version });
  const entry = (id) => core.TimeQueries.getTimeEntry(e.unitOfWork, scope, id);
  const stops = async () =>
    (await e.history(order.id))
      .filter((record) => record.operation === "stop-timer")
      .map(({ actorId, at, details }) => ({ actorId, at, details }));
  /** Lo que tiene que quedar despues de que l1 termino a la hora 2 por `actorId`. */
  const assertStopped = async (actorId) => {
    const first = await entry(running.id);
    const second = await entry(paused.id);
    assert.deepEqual([first.status, first.version], ["stopped", 2]);
    assert.deepEqual(first.periods, [iso(0, 2)]);
    assert.deepEqual([second.status, second.version], ["stopped", 3]);
    assert.deepEqual(second.periods, [iso(0, 1)]);
    const other = await entry(untouched.id);
    assert.deepEqual([other.status, other.version], ["running", 1]);
    assert.deepEqual(
      await stops(),
      [first, second].map((stopped) => ({
        actorId,
        at: hour(2).toISOString(),
        details: {
          entryId: stopped.id,
          lineId: "l1",
          technicianId: stopped.technicianId,
          version: stopped.version,
          cause: "line-finished",
        },
      })),
    );
    return first;
  };
  return { ...e, command, order, running, paused, untouched, entry, stops, assertStopped };
}

const finishers = {
  "completing the execution": async (t, order) => {
    let next = await t.authorize(order.id);
    next = await t.run("startLine", next, { lineId: "l1" });
    t.at(hour(2));
    return t.send(
      "ExecutionCommands",
      "recordExecution",
      next,
      { lineId: "l1", executionId: "x1", quantity: qty("1"), effectiveAt: hour(1) },
      luis,
    );
  },
  completeLine: async (t, order) => {
    const step = async (next, quantity) => {
      next = await t.authorize(next.id);
      next = await t.run("startLine", next, { lineId: "l1" });
      return quantity === undefined
        ? next
        : t.send("ExecutionCommands", "recordExecution", next, {
            lineId: "l1",
            executionId: "x1",
            quantity: qty(quantity),
            effectiveAt: hour(1),
          });
    };
    let next = await t.run("changeLineScope", order, {
      lineId: "l1",
      scope: { quantity: qty("2") },
    });
    next = await step(next, "1");
    next = await t.run("changeLineScope", next, { lineId: "l1", scope: { quantity: qty("1") } });
    next = await step(next);
    t.at(hour(2));
    return t.run("completeLine", next, { lineId: "l1" }, luis);
  },
  cancelLine: async (t, order) => {
    t.at(hour(2));
    return t.run("cancelLine", order, { lineId: "l1", reason: "no" }, luis);
  },
  "a customer rejection": async (t, order) => {
    t.at(hour(2));
    return (
      await core.AuthorizationCommands.rejectLines(t.unitOfWork, luis, {
        idempotencyKey: t.key(),
        orderId: order.id,
        expectedRevision: order.revision,
        decidedBy: "cliente",
        channel: "phone",
        reason: "muy caro",
        lines: [{ lineId: "l1", revision: 1 }],
      })
    ).order;
  },
};

for (const [name, finish] of Object.entries(finishers)) {
  test(`S26: ${name} stops the open timers of the line, with the actor`, async () => {
    const t = await setup();
    const order = await finish(t, t.order);
    assert.ok(["done", "cancelled"].includes(order.lines[0].status));
    await t.assertStopped("luis");
  });
}

for (const [name, finish] of Object.entries(finishers)) {
  test(`S23: ${name} audits the command first and its stops after, at one instant`, async () => {
    const t = await setup();
    t.tick();
    await finish(t, t.order);
    const [command, ...stopped] = (await t.history(t.order.id)).slice(-3);
    assert.notEqual(command.operation, "stop-timer");
    assert.deepEqual(
      stopped.map((record) => [record.operation, record.at, record.revision]),
      [
        ["stop-timer", command.at, command.revision],
        ["stop-timer", command.at, command.revision],
      ],
    );
    assert.equal((await t.entry(t.running.id)).periods[0].to, command.at);
  });
}

test("S26: a timer stopped because its line finished is still corrected, not resumed", async () => {
  const t = await setup();
  await t.run("cancelLine", t.order, { lineId: "l1", reason: "no" });
  const stopped = await t.entry(t.paused.id);
  await assert.rejects(
    t.command("resumeTimer", { entryId: stopped.id, expectedVersion: stopped.version }),
    { name: "InvalidTimeTransitionError" },
  );
  const corrected = await t.command("correctTime", {
    entryId: stopped.id,
    expectedVersion: stopped.version,
    periods: [{ from: hour(0), to: new Date(hour(0).getTime() + HOUR / 2) }],
    reason: "menos",
  });
  assert.equal((await t.entry(corrected.id)).elapsedMs, HOUR / 2);
});

test("R6: replaying or rejecting the command that finishes a line stops nothing twice", async () => {
  const t = await setup();
  const input = {
    idempotencyKey: "cancel-1",
    orderId: t.order.id,
    expectedRevision: t.order.revision,
    lineId: "l1",
    reason: "no",
  };
  await assert.rejects(
    core.WorkOrderCommands.cancelLine(t.unitOfWork, scope, {
      ...input,
      idempotencyKey: "stale",
      expectedRevision: t.order.revision + 1,
    }),
    { name: "StaleOrderRevisionError" },
  );
  assert.equal((await t.entry(t.running.id)).status, "running");
  assert.deepEqual(await t.stops(), []);
  await core.WorkOrderCommands.cancelLine(t.unitOfWork, scope, input);
  const again = await core.WorkOrderCommands.cancelLine(t.unitOfWork, scope, input);
  assert.equal(again.status, "replayed");
  assert.equal((await t.stops()).length, 2);
});

test("R1: closing still rejects an open timer that no line change stopped", async () => {
  const e = closing();
  const order = await e.closable();
  // Dato anterior: un cronometro abierto sobre una linea que ya estaba done.
  await e.unitOfWork.run(scope, (tx) =>
    tx.timeEntries.insert(
      core.TimeEntry.start({
        id: "old",
        orderId: order.id,
        lineId: "l1",
        technicianId: "tec",
        actorId: "ana",
        at: hour(0),
      }),
    ),
  );
  await e.rejects(order, () => e.close(order), "OpenTimersError");
});
