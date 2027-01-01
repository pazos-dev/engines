import test from "node:test";
import assert from "node:assert/strict";
import { qty } from "../domain/fixtures.mjs";
import { setup } from "./execution-support.mjs";
import { hour, other, scope } from "./support.mjs";

test("R4: an execution is an immutable fact with line, quantity, date and actor", async () => {
  const e = setup();
  const order = await e.working();
  e.at(hour(4));
  const result = await e.execute(order, "x1", "1.5");

  const expected = {
    executionId: "x1",
    orderId: order.id,
    lineId: "l1",
    quantity: "1.5",
    effectiveAt: hour(1).toISOString(),
    actorId: "ana",
    recordedAt: hour(4).toISOString(),
    lineRevision: 1,
    authorizationId: result.execution.authorizationId,
  };
  assert.equal(result.status, "applied");
  assert.deepEqual(result.execution, expected);
  assert.equal(result.order.revision, order.revision + 1);
  assert.equal(result.order.lines[0].executedQuantity, "1.5");
  assert.equal(result.order.lines[0].status, "in_progress");
  assert.equal(result.order.lines[0].revision, 1);
  assert.deepEqual(await e.getExecution("x1"), expected);
  assert.deepEqual(await e.executions(order.id), [expected]);
  const entry = (await e.history(order.id)).at(-1);
  assert.equal(entry.operation, "record-execution");
  assert.equal(entry.details.executionId, "x1");

  (await e.getExecution("x1")).quantity = "99";
  assert.equal((await e.getExecution("x1")).quantity, "1.5");
  assert.equal(await e.getExecution("nope"), null);
  assert.equal(await e.executions("nope"), null);
});

test("R4: reaching the target marks the line done and exceeding it is rejected", async () => {
  const e = setup();
  let order = await e.working();
  order = (await e.execute(order, "x1", "2")).order;
  await e.rejects(order, () => e.execute(order, "x2", "1.01"), "ExecutionExceedsTargetError");
  order = (await e.execute(order, "x2", "1.0")).order;
  assert.equal(order.lines[0].status, "done");
  assert.equal(order.technicalStatus, "done");
  await e.rejects(order, () => e.execute(order, "x3", "1"), "InvalidLineTransitionError");
});

test("R4: an execution needs a positive quantity, a valid date and an id", async () => {
  const e = setup();
  const order = await e.working();
  for (const [extra, name] of [
    [{ quantity: qty("0") }, "InvalidExecutionError"],
    [{ quantity: qty("-1") }, "InvalidExecutionError"],
    [{ quantity: "1" }, "InvalidExecutionError"],
    [{ effectiveAt: new Date("x") }, "InvalidExecutionError"],
    [{ executionId: " " }, "InvalidExecutionIdError"],
  ]) {
    await e.rejects(order, () => e.execute(order, "x1", "1", extra), name);
  }
});

test("R2: executing requires the current revision authorized and started", async () => {
  const e = setup();
  let order = await e.open();
  await e.rejects(order, () => e.execute(order, "x1", "1"), "InvalidLineTransitionError");
  order = await e.authorize(order.id);
  await e.rejects(order, () => e.execute(order, "x1", "1"), "InvalidLineTransitionError");
  order = await e.run("startLine", order, { lineId: "l1" });
  order = await e.run("changeLineScope", order, { lineId: "l1", scope: { quantity: qty("2") } });
  await e.rejects(order, () => e.execute(order, "x1", "1"), "InvalidLineTransitionError");
});

test("R4: same execution id and data replays, different data conflicts", async () => {
  const e = setup();
  const order = await e.working();
  const first = await e.execute(order, "x1", "1");
  const before = await e.history(order.id);
  const messages = e.messages();

  // Otra clave, otro actor y revision vieja: manda la identidad del hecho.
  e.at(hour(9));
  const again = await e.execute(order, "x1", "1.00", {}, { companyId: "c1", actorId: "eva" });
  assert.equal(again.status, "replayed");
  assert.deepEqual(again.execution, first.execution);
  assert.deepEqual(again.order, first.order);
  assert.deepEqual(await e.history(order.id), before);
  assert.deepEqual(e.messages(), messages);

  const current = first.order;
  for (const extra of [{ quantity: qty("2") }, { effectiveAt: hour(2) }, { lineId: "l9" }]) {
    await e.rejects(
      current,
      () => e.execute(current, "x1", "1", extra),
      "ExecutionFactConflictError",
    );
  }
  const second = await e.working();
  await e.rejects(second, () => e.execute(second, "x1", "1"), "ExecutionFactConflictError");
});

test("R4: partial executions count across a scope change", async () => {
  const e = setup();
  let order = await e.working();
  order = (await e.execute(order, "x1", "2")).order;
  await e.rejects(
    order,
    () => e.run("changeLineScope", order, { lineId: "l1", scope: { quantity: qty("1") } }),
    "TargetBelowExecutedError",
  );
  order = await e.run("changeLineScope", order, { lineId: "l1", scope: { quantity: qty("2") } });
  assert.equal(order.lines[0].executedQuantity, "2");
  await e.rejects(
    order,
    () => e.run("completeLine", order, { lineId: "l1" }),
    "InvalidLineTransitionError",
  );
  order = await e.authorize(order.id);
  order = await e.run("startLine", order, { lineId: "l1" });
  order = await e.run("completeLine", order, { lineId: "l1" });
  assert.equal(order.lines[0].status, "done");
});

test("R4: a line cannot be completed before its executions reach the target", async () => {
  const e = setup();
  let order = await e.working();
  order = (await e.execute(order, "x1", "2")).order;
  await e.rejects(
    order,
    () => e.run("completeLine", order, { lineId: "l1" }),
    "TargetNotReachedError",
  );
});

test("R6: executions require the expected revision and replay by key", async () => {
  const e = setup();
  const order = await e.working();
  for (const expectedRevision of [order.revision - 1, undefined]) {
    await e.rejects(
      order,
      () => e.execute(order, "x1", "1", { expectedRevision }),
      "StaleOrderRevisionError",
    );
  }
  const results = await Promise.allSettled([
    e.execute(order, "x1", "3"),
    e.execute(order, "x2", "3"),
  ]);
  assert.deepEqual(
    results.map((result) => result.status),
    ["fulfilled", "rejected"],
  );
  const extra = { idempotencyKey: "k" };
  const next = await e.working();
  const first = await e.execute(next, "x3", "1", extra);
  const again = await e.execute(next, "x3", "1", extra);
  assert.deepEqual([first.status, again.status], ["applied", "replayed"]);
  assert.deepEqual(again.order, first.order);
  await assert.rejects(e.execute(next, "x4", "1", extra), {
    name: "IdempotencyKeyConflictError",
  });
});

test("S24: executions are isolated by company", async () => {
  const e = setup();
  const order = await e.working();
  await e.execute(order, "x1", "1");
  assert.equal(await e.getExecution("x1", other), null);
  assert.equal(await e.executions(order.id, other), null);
  const theirs = await e.working("3", {}, other);
  assert.equal((await e.execute(theirs, "x1", "2", {}, other)).status, "applied");
  assert.equal((await e.getExecution("x1", scope)).quantity, "1");
});

test("S24: every execution publishes the data Warranty needs", async () => {
  const e = setup();
  const order = await e.working();
  await e.execute(order, "x1", "1.5");

  const [message, ...rest] = e.messages();
  assert.equal(rest.length, 0);
  assert.equal(message.producer, "workorder");
  assert.equal(message.messageId, '["execution","x1","recorded"]');
  assert.equal(message.idempotencyKey, message.messageId);
  assert.equal(message.topic, "workorder.execution-recorded");
  assert.equal(message.companyId, "c1");
  assert.equal(message.aggregateId, order.id);
  assert.equal(message.payloadVersion, 1);
  assert.deepEqual(message.payload, {
    payloadVersion: 1,
    executionId: "x1",
    workOrderId: order.id,
    lineId: "l1",
    quantity: "1.5",
    effectiveAt: hour(1).toISOString(),
    lineRevision: 1,
    authorizationId: (await e.getExecution("x1")).authorizationId,
  });
  assert.equal(message.status, "pending");
  assert.deepEqual(e.messages(other), []);
});
