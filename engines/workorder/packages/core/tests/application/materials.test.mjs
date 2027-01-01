import test from "node:test";
import assert from "node:assert/strict";
import { qty } from "../domain/fixtures.mjs";
import { setup } from "./execution-support.mjs";
import { hour, line, other } from "./support.mjs";

const planned = [{ materialRef: "m1", quantity: qty("2"), unit: "un" }];
const change = (e, order, materials) =>
  e.run("changeLineScope", order, { lineId: "l1", scope: { materials } });

test("R2: planned materials are part of the line scope", async () => {
  const e = setup();
  let order = await e.working("1", { materials: planned });
  assert.deepEqual(order.lines[0].materials, [{ materialRef: "m1", quantity: "2", unit: "un" }]);
  order = await change(e, order, [{ materialRef: "m2", quantity: qty("0.5"), unit: "m" }]);
  assert.equal(order.lines[0].revision, 2);
  assert.equal(order.lines[0].status, "pending");
  assert.deepEqual(order.lines[0].materials, [{ materialRef: "m2", quantity: "0.5", unit: "m" }]);
  order = await change(e, order, []);
  assert.equal(order.lines[0].revision, 3);
  assert.deepEqual(order.lines[0].materials, []);
});

test("R2: planned materials need a ref, a unit and a positive quantity, without holes", async () => {
  const e = setup();
  const order = await e.working();
  const good = planned[0];
  const holes = [good];
  holes.length = 2;
  for (const materials of [
    [{ ...good, materialRef: " " }],
    [{ ...good, unit: "" }],
    [{ ...good, quantity: qty("0") }],
    [{ ...good, quantity: 1 }],
    [good, good],
    holes,
    "m1",
  ]) {
    await e.rejects(order, () => change(e, order, materials), "InvalidPlannedMaterialError");
  }
  await assert.rejects(e.open({ lines: [line("l1", { materials: holes })] }), {
    name: "InvalidPlannedMaterialError",
  });
});

test("R5: a material fact is immutable and does not change the line revision", async () => {
  const e = setup();
  const order = await e.working();
  e.at(hour(2));
  const result = await e.fact(order, "f1", "used", "2.5");
  const expected = {
    factId: "f1",
    orderId: order.id,
    lineId: "l1",
    kind: "used",
    materialRef: "m1",
    unit: "un",
    quantity: "2.5",
    actorId: "ana",
    recordedAt: hour(2).toISOString(),
  };
  assert.equal(result.status, "applied");
  assert.deepEqual(result.fact, expected);
  assert.equal(result.order.revision, order.revision + 1);
  assert.equal(result.order.lines[0].revision, 1);
  assert.equal(result.order.lines[0].status, "in_progress");
  assert.deepEqual(await e.facts(order.id), [expected]);
  assert.equal((await e.history(order.id)).at(-1).operation, "record-material-fact");
  assert.deepEqual(await e.facts(order.id, other), null);
});

test("R5: a material fact needs a known kind, ref, unit, positive quantity and id", async () => {
  const e = setup();
  const order = await e.working();
  for (const [extra, name] of [
    [{ kind: "planned" }, "InvalidMaterialFactError"],
    [{ materialRef: "" }, "InvalidMaterialFactError"],
    [{ unit: " " }, "InvalidMaterialFactError"],
    [{ quantity: qty("0") }, "InvalidMaterialFactError"],
    [{ factId: "" }, "InvalidMaterialFactIdError"],
    [{ lineId: "l9" }, "UnknownOrderLineError"],
  ]) {
    await e.rejects(order, () => e.fact(order, "f1", "used", "1", extra), name);
  }
});

test("R5: returned reverses recorded consumption up to the net amount", async () => {
  const e = setup();
  let order = await e.working();
  await e.rejects(
    order,
    () => e.fact(order, "f0", "returned", "1"),
    "InvalidMaterialReversalError",
  );
  order = (await e.fact(order, "f1", "used", "2")).order;
  order = (await e.fact(order, "f2", "discarded", "1")).order;
  for (const extra of [{ materialRef: "m2" }, { unit: "m" }]) {
    await e.rejects(
      order,
      () => e.fact(order, "f3", "returned", "1", { ...extra, reversesFactId: "f1" }),
      "InvalidMaterialReversalError",
    );
  }
  const back = (factId, quantity, reversesFactId) =>
    e.fact(order, factId, "returned", quantity, { reversesFactId });
  order = (await back("f3", "2", "f1")).order;
  await e.rejects(order, () => back("f4", "1.1", "f2"), "ReturnExceedsConsumptionError");
  order = (await back("f4", "1", "f2")).order;
  await e.rejects(order, () => back("f5", "1", "f1"), "ReturnExceedsConsumptionError");
});

test("R6: same material fact id and data replays, different data conflicts", async () => {
  const e = setup();
  const order = await e.working();
  const first = await e.fact(order, "f1", "used", "2");
  const history = await e.history(order.id);
  const again = await e.fact(order, "f1", "used", "2.0");
  assert.equal(again.status, "replayed");
  assert.deepEqual(again.fact, first.fact);
  assert.deepEqual(await e.history(order.id), history);
  assert.equal((await e.facts(order.id)).length, 1);
  for (const extra of [
    { kind: "discarded" },
    { materialRef: "m2" },
    { unit: "m" },
    { quantity: qty("1") },
    { lineId: "l9" },
  ]) {
    await e.rejects(
      first.order,
      () => e.fact(first.order, "f1", "used", "2", extra),
      "MaterialFactConflictError",
    );
  }
  await e.rejects(
    first.order,
    () => e.fact(first.order, "f2", "used", "1", { expectedRevision: order.revision }),
    "StaleOrderRevisionError",
  );
});

test("R5: unpublished facts are published once when the line is done, later ones at once", async () => {
  const e = setup();
  let order = await e.working("1");
  order = (await e.fact(order, "f1", "used", "2")).order;
  order = (await e.fact(order, "f2", "returned", "1", { reversesFactId: "f1" })).order;
  assert.deepEqual(e.messages(), []);
  e.at(hour(3));
  order = (await e.execute(order, "x1", "1")).order;
  assert.deepEqual(e.materialIds(), ["f1", "f2"]);
  order = (await e.fact(order, "f3", "discarded", "1")).order;
  assert.deepEqual(e.materialIds(), ["f1", "f2", "f3"]);
  await e.fact(order, "f3", "discarded", "1");
  assert.deepEqual(e.materialIds(), ["f1", "f2", "f3"]);

  const message = e
    .messages()
    .find((entry) => entry.messageId === '["material-fact","f1","recorded"]');
  assert.equal(message.topic, "workorder.material-fact-recorded");
  assert.equal(message.idempotencyKey, message.messageId);
  assert.equal(message.aggregateId, order.id);
  assert.deepEqual(message.payload, {
    payloadVersion: 1,
    factId: "f1",
    workOrderId: order.id,
    lineId: "l1",
    kind: "used",
    materialRef: "m1",
    unit: "un",
    quantity: "2",
    recordedAt: "2026-03-01T10:00:00.000Z",
  });
});

test("R5: cancelling or rejecting a line publishes its pending facts", async () => {
  const e = setup();
  let order = await e.working();
  order = (await e.fact(order, "f1", "used", "2")).order;
  order = await e.run("cancelLine", order, { lineId: "l1", reason: "no" });
  assert.deepEqual(e.materialIds(), ["f1"]);
  await e.fact(order, "f2", "returned", "2", { reversesFactId: "f1" });
  assert.deepEqual(e.materialIds(), ["f1", "f2"]);

  let next = await e.working("2");
  next = (await e.fact(next, "f3", "used", "1")).order;
  next = await change(e, next, planned);
  assert.deepEqual(e.materialIds(), ["f1", "f2"]);
  const { AuthorizationCommands } = await import("../../dist/index.js");
  await AuthorizationCommands.rejectLines(
    e.unitOfWork,
    { companyId: "c1", actorId: "ana" },
    {
      idempotencyKey: "reject",
      orderId: next.id,
      expectedRevision: next.revision,
      decidedBy: "cliente",
      channel: "phone",
      reason: "caro",
      lines: [{ lineId: "l1", revision: 2 }],
    },
  );
  assert.deepEqual(e.materialIds(), ["f1", "f2", "f3"]);
});

test("R6: state, history and outbox are atomic", async () => {
  const e = setup();
  let order = await e.working("1");
  order = (await e.fact(order, "f1", "used", "1")).order;
  const failing = {
    ...e.unitOfWork,
    run: (scope, work) =>
      e.unitOfWork.run(scope, (tx) =>
        work({
          ...tx,
          history: {
            ...tx.history,
            append: async () => {
              throw new Error("history down");
            },
          },
        }),
      ),
  };
  const before = await e.get(order.id);
  const history = await e.history(order.id);
  const { ExecutionCommands } = await import("../../dist/index.js");
  const record = (unitOfWork) =>
    ExecutionCommands.recordExecution(
      unitOfWork,
      { companyId: "c1", actorId: "ana" },
      {
        idempotencyKey: "atomic",
        orderId: order.id,
        expectedRevision: order.revision,
        lineId: "l1",
        executionId: "x1",
        quantity: qty("1"),
        effectiveAt: hour(1),
      },
    );
  await assert.rejects(record(failing), /history down/);
  assert.deepEqual(await e.get(order.id), before);
  assert.deepEqual(await e.history(order.id), history);
  assert.equal(await e.getExecution("x1"), null);
  assert.deepEqual(e.messages(), []);

  assert.equal((await record(e.unitOfWork)).status, "applied");
  assert.equal((await e.history(order.id)).length, history.length + 1);
  assert.equal((await e.executions(order.id)).length, 1);
  assert.deepEqual(
    e
      .messages()
      .map((message) => message.messageId)
      .toSorted(),
    ['["execution","x1","recorded"]', '["material-fact","f1","recorded"]'],
  );
});

test("R2: null planned materials are rejected when creating a line", async () => {
  const e = setup();
  const invalid = line("l2", { materials: null });
  await assert.rejects(e.open({ lines: [invalid] }), { name: "InvalidPlannedMaterialError" });
  const order = await e.working();
  await e.rejects(
    order,
    () => e.run("addLine", order, { line: invalid }),
    "InvalidPlannedMaterialError",
  );
  await e.rejects(order, () => change(e, order, null), "InvalidPlannedMaterialError");
});
