import test from "node:test";
import assert from "node:assert/strict";
import * as core from "../../dist/index.js";
import { engine, hour, item, line, named, scope } from "./support.mjs";

const INVALID = "InvalidLineTransitionError";
const ONSITE = { items: [], description: "Instalar", place: "Local" };
const STEPS = [
  { id: "s1", label: "Probar" },
  { id: "s2", label: "Limpiar" },
];

function setup() {
  const e = engine();
  e.at(hour(5));
  const time = async (command, input) =>
    (await core.TimeCommands[command](e.unitOfWork, scope, { idempotencyKey: e.key(), ...input }))
      .entry;
  const change = (command, entry, extra = {}) =>
    time(command, { entryId: entry.id, expectedVersion: entry.version, ...extra });
  const start = (order) =>
    time("startTimer", { orderId: order.id, lineId: "l1", technicianId: "tec" });
  const manual = (order) =>
    time("addManualTime", {
      orderId: order.id,
      lineId: "l1",
      technicianId: "tec",
      from: hour(1),
      to: hour(2),
    });
  /** Cada forma de dejar trabajo registrado en l1 sin ejecutar ni consumir. */
  const records = {
    "a running timer": start,
    "a paused timer": async (order) => {
      const entry = await start(order);
      e.at(hour(6));
      return change("pauseTimer", entry);
    },
    "a stopped timer": async (order) => {
      const entry = await start(order);
      e.at(hour(6));
      return change("stopTimer", entry);
    },
    "manual time": manual,
    "a completed step": (order) =>
      e.run("checkLineStep", order, { lineId: "l1", stepId: "s2", done: true }),
  };
  /** Las cargas no cambian la orden: hay que releerla despues de registrar. */
  const record = async (kind, order) => {
    await records[kind](order);
    return e.get(order.id);
  };
  const open = (extra = {}, itemIds = ["i1"]) =>
    e.open({
      items: [item("i1"), item("i2")],
      lines: [line("l1", { itemIds, steps: STEPS })],
      ...extra,
    });
  const snapshot = async (id) => [await e.get(id), await e.history(id)];
  const rejects = async (order, operation) => {
    const before = await snapshot(order.id);
    await assert.rejects(operation(), named(INVALID));
    assert.deepEqual(await snapshot(order.id), before);
  };
  const move = (order, itemIds) => e.run("setLineItems", order, { lineId: "l1", itemIds });
  const add = (order, id = "i3") => e.run("addItem", order, { item: item(id) });
  return { ...e, time, change, start, manual, records, record, open, rejects, move, add };
}

const state = (order) => {
  const [{ status, revision, itemIds }] = order.lines;
  return [status, revision, itemIds];
};
const KINDS = [
  "a running timer",
  "a paused timer",
  "a stopped timer",
  "manual time",
  "a completed step",
];

for (const kind of KINDS) {
  test(`R2: a line with ${kind} keeps its things`, async () => {
    const e = setup();
    let order = await e.open();
    order = await e.record(kind, await e.authorize(order.id));
    await e.rejects(order, () => e.move(order, ["i2"]));
    assert.deepEqual(state(await e.move(order, ["i1"])), ["authorized", 1, ["i1"]]);
  });

  test(`R2: a new item pins a pending whole-order line with ${kind}`, async () => {
    const e = setup();
    const order = await e.record(kind, await e.open({}, []));
    assert.deepEqual(state(await e.add(order)), ["pending", 1, ["i1", "i2"]]);
  });

  test(`R2: an on-site line with ${kind} takes no first item`, async () => {
    const e = setup();
    const order = await e.record(kind, await e.open(ONSITE, []));
    await e.rejects(order, () => e.add(order, "i1"));
  });
}

test("R2: time voided by a correction no longer counts", async () => {
  const e = setup();
  const empty = (entry) => e.change("correctTime", entry, { periods: [], reason: "error" });
  let order = await e.open();
  await empty(await e.manual(order));
  assert.deepEqual(state(await e.move(order, ["i2"])), ["pending", 2, ["i2"]]);

  order = await e.open({}, []);
  await empty(await e.manual(order));
  assert.deepEqual(state(await e.add(order)), ["pending", 1, []]);

  order = await e.open(ONSITE, []);
  await empty(await e.manual(order));
  assert.deepEqual(state(await e.add(order, "i1")), ["pending", 2, []]);
});

test("R2: a timer stopped without any time does not count", async () => {
  const e = setup();
  const order = await e.open();
  await e.change("stopTimer", await e.start(order));
  assert.deepEqual(state(await e.move(order, ["i2"])), ["pending", 2, ["i2"]]);
});

test("R2: unchecking every done step frees the line", async () => {
  const e = setup();
  let order = await e.record("a completed step", await e.open());
  await e.rejects(order, () => e.move(order, ["i2"]));
  order = await e.run("checkLineStep", order, { lineId: "l1", stepId: "s2", done: false });
  assert.deepEqual(state(await e.move(order, ["i2"])), ["pending", 2, ["i2"]]);
});

test("R2: time on another line does not hold this one", async () => {
  const e = setup();
  const order = await e.open({ lines: [line("l1", { itemIds: ["i1"] }), line("l2")] });
  await e.time("addManualTime", {
    orderId: order.id,
    lineId: "l2",
    technicianId: "tec",
    from: hour(1),
    to: hour(2),
  });
  assert.deepEqual(state(await e.move(order, ["i2"])), ["pending", 2, ["i2"]]);
});
