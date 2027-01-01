import test from "node:test";
import assert from "node:assert/strict";
import { WorkOrderCommands, WorkOrderQueries } from "../../dist/index.js";
import { PROMISED, customer, engine, hour, named, other, scope } from "./support.mjs";

const list = (e, filter, page, who = scope) =>
  WorkOrderQueries.listOrders(e.unitOfWork, who, filter, page);
const numbers = (page) => page.items.map((order) => order.number);

test("get an order by id or number; unknown ones are null", async () => {
  const e = engine();
  const order = await e.open();
  e.at(hour(1));
  const found = await WorkOrderQueries.getOrderByNumber(e.unitOfWork, scope, 1000);

  assert.deepEqual(found, await e.get(order.id));
  assert.equal(found.id, order.id);
  assert.equal(found.remainingMs, PROMISED.getTime() - hour(1).getTime());
  assert.equal(found.overdue, false);
  assert.equal(await e.get("nope"), null);
  assert.equal(await WorkOrderQueries.getOrderByNumber(e.unitOfWork, scope, 1001), null);
  assert.equal(await WorkOrderQueries.getOrderByNumber(e.unitOfWork, other, 1000), null);
  await assert.rejects(
    WorkOrderQueries.getOrderByNumber(e.unitOfWork, scope, 999),
    named("InvalidOrderNumberError"),
  );
});

test("list filters by intake, type, party, status and delivery time", async () => {
  const e = engine();
  const { intake } = await WorkOrderCommands.openIntake(e.unitOfWork, scope, {
    idempotencyKey: e.key(),
    customer,
  });
  await e.open({ intakeId: intake.id, promisedAt: hour(1) });
  await e.open({ type: "internal", customer: undefined, promisedAt: hour(10), lines: [] });
  const third = await e.open({
    customer: { partyId: "party-2", snapshot: { name: "B" } },
    promisedAt: hour(100),
  });
  await e.run("cancelLine", third, { lineId: "l1", reason: "no" });
  e.at(hour(2));

  assert.deepEqual(numbers(await list(e)), [1000, 1001, 1002]);
  assert.deepEqual(numbers(await list(e, { intakeId: intake.id })), [1000]);
  assert.deepEqual(numbers(await list(e, { type: "internal" })), [1001]);
  assert.deepEqual(numbers(await list(e, { partyId: "party-2" })), [1002]);
  assert.deepEqual(numbers(await list(e, { technicalStatus: "cancelled" })), [1002]);
  assert.deepEqual(numbers(await list(e, { overdue: true })), [1000]);
  assert.deepEqual(numbers(await list(e, { overdue: false })), [1001, 1002]);
  assert.deepEqual(numbers(await list(e, { maxRemainingMs: 8 * 3600000 })), [1000, 1001]);
  assert.deepEqual(numbers(await list(e, { overdue: false, maxRemainingMs: 8 * 3600000 })), [1001]);
  const [late] = (await list(e, { overdue: true })).items;
  assert.deepEqual([late.remainingMs, late.overdue], [-3600000, true]);
  for (const filter of [
    { type: "x" },
    { technicalStatus: "x" },
    { overdue: 1 },
    { maxRemainingMs: 1.5 },
    null,
  ]) {
    await assert.rejects(list(e, filter), named("InvalidOrderQueryError"));
  }
});

test("list pages with a cursor bound to the company and the filter", async () => {
  const e = engine();
  await e.open();
  await e.open();
  await e.open();
  const first = await list(e, {}, { limit: 2, total: true });
  const second = await list(e, {}, { limit: 2, cursor: first.nextCursor });

  assert.deepEqual([numbers(first), first.total], [[1000, 1001], 3]);
  assert.deepEqual(numbers(second), [1002]);
  assert.equal("nextCursor" in second, false);
  assert.equal("total" in second, false);
  const cursor = first.nextCursor;
  await assert.rejects(list(e, { overdue: false }, { cursor }), named("InvalidPageCursorError"));
  await assert.rejects(list(e, {}, { cursor }, other), named("InvalidPageCursorError"));
  await assert.rejects(
    list(e, {}, { cursor: cursor.replace("1001", "1002") }),
    named("InvalidPageCursorError"),
  );
  await assert.rejects(list(e, {}, { limit: 101 }), named("InvalidPageLimitError"));
});

test("waited time counts the hold in progress against the clock", async () => {
  const e = engine();
  const order = await e.open();
  const authorized = await e.authorize(order.id);
  await e.run("holdLine", authorized, { lineId: "l1", reason: "pieza" });
  e.at(hour(4));
  const waited = () => WorkOrderQueries.waitedTime(e.unitOfWork, scope, order.id);

  assert.deepEqual(await waited(), { orderId: order.id, waitedMs: 4 * 3600000 });
  assert.equal(await WorkOrderQueries.waitedTime(e.unitOfWork, scope, "nope"), null);
});

test("a filter exposed through getters is applied and binds the cursor", async () => {
  const e = engine();
  await e.open();
  await e.open({ type: "internal", customer: undefined, lines: [] });
  await e.open({ type: "internal", customer: undefined, lines: [] });
  class Filter {
    get type() {
      return "internal";
    }
  }
  const first = await list(e, new Filter(), { limit: 1, total: true });

  assert.deepEqual([numbers(first), first.total], [[1001], 2]);
  const next = await list(e, { type: "internal" }, { cursor: first.nextCursor });
  assert.deepEqual(numbers(next), [1002]);
  await assert.rejects(list(e, {}, { cursor: first.nextCursor }), named("InvalidPageCursorError"));
});
