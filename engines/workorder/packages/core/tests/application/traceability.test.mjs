import test from "node:test";
import assert from "node:assert/strict";
import * as core from "../../dist/index.js";
import { qty } from "../domain/fixtures.mjs";
import { setup } from "./execution-support.mjs";
import { hour, line, scope } from "./support.mjs";

const reversing = (factId) => ({ reversesFactId: factId });
/** Deja la linea cancelada, con lo que sus consumos salen al outbox. */
const publish = (e, order) => e.run("cancelLine", order, { lineId: "l1", reason: "no" });

test("S36: a return or a rejection references the consumption it reverses", async () => {
  const e = setup();
  let order = await e.working();
  order = (await e.fact(order, "f1", "used", "2")).order;
  order = (await e.fact(order, "f2", "discarded", "1")).order;
  const returned = await e.fact(order, "f3", "returned", "1", reversing("f1"));
  assert.equal(returned.fact.kind, "returned");
  assert.equal(returned.fact.reversesFactId, "f1");
  order = await publish(e, returned.order);
  const rejected = await e.fact(order, "f4", "rejected", "1", reversing("f2"));
  assert.equal(rejected.fact.kind, "rejected");
  assert.equal(rejected.fact.reversesFactId, "f2");
  const listed = await e.facts(order.id);
  assert.deepEqual(
    listed.map((fact) => [fact.factId, fact.reversesFactId]),
    [
      ["f1", undefined],
      ["f2", undefined],
      ["f3", "f1"],
      ["f4", "f2"],
    ],
  );
  assert.equal((await e.history(order.id)).at(-1).details.reversesFactId, "f2");
});

test("S36: the reference must be a consumption of the same line, material and unit", async () => {
  const e = setup();
  let order = await e.working("3");
  order = await e.run("addLine", order, { line: line("l2") });
  order = (await e.fact(order, "f1", "used", "2")).order;
  order = (await e.fact(order, "f2", "returned", "1", reversing("f1"))).order;
  order = await publish(e, order);
  order = (await e.fact(order, "f3", "rejected", "0.5", reversing("f1"))).order;
  const elsewhere = await e.working();
  await e.fact(elsewhere, "g1", "used", "5");
  for (const kind of ["returned", "rejected"]) {
    for (const extra of [
      {},
      reversing(" "),
      reversing("missing"),
      reversing("g1"),
      reversing("f2"),
      reversing("f3"),
      reversing("f9"),
      { ...reversing("f1"), lineId: "l2" },
      { ...reversing("f1"), materialRef: "m2" },
      { ...reversing("f1"), unit: "m" },
    ]) {
      await e.rejects(
        order,
        () => e.fact(order, "f9", kind, "0.1", extra),
        "InvalidMaterialReversalError",
      );
    }
  }
  for (const kind of ["used", "discarded"]) {
    await e.rejects(
      order,
      () => e.fact(order, "f9", kind, "1", reversing("f1")),
      "InvalidMaterialReversalError",
    );
  }
});

test("S36: returns and rejections together never exceed the referenced consumption", async () => {
  const e = setup();
  let order = await e.working();
  order = (await e.fact(order, "f1", "used", "2")).order;
  // Otro consumo del mismo material no amplia lo que se puede revertir de f1.
  order = (await e.fact(order, "f2", "used", "5")).order;
  order = (await e.fact(order, "f3", "returned", "1.5", reversing("f1"))).order;
  order = await publish(e, order);
  for (const kind of ["returned", "rejected"]) {
    await e.rejects(
      order,
      () => e.fact(order, "f4", kind, "0.6", reversing("f1")),
      "ReturnExceedsConsumptionError",
    );
  }
  order = (await e.fact(order, "f4", "rejected", "0.5", reversing("f1"))).order;
  await e.rejects(
    order,
    () => e.fact(order, "f5", "returned", "0.01", reversing("f1")),
    "ReturnExceedsConsumptionError",
  );
  // El limite no afecta a los demas consumos, y un replay no vuelve a contar.
  const again = await e.fact(order, "f4", "rejected", "0.50", reversing("f1"));
  assert.equal(again.status, "replayed");
  await e.fact(order, "f5", "returned", "5", reversing("f2"));
});

test("S36: the reference is part of the fact identity", async () => {
  const e = setup();
  let order = await e.working();
  order = (await e.fact(order, "f1", "used", "2")).order;
  order = (await e.fact(order, "f2", "used", "2")).order;
  order = (await e.fact(order, "f3", "returned", "1", reversing("f1"))).order;
  for (const [kind, extra] of [
    ["returned", reversing("f2")],
    ["rejected", reversing("f1")],
  ]) {
    await e.rejects(
      order,
      () => e.fact(order, "f3", kind, "1", extra),
      "MaterialFactConflictError",
    );
  }
});

test("S36: concurrent reversals of one consumption cannot exceed it", async () => {
  const e = setup();
  let order = await e.working();
  order = (await e.fact(order, "f1", "used", "1")).order;
  const results = await Promise.allSettled(
    ["f2", "f3"].map((id) => e.fact(order, id, "returned", "1", reversing("f1"))),
  );
  assert.deepEqual(results.map((result) => result.status).toSorted(), ["fulfilled", "rejected"]);
  assert.equal(results.find((r) => r.status === "rejected").reason.name, "StaleOrderRevisionError");
  assert.equal((await e.facts(order.id)).length, 2);
});

test("S36: a rejection is compensation, so a closed order with the thing gone accepts it", async () => {
  const e = setup();
  let order = await e.working();
  order = (await e.fact(order, "f1", "used", "2")).order;
  order = await e.run("cancelLine", order, { lineId: "l1", reason: "no" });
  await e.fact(order, "f2", "rejected", "2", reversing("f1"));
  const payload = e.published("workorder.material-fact-recorded").at(-1);
  assert.equal(payload.kind, "rejected");
  assert.equal(payload.reversesFactId, "f1");
  assert.equal("reversesFactId" in e.published("workorder.material-fact-recorded")[0], false);
});

const execution = async (e, id) => {
  const { lineRevision, authorizationId } = await e.getExecution(id);
  return { lineRevision, authorizationId };
};
const authorizations = (e, orderId) =>
  core.AuthorizationQueries.listAuthorizations(e.unitOfWork, scope, orderId);

test("S36: an execution stores the line revision and the authorization that covered it", async () => {
  const e = setup();
  let order = await e.working("3");
  const first = await e.execute(order, "x1", "1");
  order = await e.run("changeLineScope", first.order, {
    lineId: "l1",
    scope: { quantity: qty("4") },
  });
  order = (
    await core.AuthorizationCommands.authorizeLines(e.unitOfWork, scope, {
      idempotencyKey: e.key(),
      orderId: order.id,
      expectedRevision: order.revision,
      decidedBy: "cliente",
      channel: "phone",
      lines: [{ lineId: "l1", revision: 2 }],
    })
  ).order;
  order = await e.run("startLine", order, { lineId: "l1" });
  const second = await e.execute(order, "x2", "1");
  const [one, two] = await authorizations(e, order.id);
  assert.deepEqual(await execution(e, "x1"), { lineRevision: 1, authorizationId: one.id });
  assert.deepEqual(await execution(e, "x2"), { lineRevision: 2, authorizationId: two.id });
  assert.equal(first.execution.authorizationId, one.id);
  assert.equal(second.execution.lineRevision, 2);
  assert.deepEqual(
    (await e.executions(order.id)).map((entry) => entry.lineRevision),
    [1, 2],
  );
  assert.deepEqual(e.published("workorder.execution-recorded").at(-1), {
    payloadVersion: 1,
    executionId: "x2",
    workOrderId: order.id,
    lineId: "l1",
    quantity: "1",
    effectiveAt: hour(1).toISOString(),
    lineRevision: 2,
    authorizationId: two.id,
  });
  // El replay de una ejecucion de una revision anterior conserva su cobertura.
  const replay = await e.execute(second.order, "x1", "1");
  assert.equal(replay.status, "replayed");
  assert.deepEqual(replay.execution, first.execution);
});

test("S36: an internal order's executions carry its born authorization", async () => {
  const e = setup();
  let order = await e.open({ type: "internal", customer: undefined, lines: [line("l1")] });
  order = await e.run("startLine", order, { lineId: "l1" });
  await e.execute(order, "x1", "1");
  const [born] = await authorizations(e, order.id);
  assert.deepEqual(await execution(e, "x1"), { lineRevision: 1, authorizationId: born.id });
});

test("S36: a consumption Inventory has not received cannot be rejected", async () => {
  const e = setup();
  let order = await e.working();
  order = (await e.fact(order, "f1", "used", "2")).order;
  await e.rejects(
    order,
    () => e.fact(order, "f2", "rejected", "2", reversing("f1")),
    "InvalidMaterialReversalError",
  );
  assert.deepEqual(e.materialIds(), []);
  order = await publish(e, order);
  await e.fact(order, "f2", "rejected", "2", reversing("f1"));
  assert.deepEqual(e.materialIds(), ["f1", "f2"]);
});

test("S36: returning an unpublished consumption publishes both, in order", async () => {
  const e = setup();
  let order = await e.working();
  order = (await e.fact(order, "f1", "used", "2")).order;
  order = (await e.fact(order, "f2", "returned", "2", reversing("f1"))).order;
  assert.deepEqual(e.materialIds(), []);
  await publish(e, order);
  assert.deepEqual(e.materialIds(), ["f1", "f2"]);
});

test("S36: a return stored without reference still replays by its permanent identity", async () => {
  const e = setup();
  let order = await e.working();
  order = (await e.fact(order, "f1", "used", "2")).order;
  const legacy = core.MaterialFact.rehydrate({
    id: "old",
    orderId: order.id,
    lineId: "l1",
    kind: "returned",
    materialRef: "m1",
    unit: "un",
    quantity: "1",
    actorId: "ana",
    recordedAt: hour(1),
  });
  await e.unitOfWork.run(scope, (tx) => tx.materialFacts.insert(legacy));
  const history = await e.history(order.id);
  const again = await e.fact(order, "old", "returned", "1.0");
  assert.equal(again.status, "replayed");
  assert.equal(again.fact.factId, "old");
  assert.equal("reversesFactId" in again.fact, false);
  assert.deepEqual(await e.history(order.id), history);
  assert.deepEqual(e.materialIds(), []);
  for (const [quantity, extra] of [
    ["2", {}],
    ["1", reversing("f1")],
  ]) {
    await e.rejects(
      order,
      () => e.fact(order, "old", "returned", quantity, extra),
      "MaterialFactConflictError",
    );
  }
  await e.rejects(
    order,
    () => e.fact(order, "new", "returned", "1"),
    "InvalidMaterialReversalError",
  );
});
