import test from "node:test";
import assert from "node:assert/strict";
import * as core from "../../dist/index.js";
import { qty } from "../domain/fixtures.mjs";
import { engine, hour, line, named, other, scope } from "./support.mjs";

const { AuthorizationCommands, AuthorizationQueries } = core;

const decision = (order, lines, extra = {}) => ({
  orderId: order.id,
  expectedRevision: order.revision,
  decidedBy: "Juan Perez",
  channel: "whatsapp",
  lines,
  ...extra,
});
const first = [{ lineId: "l1", revision: 1 }];
const two = { lines: [line("l1"), line("l2")] };

function setup() {
  const e = engine();
  const decide = (command, order, lines, extra = {}, who = scope) =>
    AuthorizationCommands[command](e.unitOfWork, who, {
      idempotencyKey: e.key(),
      ...decision(order, lines, extra),
    });
  const records = (orderId, who = scope) =>
    AuthorizationQueries.listAuthorizations(e.unitOfWork, who, orderId);
  /** Nada cambio: ni la orden, ni las decisiones, ni el historial. */
  const snapshot = async (id) => ({
    order: await e.get(id),
    records: await records(id),
    history: await e.history(id),
  });
  const rejects = async (order, operation, name) => {
    const before = await snapshot(order.id);
    await assert.rejects(operation(), named(name));
    assert.deepEqual(await snapshot(order.id), before);
  };
  return { ...e, decide, records, rejects };
}

test("S22: an approval records who, actor, time, channel, pairs and quote, without money", async () => {
  const e = setup();
  const order = await e.open(two);
  e.at(hour(3));
  const lines = [
    { lineId: "l1", revision: 1 },
    { lineId: "l2", revision: 1 },
  ];
  const result = await e.decide("authorizeLines", order, lines, { quoteRef: "quote-7" });

  assert.equal(result.status, "applied");
  assert.equal(result.order.revision, order.revision + 1);
  assert.deepEqual(
    result.order.lines.map((entry) => entry.status),
    ["authorized", "authorized"],
  );
  const [record, ...rest] = await e.records(order.id);
  assert.equal(rest.length, 0);
  assert.deepEqual(record, {
    id: record.id,
    orderId: order.id,
    source: "customer",
    decision: "approved",
    decidedBy: "Juan Perez",
    channel: "whatsapp",
    quoteRef: "quote-7",
    lines,
    actorId: "ana",
    at: hour(3).toISOString(),
  });
  const entry = (await e.history(order.id)).at(-1);
  assert.equal(entry.operation, "authorize-lines");
  assert.equal(entry.actorId, "ana");
  assert.equal(entry.at, hour(3).toISOString());
  assert.equal(entry.revision, result.order.revision);
  assert.equal(entry.details.authorizationId, record.id);
  assert.deepEqual(entry.details.lines, lines);
});

test("R2: a rejection cancels the line with its reason and records it", async () => {
  const e = setup();
  const order = await e.open(two);
  const { order: next } = await e.decide("rejectLines", order, first, { reason: "muy caro" });

  assert.equal(next.lines[0].status, "cancelled");
  assert.equal(next.lines[0].reason, "muy caro");
  assert.equal(next.lines[1].status, "pending");
  const [record] = await e.records(order.id);
  assert.equal(record.decision, "rejected");
  assert.equal(record.reason, "muy caro");
  assert.equal((await e.history(order.id)).at(-1).operation, "reject-lines");
});

test("R2: a rejection needs a reason", async () => {
  const e = setup();
  const order = await e.open();
  for (const reason of [undefined, "  "]) {
    await e.rejects(
      order,
      () => e.decide("rejectLines", order, first, { reason }),
      "AuthorizationReasonError",
    );
  }
});

test("R2: a decision must target the current revision of every line", async () => {
  const e = setup();
  const order = await e.open(two);
  const changed = await e.run("changeLineScope", order, {
    lineId: "l2",
    scope: { quantity: qty("2") },
  });
  const lines = [
    { lineId: "l1", revision: 1 },
    { lineId: "l2", revision: 1 },
  ];
  for (const command of ["authorizeLines", "rejectLines"]) {
    await e.rejects(
      changed,
      () => e.decide(command, changed, lines, { reason: "x" }),
      "StaleLineRevisionError",
    );
  }
  await e.rejects(
    changed,
    () => e.decide("authorizeLines", changed, [{ lineId: "l1", revision: 2 }]),
    "StaleLineRevisionError",
  );
});

test("R1: an approval only applies to pending lines, all or none", async () => {
  const e = setup();
  const order = await e.open({ lines: [line("l1"), line("l2"), line("l3")] });
  const { order: approved } = await e.decide("authorizeLines", order, first);
  const next = await e.run("cancelLine", approved, { lineId: "l2", reason: "x" });
  for (const lineId of ["l1", "l2"]) {
    const lines = [
      { lineId: "l3", revision: 1 },
      { lineId, revision: 1 },
    ];
    await e.rejects(
      next,
      () => e.decide("authorizeLines", next, lines),
      "InvalidLineTransitionError",
    );
  }
});

test("R1/R2: a rejection applies to every state that can be cancelled", async () => {
  const states = {
    pending: async (e, order) => order,
    authorized: async (e, order) => (await e.decide("authorizeLines", order, first)).order,
    in_progress: async (e, order) =>
      e.run("startLine", await states.authorized(e, order), { lineId: "l1" }),
    on_hold: async (e, order) =>
      e.run("holdLine", await states.in_progress(e, order), { lineId: "l1", reason: "espera" }),
  };
  for (const [status, reach] of Object.entries(states)) {
    const e = setup();
    const order = await reach(e, await e.open(two));
    assert.equal(order.lines[0].status, status);
    const before = await e.records(order.id);
    e.at(hour(5));
    const { order: next } = await e.decide("rejectLines", order, first, { reason: "muy caro" });

    assert.equal(next.lines[0].status, "cancelled", status);
    assert.equal(next.lines[0].reason, "muy caro", status);
    assert.equal(next.lines[1].status, "pending", status);
    const records = await e.records(order.id);
    assert.equal(records.length, before.length + 1, status);
    assert.equal(records.at(-1).decision, "rejected", status);
    assert.equal(records.at(-1).reason, "muy caro", status);
    assert.equal((await e.history(order.id)).at(-1).operation, "reject-lines", status);
  }
});

test("R1: a cancelled or done line accepts no rejection", async () => {
  const e = setup();
  let order = await e.open(two);
  order = (await e.decide("authorizeLines", order, first)).order;
  order = await e.run("startLine", order, { lineId: "l1" });
  order = (
    await core.ExecutionCommands.recordExecution(e.unitOfWork, scope, {
      idempotencyKey: e.key(),
      orderId: order.id,
      expectedRevision: order.revision,
      lineId: "l1",
      executionId: "exec-1",
      quantity: qty("1"),
      effectiveAt: hour(1),
    })
  ).order;
  order = await e.run("cancelLine", order, { lineId: "l2", reason: "x" });
  for (const lineId of ["l1", "l2"]) {
    await e.rejects(
      order,
      () => e.decide("rejectLines", order, [{ lineId, revision: 1 }], { reason: "x" }),
      "InvalidLineTransitionError",
    );
  }
});

test("S22: a decision needs distinct existing lines, who, channel and a usable quote", async () => {
  const e = setup();
  const order = await e.open();
  const cases = [
    [[], {}, "InvalidAuthorizationLinesError"],
    [undefined, {}, "InvalidAuthorizationLinesError"],
    [[...first, ...first], {}, "InvalidAuthorizationLinesError"],
    [[{ lineId: "l1" }], {}, "InvalidAuthorizationLinesError"],
    [[{ lineId: "l1", revision: 0 }], {}, "InvalidAuthorizationLinesError"],
    [[{ lineId: "nope", revision: 1 }], {}, "UnknownOrderLineError"],
    [first, { decidedBy: " " }, "InvalidAuthorizationError"],
    [first, { channel: undefined }, "InvalidAuthorizationError"],
    [first, { quoteRef: "" }, "InvalidAuthorizationError"],
  ];
  for (const [lines, extra, name] of cases) {
    await e.rejects(order, () => e.decide("authorizeLines", order, lines, extra), name);
  }
});

test("R2: a scope change returns the line to pending and keeps earlier decisions", async () => {
  const e = setup();
  const order = await e.open();
  const { order: approved } = await e.decide("authorizeLines", order, first);
  const before = await e.records(order.id);
  const changed = await e.run("changeLineScope", approved, {
    lineId: "l1",
    scope: { description: "Cambiar placa" },
  });

  assert.equal(changed.lines[0].status, "pending");
  assert.equal(changed.lines[0].revision, 2);
  assert.deepEqual(await e.records(order.id), before);
  await e.rejects(
    changed,
    () => e.run("startLine", changed, { lineId: "l1" }),
    "InvalidLineTransitionError",
  );

  const current = [{ lineId: "l1", revision: 2 }];
  const { order: again } = await e.decide("authorizeLines", changed, current);
  const after = await e.records(order.id);
  assert.deepEqual(after.slice(0, 1), before);
  assert.deepEqual(after[1].lines, current);
  assert.equal((await e.run("startLine", again, { lineId: "l1" })).lines[0].status, "in_progress");
});

test("R2: a line cannot start without authorization of its current revision", async () => {
  const e = setup();
  const order = await e.open();
  await e.rejects(
    order,
    () => e.run("startLine", order, { lineId: "l1" }),
    "InvalidLineTransitionError",
  );
});

test("R2: every new revision of an internal order is born authorized with its author", async () => {
  const e = setup();
  const order = await e.open({ type: "internal", customer: undefined });
  assert.equal(order.lines[0].status, "authorized");

  e.at(hour(1));
  const bob = { companyId: "c1", actorId: "bob" };
  const added = await e.run("addLine", order, { line: line("l2") }, bob);
  assert.equal(added.lines[1].status, "authorized");

  const started = await e.run("startLine", added, { lineId: "l1" });
  e.at(hour(2));
  const changed = await e.run(
    "changeLineScope",
    started,
    { lineId: "l1", scope: { quantity: qty("2") } },
    bob,
  );
  assert.equal(changed.lines[0].status, "authorized");
  assert.equal(changed.lines[0].revision, 2);

  const records = await e.records(order.id);
  assert.deepEqual(
    records.map(({ id: _id, orderId: _orderId, ...record }) => record),
    [
      ["ana", hour(0), "l1", 1],
      ["bob", hour(1), "l2", 1],
      ["bob", hour(2), "l1", 2],
    ].map(([actorId, at, lineId, revision]) => ({
      source: "internal",
      decision: "approved",
      lines: [{ lineId, revision }],
      actorId,
      at: at.toISOString(),
    })),
  );
  const history = await e.history(order.id);
  assert.equal(history[0].details.authorizationId, records[0].id);

  const held = await e.run("holdLine", changed, { lineId: "l1", reason: "x" });
  const assigned = await e.run("assignLine", held, { lineId: "l1", assignees: ["bob"] });
  assert.equal(assigned.lines[0].status, "on_hold");
  assert.equal((await e.records(order.id)).length, 3);
});

test("S22: an internal order accepts no external decision", async () => {
  const e = setup();
  const order = await e.open({ type: "internal", customer: undefined });
  for (const command of ["authorizeLines", "rejectLines"]) {
    await e.rejects(
      order,
      () => e.decide(command, order, first, { reason: "x" }),
      "InternalOrderDecisionError",
    );
  }
});

test("S22: a customer order creates no decision on its own", async () => {
  const e = setup();
  const order = await e.open();
  const added = await e.run("addLine", order, { line: line("l2") });
  assert.deepEqual(
    added.lines.map((entry) => entry.status),
    ["pending", "pending"],
  );
  assert.deepEqual(await e.records(order.id), []);
});

test("R6: decisions are idempotent and demand the expected order revision", async () => {
  const e = setup();
  const order = await e.open();
  const input = { idempotencyKey: "approve-1", ...decision(order, first) };
  const run = (extra) =>
    AuthorizationCommands.authorizeLines(e.unitOfWork, scope, { ...input, ...extra });
  const applied = await run();
  const replayed = await run();

  assert.equal(replayed.status, "replayed");
  assert.deepEqual(replayed.order, applied.order);
  assert.equal((await e.records(order.id)).length, 1);
  await e.rejects(order, () => run({ channel: "phone" }), "IdempotencyKeyConflictError");
  await e.rejects(order, () => run({ idempotencyKey: "approve-2" }), "StaleOrderRevisionError");
});

test("S23, D2: decisions need an actor, stay in their company and cannot be altered", async () => {
  const e = setup();
  const order = await e.open();
  await e.rejects(
    order,
    () => e.decide("authorizeLines", order, first, {}, { companyId: "c1" }),
    "ActorRequiredError",
  );
  await assert.rejects(
    e.decide("authorizeLines", order, first, {}, other),
    named("OrderNotFoundError"),
  );
  await e.decide("authorizeLines", order, first);
  assert.equal(await e.records(order.id, other), null);
  assert.equal(await e.records("nope"), null);

  const records = await e.records(order.id);
  records[0].lines[0].revision = 9;
  records[0].channel = "otro";
  const [stored] = await e.records(order.id);
  assert.equal(stored.lines[0].revision, 1);
  assert.equal(stored.channel, "whatsapp");
});

test("R6: a failed decision insert rolls back the order, history and claim", async () => {
  let fixed = false;
  let ids = 0;
  const { unitOfWork } = core.createMemoryWorkOrderStore({
    clock: { now: () => hour(1) },
    idGenerator: { newId: () => (fixed ? "same" : `id-${(ids += 1)}`) },
  });
  const open = async (key) =>
    (
      await core.WorkOrderCommands.openOrder(unitOfWork, scope, {
        ...engine().openInput(),
        idempotencyKey: key,
      })
    ).order;
  const one = await open("open-1");
  const second = await open("open-2");
  const authorize = (order, key) =>
    AuthorizationCommands.authorizeLines(unitOfWork, scope, {
      idempotencyKey: key,
      ...decision(order, first),
    });
  fixed = true;
  await authorize(one, "decide-1");
  const before = await core.WorkOrderQueries.getOrder(unitOfWork, scope, second.id);

  await assert.rejects(authorize(second, "decide-2"), named("IdTakenError"));
  assert.deepEqual(await core.WorkOrderQueries.getOrder(unitOfWork, scope, second.id), before);
  assert.deepEqual(await AuthorizationQueries.listAuthorizations(unitOfWork, scope, second.id), []);
  assert.equal((await core.WorkOrderQueries.history(unitOfWork, scope, second.id)).length, 1);
  fixed = false;
  assert.equal((await authorize(second, "decide-2")).status, "applied");
});

test("S22/R2/R6: a decision and a scope edit cannot both commit at the same revision", async () => {
  for (const command of ["authorizeLines", "rejectLines"]) {
    for (const editFirst of [true, false]) {
      const e = setup();
      const order = await e.open(two);
      const pairs = [
        { lineId: "l1", revision: 1 },
        { lineId: "l2", revision: 1 },
      ];
      const operations = [
        () => e.decide(command, order, pairs, { reason: "customer decision" }),
        () => e.run("changeLineScope", order, { lineId: "l2", scope: { description: "Changed" } }),
      ];
      if (editFirst) operations.reverse();

      const [winner, loser] = await Promise.allSettled(operations.map((run) => run()));
      assert.equal(winner.status, "fulfilled");
      assert.equal(loser.reason.name, "StaleOrderRevisionError");
      assert.equal((await e.get(order.id)).revision, 2);
      assert.equal((await e.history(order.id)).length, 2);
      assert.equal((await e.records(order.id)).length, editFirst ? 0 : 1);
    }
  }
});
