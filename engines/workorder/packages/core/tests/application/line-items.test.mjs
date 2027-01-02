import test from "node:test";
import assert from "node:assert/strict";
import * as core from "../../dist/index.js";
import { qty } from "../domain/fixtures.mjs";
import { closing, thing } from "./closing-support.mjs";
import { setup } from "./execution-support.mjs";
import { engine, hour, item, line, named, scope } from "./support.mjs";

const INVALID = "InvalidLineTransitionError";
const STALE = "StaleLineRevisionError";

const two = (extra = {}) => ({
  items: [item("i1", extra.destination), item("i2", extra.destination)],
  lines: [line("l1", { itemIds: ["i1"] })],
});
const move = (e, order, itemIds) => e.run("setLineItems", order, { lineId: "l1", itemIds });
const first = (order) => order.lines[0];
const state = (order) => [first(order).status, first(order).revision, first(order).itemIds];

const decide = (e, order, revision) =>
  core.AuthorizationCommands.authorizeLines(e.unitOfWork, scope, {
    idempotencyKey: e.key(),
    orderId: order.id,
    expectedRevision: order.revision,
    decidedBy: "cliente",
    channel: "phone",
    lines: [{ lineId: "l1", revision }],
  });

test("R2: moving an authorized line to another thing needs a new authorization", async () => {
  const e = engine();
  let order = await e.authorize((await e.open(two())).id);
  order = await move(e, order, ["i2"]);
  assert.deepEqual(state(order), ["pending", 2, ["i2"]]);
  await assert.rejects(e.run("startLine", order, { lineId: "l1" }), named(INVALID));
  await assert.rejects(decide(e, order, 1), named(STALE));
  order = (await decide(e, order, 2)).order;
  order = await e.run("startLine", order, { lineId: "l1" });
  assert.equal(first(order).status, "in_progress");
});

test("R2: adding, removing or assigning the first things is a scope change", async () => {
  const e = engine();
  for (const [from, to] of [
    [[], ["i1"]],
    [["i1"], []],
    [["i1"], ["i1", "i2"]],
    [["i1", "i2"], ["i2"]],
  ]) {
    const opened = await e.open({ ...two(), lines: [line("l1", { itemIds: from })] });
    const order = await move(e, await e.authorize(opened.id), to);
    assert.deepEqual(state(order), ["pending", 2, to]);
  }
});

test("R2: setting the same things again keeps the revision and the authorization", async () => {
  const e = engine();
  const opened = await e.open({ ...two(), lines: [line("l1", { itemIds: ["i1", "i2"] })] });
  let order = await e.authorize(opened.id);
  for (const itemIds of [
    ["i1", "i2"],
    ["i2", "i1"],
    ["i2", "i1", "i2"],
  ]) {
    order = await move(e, order, itemIds);
    assert.deepEqual(state(order), ["authorized", 1, ["i1", "i2"]]);
  }
});

test("R2: a held line leaves the wait and goes back to pending", async () => {
  const e = engine();
  let order = await e.authorize((await e.open(two())).id);
  order = await e.run("holdLine", order, { lineId: "l1", reason: "pieza" });
  e.at(hour(2));
  order = await move(e, order, ["i2"]);
  assert.deepEqual(state(order), ["pending", 2, ["i2"]]);
  assert.equal(first(order).reason, undefined);
  await assert.rejects(e.run("resumeLine", order, { lineId: "l1" }), named(INVALID));
});

test("R2: a running line without work goes back to pending", async () => {
  const e = engine();
  let order = await e.authorize((await e.open(two())).id);
  order = await e.run("startLine", order, { lineId: "l1" });
  assert.deepEqual(state(await move(e, order, ["i2"])), ["pending", 2, ["i2"]]);
});

test("R2: in an internal order the new revision is born authorized", async () => {
  const e = engine();
  const opened = await e.open({
    ...two({ destination: "scrap" }),
    type: "internal",
    customer: undefined,
  });
  const order = await move(e, opened, ["i2"]);
  assert.deepEqual(state(order), ["authorized", 2, ["i2"]]);
  const records = await core.AuthorizationQueries.listAuthorizations(e.unitOfWork, scope, order.id);
  assert.deepEqual(records.at(-1).lines, [{ lineId: "l1", revision: 2 }]);
});

const working = async (e) => {
  let order = await e.open({
    ...two(),
    lines: [line("l1", { quantity: qty("3"), itemIds: ["i1"] })],
  });
  order = await e.authorize(order.id);
  return e.run("startLine", order, { lineId: "l1" });
};

test("R2: a line with executed work keeps its things", async () => {
  const e = setup();
  let order = (await e.execute(await working(e), "x1", "1")).order;
  for (const itemIds of [["i2"], ["i1", "i2"], []]) {
    await e.rejects(order, () => move(e, order, itemIds), INVALID);
  }
  order = await move(e, order, ["i1"]);
  assert.deepEqual(state(order), ["in_progress", 1, ["i1"]]);
});

test("R2: a line with recorded consumption keeps its things until it is returned", async () => {
  const e = setup();
  for (const kind of ["used", "discarded"]) {
    const order = (await e.fact(await working(e), `${kind}-1`, kind, "1")).order;
    await e.rejects(order, () => move(e, order, ["i2"]), INVALID);
    assert.deepEqual(state(await move(e, order, ["i1"])), ["in_progress", 1, ["i1"]]);
  }
  let order = (await e.fact(await working(e), "used-2", "used", "1")).order;
  order = (await e.fact(order, "back-2", "returned", "1", { reversesFactId: "used-2" })).order;
  assert.deepEqual(state(await move(e, order, ["i2"])), ["pending", 2, ["i2"]]);
});

test("R2: a done line never moves to another thing, also in a reopened order", async () => {
  const e = closing();
  let order = await e.closable(two());
  await assert.rejects(move(e, order, ["i2"]), named("LineRequiresReopeningError"));
  assert.deepEqual(state(await move(e, order, ["i1"])), ["done", 1, ["i1"]]);
  order = await e.dispose(await e.get(order.id), thing("i2"), "returned_repaired");
  order = await e.reopen(await e.close(order));
  const before = await e.get(order.id);
  await assert.rejects(move(e, order, ["i2"]), named(INVALID));
  assert.deepEqual(await e.get(order.id), before);
});
