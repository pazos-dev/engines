import test from "node:test";
import assert from "node:assert/strict";
import {
  MaterialCommands,
  TimeCommands,
  WorkOrderCommands,
  WorkOrderQueries,
} from "@pazos-dev/workorder-core";

import { withDatabase } from "./support/database.mjs";
import { holding, isWaiting } from "./support/holding.mjs";
import { failure, parity } from "./support/parity.mjs";
import { hour, item, line, postgresEnvironment, qty, scope } from "./support/environment.mjs";

test("parity: changing the things of a line is a scope change", async () => {
  await parity(async (env) => {
    const { unitOfWork, run } = env;
    const move = (order, itemIds) => run("setLineItems", order, { lineId: "l1", itemIds });
    const results = [];
    let order = await env.open({
      type: "internal",
      customer: undefined,
      items: [item("i1", "scrap"), item("i2", "scrap")],
      lines: [line("l1", { itemIds: ["i1"] })],
    });
    order = await run("startLine", order, { lineId: "l1" });
    order = await run("holdLine", order, { lineId: "l1", reason: "pieza" });
    order = await move(order, ["i2"]);
    assert.deepEqual([order.lines[0].status, order.lines[0].revision], ["authorized", 2]);
    order = await move(order, ["i2"]);
    assert.equal(order.lines[0].revision, 2);
    results.push(order);
    order = await run("startLine", order, { lineId: "l1" });
    order = (
      await MaterialCommands.recordMaterialFact(unitOfWork, scope, {
        idempotencyKey: env.key(),
        orderId: order.id,
        expectedRevision: order.revision,
        lineId: "l1",
        factId: "used-1",
        kind: "used",
        materialRef: "flux",
        quantity: qty("1"),
        unit: "ml",
      })
    ).order;
    results.push(await failure(move(order, ["i1"])));
    results.push(await WorkOrderQueries.getOrder(unitOfWork, scope, order.id));
    results.push(await WorkOrderQueries.history(unitOfWork, scope, order.id));
    return results;
  });
});

test("parity: adding an item pins or rescopes the lines that meant the whole order", async () => {
  await parity(async (env) => {
    const { unitOfWork, run, at } = env;
    const results = [];
    const add = (order, id) => run("addItem", order, { item: item(id, "scrap") });
    const read = (order) => WorkOrderQueries.getOrder(unitOfWork, scope, order.id);
    const internal = { type: "internal", customer: undefined };
    const onSite = { ...internal, items: [], description: "Obra", place: "Local" };

    let order = await env.open({ ...internal, items: [item("i1", "scrap")] });
    order = await add(order, "i2");
    assert.deepEqual(order.lines[0].itemIds, ["i1"]);
    results.push(order, await read(order));

    order = await env.open(onSite);
    order = await run("startLine", order, { lineId: "l1" });
    order = await run("holdLine", order, { lineId: "l1", reason: "pieza" });
    at(hour(2));
    order = await add(order, "i1");
    assert.deepEqual([order.lines[0].status, order.lines[0].revision], ["authorized", 2]);
    results.push(order, await read(order));
    results.push(await WorkOrderQueries.history(unitOfWork, scope, order.id));

    order = await env.open(onSite);
    order = await run("startLine", order, { lineId: "l1" });
    order = (
      await MaterialCommands.recordMaterialFact(unitOfWork, scope, {
        idempotencyKey: "consume-on-site",
        orderId: order.id,
        expectedRevision: order.revision,
        lineId: "l1",
        factId: "used-2",
        kind: "used",
        materialRef: "flux",
        quantity: qty("1"),
        unit: "ml",
      })
    ).order;
    results.push(await failure(add(order, "i1")), await read(order));
    return results;
  });
});

const STEPS = [{ id: "s1", label: "Probar" }];

function timing({ unitOfWork, key }) {
  const time = async (command, input, unit = unitOfWork) =>
    (await TimeCommands[command](unit, scope, { idempotencyKey: key(), ...input })).entry;
  const start = (order, unit) =>
    time("startTimer", { orderId: order.id, lineId: "l1", technicianId: "tec" }, unit);
  const change = (command, entry, extra = {}) =>
    time(command, { entryId: entry.id, expectedVersion: entry.version, ...extra });
  return { time, start, change };
}

test("parity: time entries and done steps are recorded work", async () => {
  await parity(async (env) => {
    const { unitOfWork, run, at } = env;
    const kit = timing(env);
    const results = [];
    const read = (order) => WorkOrderQueries.getOrder(unitOfWork, scope, order.id);
    const open = (itemIds, extra = {}) =>
      env.open({
        items: [item("i1"), item("i2")],
        lines: [line("l1", { itemIds, steps: STEPS })],
        ...extra,
      });
    const move = (order) => run("setLineItems", order, { lineId: "l1", itemIds: ["i2"] });
    const add = (order, id = "i3") => run("addItem", order, { item: item(id) });

    at(hour(1));
    let order = await open(["i1"]);
    let entry = await kit.start(order);
    results.push(await failure(move(order)));
    at(hour(2));
    entry = await kit.change("pauseTimer", entry);
    results.push(await failure(move(order)));
    entry = await kit.change("stopTimer", entry);
    results.push(await failure(move(order)));
    await kit.change("correctTime", entry, { periods: [], reason: "error" });
    results.push(await move(order));

    order = await open([]);
    await kit.time("addManualTime", {
      orderId: order.id,
      lineId: "l1",
      technicianId: "tec",
      from: hour(0),
      to: hour(1),
    });
    results.push(await add(order), await read(order));

    order = await open([]);
    order = await run("checkLineStep", order, { lineId: "l1", stepId: "s1", done: true });
    results.push(await add(order), await read(order));

    order = await open([], { items: [], description: "Obra", place: "Local" });
    await kit.start(order);
    results.push(await failure(add(order, "i1")), await read(order));
    return results;
  });
});

const guarded = (env, order) => ({
  idempotencyKey: env.key(),
  orderId: order.id,
  expectedRevision: order.revision,
});

for (const [name, command, extra] of [
  ["changing its items", "setLineItems", { lineId: "l1", itemIds: ["i2"] }],
  ["adding an item", "addItem", { item: item("i3") }],
]) {
  const openWith = (env) =>
    env.open({
      items: [item("i1"), item("i2")],
      lines: [line("l1", { itemIds: command === "addItem" ? [] : ["i1"] })],
    });

  test(`a line decision while ${name} waits for a timer start and sees it`, async () => {
    await withDatabase(async ({ app }) => {
      const env = postgresEnvironment(app);
      const order = await openWith(env);
      const { held, done, release } = holding(env.unitOfWork);
      const starting = timing(env).start(order, held);
      let changing;
      try {
        await done;
        const input = { ...guarded(env, order), ...extra };
        changing = WorkOrderCommands[command](env.unitOfWork, scope, input).then(
          (result) => result.order.lines[0].itemIds,
          (error) => error.name,
        );
        assert.equal(await isWaiting(changing), true);
      } finally {
        release();
      }
      await starting;
      assert.deepEqual(
        await changing,
        command === "addItem" ? ["i1", "i2"] : "InvalidLineTransitionError",
      );
    });
  });

  test(`a timer start waits while ${name} and runs on the saved line`, async () => {
    await withDatabase(async ({ app }) => {
      const env = postgresEnvironment(app);
      const order = await openWith(env);
      const { held, done, release } = holding(env.unitOfWork);
      const changing = WorkOrderCommands[command](held, scope, {
        ...guarded(env, order),
        ...extra,
      });
      let starting;
      try {
        await done;
        starting = timing(env).start(order);
        assert.equal(await isWaiting(starting), true);
      } finally {
        release();
      }
      const saved = (await changing).order;
      assert.equal((await starting).status, "running");
      assert.deepEqual(saved.lines[0].itemIds, command === "addItem" ? [] : ["i2"]);
    });
  });
}
