import test from "node:test";
import assert from "node:assert/strict";
import { MaterialCommands, WorkOrderQueries } from "@pazos-dev/workorder-core";

import { failure, parity } from "./support/parity.mjs";
import { hour, item, line, qty, scope } from "./support/environment.mjs";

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
