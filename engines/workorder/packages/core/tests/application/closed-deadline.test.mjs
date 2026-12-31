import test from "node:test";
import assert from "node:assert/strict";
import * as core from "../../dist/index.js";
import { closing } from "./closing-support.mjs";
import { PROMISED, hour, line, scope } from "./support.mjs";

const LATE = new Date(PROMISED.getTime() + 3600000);
const ids = async (e, filter) => {
  const page = await core.WorkOrderQueries.listOrders(e.unitOfWork, scope, filter, {
    total: true,
  });
  assert.equal(page.total, page.items.length);
  return page.items.map((order) => order.id);
};
const views = async (e, order) => [
  await e.get(order.id),
  await core.WorkOrderQueries.getOrderByNumber(e.unitOfWork, scope, order.number),
  (await core.WorkOrderQueries.listOrders(e.unitOfWork, scope)).items.find(
    (entry) => entry.id === order.id,
  ),
];

test("S33: a closed order is not overdue and has no remaining time", async () => {
  const e = closing();
  const closed = await e.close(await e.closable());
  const open = await e.open({ lines: [line()] });
  e.at(LATE);
  for (const view of await views(e, closed)) {
    assert.equal(view.overdue, false);
    assert.equal("remainingMs" in view, false);
  }
  for (const view of await views(e, open)) {
    assert.equal(view.overdue, true);
    assert.equal(view.remainingMs, -3600000);
  }
  assert.deepEqual(await ids(e, { overdue: true }), [open.id]);
  assert.deepEqual(await ids(e, { maxRemainingMs: 0 }), [open.id]);
  assert.deepEqual(await ids(e, {}), [closed.id, open.id]);
});

test("S33: closed orders are also left out of the not-overdue filter", async () => {
  const e = closing();
  await e.close(await e.closable());
  const open = await e.open({ lines: [line()] });
  e.at(hour(2));
  assert.deepEqual(await ids(e, { overdue: false }), [open.id]);
  assert.deepEqual(await ids(e, { maxRemainingMs: 8.64e15 }), [open.id]);
});

test("S33: reopening makes the deadline count again", async () => {
  const e = closing();
  const order = await e.reopen(await e.close(await e.closable()));
  e.at(LATE);
  for (const view of await views(e, order)) {
    assert.equal(view.overdue, true);
    assert.equal(view.remainingMs, -3600000);
  }
  assert.deepEqual(await ids(e, { overdue: true }), [order.id]);
  assert.deepEqual(await ids(e, { maxRemainingMs: 0 }), [order.id]);
});
