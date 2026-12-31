import test from "node:test";
import assert from "node:assert/strict";
import { WorkOrderCommands } from "../../dist/index.js";
import { engine, hour, item, line, named, scope } from "./support.mjs";

const mutations = [
  ["addItem", { item: item("i2") }],
  ["addLine", { line: line("l2") }],
  ["setLineSteps", { lineId: "l1", steps: [] }],
  ["checkLineStep", { lineId: "l1", stepId: "s1", done: true }],
  ["assignLine", { lineId: "l1", assignees: ["t1"] }],
  ["setLineItems", { lineId: "l1", itemIds: [] }],
  ["changeLineScope", { lineId: "l1", scope: { description: "Otra" } }],
  ["cancelLine", { lineId: "l1", reason: "no" }],
  ["reschedule", { promisedAt: hour(200), reason: "pieza" }],
  ["startLine", { lineId: "l1" }, "authorized"],
  ["holdLine", { lineId: "l1", reason: "pieza" }, "authorized"],
  ["resumeLine", { lineId: "l1" }, "held"],
];

/** Deja la orden en el estado que la operacion necesita. */
async function ready(e, state) {
  const order = await e.open();
  if (state === undefined) return order;
  const authorized = await e.authorize(order.id);
  if (state === "authorized") return e.get(authorized.id);
  return e.run("holdLine", authorized, { lineId: "l1", reason: "x" });
}

for (const [command, extra, state] of mutations) {
  test(`${command} rejects a stale expectedRevision and changes nothing`, async () => {
    const e = engine();
    const order = await ready(e, state);
    const before = await e.history(order.id);
    const stored = await e.get(order.id);

    for (const expectedRevision of [order.revision - 1, undefined]) {
      await assert.rejects(
        e.run(command, order, { ...extra, expectedRevision }),
        named("StaleOrderRevisionError"),
      );
    }
    assert.deepEqual(await e.get(order.id), stored);
    assert.deepEqual(await e.history(order.id), before);
  });

  test(`${command} replays by key and conflicts on a different payload`, async () => {
    const e = engine();
    const order = await ready(e, state);
    const input = {
      idempotencyKey: "retry",
      orderId: order.id,
      expectedRevision: order.revision,
      ...extra,
    };
    const first = await WorkOrderCommands[command](e.unitOfWork, scope, input);
    const entries = await e.history(order.id);
    e.at(hour(5));
    const again = await WorkOrderCommands[command](e.unitOfWork, scope, input);

    assert.deepEqual([first.status, again.status], ["applied", "replayed"]);
    assert.deepEqual(again.order, first.order);
    assert.deepEqual(await e.history(order.id), entries);
    await assert.rejects(
      WorkOrderCommands[command](e.unitOfWork, scope, {
        ...input,
        expectedRevision: order.revision + 1,
      }),
      named("IdempotencyKeyConflictError"),
    );
  });
}
