import test from "node:test";
import assert from "node:assert/strict";
import * as core from "../../dist/index.js";
import { qty } from "../domain/fixtures.mjs";
import { setup } from "./execution-support.mjs";
import { hour, item, line, named, scope } from "./support.mjs";

const INVALID = "InvalidLineTransitionError";
const ONSITE = { items: [], description: "Instalar", place: "Local" };
const INTERNAL = { type: "internal", customer: undefined };

const add = (e, order, id = "i2", type = "customer") =>
  e.run("addItem", order, { item: item(id, type === "internal" ? "scrap" : undefined) });
const find = (order, id) => order.lines.find((entry) => entry.id === id);
const state = (order, id = "l1") => {
  const { status, revision, itemIds } = find(order, id);
  return [status, revision, itemIds];
};

/** Abre la orden y lleva l1 al estado pedido. */
async function at(e, status, extra = {}) {
  let order = await e.open({ lines: [line("l1", { quantity: qty("2") })], ...extra });
  if (status === "pending") return order;
  if (order.type === "customer") order = await e.authorize(order.id);
  if (status === "authorized") return order;
  if (status === "cancelled") return e.run("cancelLine", order, { lineId: "l1", reason: "no" });
  order = await e.run("startLine", order, { lineId: "l1" });
  if (status === "on_hold") return e.run("holdLine", order, { lineId: "l1", reason: "pieza" });
  if (status === "done") return (await e.execute(order, `x-${e.key()}`, "2")).order;
  return order;
}

const decide = (e, order, revision) =>
  core.AuthorizationCommands.authorizeLines(e.unitOfWork, scope, {
    idempotencyKey: e.key(),
    orderId: order.id,
    expectedRevision: order.revision,
    decidedBy: "cliente",
    channel: "phone",
    lines: [{ lineId: "l1", revision }],
  });

test("R2: a new item pins a decided whole-order line to the items the order had", async () => {
  const e = setup();
  const two = { items: [item("i1"), item("i2")] };
  for (const status of ["authorized", "on_hold", "in_progress", "done"]) {
    const order = await add(e, await at(e, status, two), "i3");
    assert.deepEqual(state(order), [status, 1, ["i1", "i2"]]);
  }
  // La autorizacion sigue valiendo para lo que cubria.
  let order = await add(e, await at(e, "authorized"));
  order = await e.run("startLine", order, { lineId: "l1" });
  assert.deepEqual(state(order), ["in_progress", 1, ["i1"]]);
});

test("R2: pending and cancelled lines without work keep meaning the whole order", async () => {
  const e = setup();
  for (const status of ["pending", "cancelled"]) {
    const order = await add(e, await at(e, status));
    assert.deepEqual(state(order), [status, 1, []]);
  }
});

test("R2: work or net consumption pins a line in any state", async () => {
  const e = setup();
  const used = (await e.fact(await at(e, "pending"), "used-1", "used", "1")).order;
  assert.deepEqual(state(await add(e, used)), ["pending", 1, ["i1"]]);

  const running = (await e.execute(await at(e, "in_progress"), "x1", "1")).order;
  const cancelled = await e.run("cancelLine", running, { lineId: "l1", reason: "no" });
  assert.deepEqual(state(await add(e, cancelled)), ["cancelled", 1, ["i1"]]);

  let back = (await e.fact(await at(e, "pending"), "used-2", "used", "1")).order;
  back = (await e.fact(back, "back-2", "returned", "1", { reversesFactId: "used-2" })).order;
  assert.deepEqual(state(await add(e, back)), ["pending", 1, []]);
});

test("R2: a line that already names its items is left alone", async () => {
  const e = setup();
  const order = await at(e, "authorized", { lines: [line("l1", { itemIds: ["i1"] })] });
  assert.deepEqual(state(await add(e, order)), ["authorized", 1, ["i1"]]);
});

test("R2: the first item of an on-site order is a new scope for lines without work", async () => {
  const e = setup();
  for (const status of ["pending", "authorized", "on_hold", "in_progress"]) {
    const before = await at(e, status, ONSITE);
    e.at(hour(2));
    const order = await add(e, before, "i1");
    assert.deepEqual(state(order), ["pending", 2, []]);
    assert.equal(find(order, "l1").reason, undefined);
    await assert.rejects(e.run("startLine", order, { lineId: "l1" }), named(INVALID));
    await assert.rejects(decide(e, order, 1), named("StaleLineRevisionError"));
    assert.equal((await decide(e, order, 2)).status, "applied");
  }
  const cancelled = await add(e, await at(e, "cancelled", ONSITE), "i1");
  assert.deepEqual(state(cancelled), ["cancelled", 1, []]);
});

test("R2: in an internal on-site order the new revision is born authorized", async () => {
  const e = setup();
  const opened = await at(e, "in_progress", { ...ONSITE, ...INTERNAL });
  const order = await add(e, opened, "i1", "internal");
  assert.deepEqual(state(order), ["authorized", 2, []]);
  const records = await core.AuthorizationQueries.listAuthorizations(e.unitOfWork, scope, order.id);
  assert.deepEqual(records.at(-1).lines, [{ lineId: "l1", revision: 2 }]);
});

test("R2: an on-site order with worked or consumed lines takes no first item", async () => {
  const e = setup();
  const executed = (await e.execute(await at(e, "in_progress", ONSITE), "x1", "1")).order;
  const done = await at(e, "done", ONSITE);
  const used = (await e.fact(await at(e, "pending", ONSITE), "used-1", "used", "1")).order;
  for (const order of [executed, done, used]) {
    await e.rejects(order, () => add(e, order, "i1"), INVALID);
  }
  const back = await e.fact(used, "back-1", "returned", "1", { reversesFactId: "used-1" });
  assert.deepEqual(state(await add(e, back.order, "i1")), ["pending", 2, []]);
});

test("R1: a closed on-site order reports that it is closed", async () => {
  const e = setup();
  const done = await at(e, "done", ONSITE);
  const closed = (
    await core.ClosingCommands.closeOrder(e.unitOfWork, scope, {
      idempotencyKey: e.key(),
      orderId: done.id,
      expectedRevision: done.revision,
    })
  ).order;
  await e.rejects(closed, () => add(e, closed, "i1"), "OrderClosedError");
});
