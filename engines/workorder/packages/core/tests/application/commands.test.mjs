import test from "node:test";
import assert from "node:assert/strict";
import { WorkOrderCommands, WorkOrderQueries } from "../../dist/index.js";
import {
  OPENED,
  PROMISED,
  customer,
  engine,
  hour,
  item,
  line,
  named,
  other,
  scope,
} from "./support.mjs";

const intakeInput = (e, extra = {}) => ({ idempotencyKey: e.key(), customer, ...extra });

test("open intake records who received it, when by the clock, and its history", async () => {
  const e = engine();
  const { status, intake } = await WorkOrderCommands.openIntake(
    e.unitOfWork,
    scope,
    intakeInput(e),
  );

  assert.equal(status, "applied");
  assert.equal(intake.receivedBy, "ana");
  assert.equal(intake.receivedAt, OPENED.toISOString());
  assert.equal(intake.customer.partyId, "party-1");
  const entries = await WorkOrderQueries.intakeHistory(e.unitOfWork, scope, intake.id);
  assert.deepEqual(
    entries.map((entry) => [entry.operation, entry.actorId, entry.at]),
    [["open-intake", "ana", OPENED.toISOString()]],
  );
});

test("orders are numbered per company, correlative from 1000", async () => {
  const e = engine();
  const first = await e.open();
  const second = await e.open();
  const elsewhere = await e.open({}, other);

  assert.deepEqual([first.number, first.displayNumber], [1000, "OT-1000"]);
  assert.equal(second.number, 1001);
  assert.equal(elsewhere.number, 1000);
  assert.equal(first.revision, 1);
  assert.equal(first.openedBy, "ana");
  assert.equal(first.openedAt, OPENED.toISOString());
  assert.equal("companyId" in first, false);
});

test("concurrent opens get distinct numbers", async () => {
  const e = engine();
  const orders = await Promise.all([e.open(), e.open(), e.open()]);

  assert.deepEqual(orders.map((order) => order.number).toSorted(), [1000, 1001, 1002]);
  assert.equal(new Set(orders.map((order) => order.id)).size, 3);
});

test("an order links to its intake and an unknown intake leaves nothing", async () => {
  const e = engine();
  const { intake } = await WorkOrderCommands.openIntake(e.unitOfWork, scope, intakeInput(e));

  await assert.rejects(e.open({ intakeId: "nope" }), named("IntakeNotFoundError"));
  await assert.rejects(
    e.open({ intakeId: intake.id, customer: { partyId: "p2", snapshot: { name: "Otro" } } }),
    named("OrderIntakeMismatchError"),
  );
  const order = await e.open({ intakeId: intake.id });

  assert.equal(order.intakeId, intake.id);
  assert.equal(order.number, 1000);
});

test("a rejected open consumes neither the number nor the key", async () => {
  const e = engine();
  const input = e.openInput({ promisedAt: hour(-1) });

  await assert.rejects(
    WorkOrderCommands.openOrder(e.unitOfWork, scope, input),
    named("OrderPromisedBeforeOpeningError"),
  );
  const { order } = await WorkOrderCommands.openOrder(e.unitOfWork, scope, {
    ...input,
    promisedAt: PROMISED,
  });
  assert.equal(order.number, 1000);
});

test("every mutation needs an actor and an idempotency key", async () => {
  const e = engine();
  const anonymous = { companyId: "c1" };

  await assert.rejects(e.open({}, anonymous), named("ActorRequiredError"));
  await assert.rejects(
    WorkOrderCommands.openIntake(e.unitOfWork, anonymous, intakeInput(e)),
    named("ActorRequiredError"),
  );
  await assert.rejects(e.open({ idempotencyKey: " " }), named("InvalidIdempotencyKeyError"));
  assert.equal((await e.open()).number, 1000);
});

test("another company cannot see or change an order", async () => {
  const e = engine();
  const order = await e.open();

  assert.equal(await e.get(order.id, other), null);
  assert.equal(await e.history(order.id, other), null);
  await assert.rejects(
    e.run("addItem", order, { item: item("i2") }, other),
    named("OrderNotFoundError"),
  );
  assert.equal((await e.get(order.id)).revision, 1);
});

test("add item and add line move the revision and record history", async () => {
  const e = engine();
  const order = await e.open();
  e.at(hour(1));
  const withItem = await e.run("addItem", order, { item: item("i2") });
  const withLine = await e.run("addLine", withItem, { line: line("l2", { itemIds: ["i2"] }) });

  assert.equal(withLine.revision, 3);
  assert.deepEqual(
    withLine.items.map((entry) => entry.id),
    ["i1", "i2"],
  );
  assert.deepEqual(withLine.lines[1].itemIds, ["i2"]);
  assert.equal(withLine.lines[1].quantity, "1");
  const entries = await e.history(order.id);
  assert.deepEqual(
    entries.map((entry) => [entry.operation, entry.revision, entry.actorId, entry.at]),
    [
      ["open-order", 1, "ana", OPENED.toISOString()],
      ["add-item", 2, "ana", hour(1).toISOString()],
      ["add-line", 3, "ana", hour(1).toISOString()],
    ],
  );
});

test("line commands name the operation and apply the line rules", async () => {
  const e = engine();
  let order = await e.open();
  order = await e.run("setLineSteps", order, {
    lineId: "l1",
    steps: [
      { id: "s1", label: "Probar" },
      { id: "s2", label: "Limpiar" },
    ],
  });
  order = await e.run("assignLine", order, { lineId: "l1", assignees: ["tech-1"] });
  order = await e.run("setLineItems", order, { lineId: "l1", itemIds: ["i1"] });
  order = await e.run("checkLineStep", order, { lineId: "l1", stepId: "s2", done: true });
  order = await e.run("changeLineScope", order, {
    lineId: "l1",
    scope: { description: "Cambiar pantalla" },
  });
  const [changed] = order.lines;
  assert.deepEqual(
    changed.steps.map((step) => step.done),
    [false, true],
  );
  assert.deepEqual(changed.assignees, ["tech-1"]);
  assert.deepEqual(changed.itemIds, ["i1"]);
  assert.deepEqual([changed.description, changed.revision], ["Cambiar pantalla", 3]);

  await assert.rejects(
    e.run("startLine", order, { lineId: "l1" }),
    named("InvalidLineTransitionError"),
  );
  const authorized = await e.authorize(order.id);
  order = await e.run("startLine", authorized, { lineId: "l1" });
  assert.equal(order.lines[0].status, "in_progress");
  order = await e.run("holdLine", order, { lineId: "l1", reason: "sin repuesto" });
  assert.deepEqual([order.lines[0].status, order.lines[0].reason], ["on_hold", "sin repuesto"]);
  assert.equal(order.technicalStatus, "on_hold");
  e.at(hour(2));
  order = await e.run("resumeLine", order, { lineId: "l1" });
  assert.equal(order.lines[0].status, "in_progress");
  order = await e.run("cancelLine", order, { lineId: "l1", reason: "no va" });
  assert.deepEqual([order.lines[0].status, order.lines[0].reason], ["cancelled", "no va"]);
  assert.equal((await e.history(order.id)).at(-1).details.reason, "no va");
});

test("reschedule needs a reason and keeps the previous promise and the waited time", async () => {
  const e = engine();
  const order = await e.open();
  const authorized = await e.authorize(order.id);
  const held = await e.run("holdLine", authorized, { lineId: "l1", reason: "pieza" });
  e.at(hour(3));

  await assert.rejects(
    e.run("reschedule", held, { promisedAt: hour(200), reason: " " }),
    named("OrderReasonError"),
  );
  const moved = await e.run("reschedule", held, { promisedAt: hour(200), reason: "pieza" });

  assert.equal(moved.promisedAt, hour(200).toISOString());
  assert.deepEqual(moved.deadlineChanges, [
    {
      previousPromisedAt: PROMISED.toISOString(),
      promisedAt: hour(200).toISOString(),
      at: hour(3).toISOString(),
      reason: "pieza",
      actorId: "ana",
      waitedMs: 3 * 3600000,
    },
  ]);
  assert.equal((await e.history(order.id)).at(-1).operation, "reschedule");
});

test("open order and open intake replay by key and conflict on a different payload", async () => {
  const e = engine();
  const input = e.openInput();
  const intake = intakeInput(e);
  const first = await WorkOrderCommands.openOrder(e.unitOfWork, scope, input);
  const again = await WorkOrderCommands.openOrder(e.unitOfWork, scope, {
    ...input,
    lines: [
      line("l1", {
        quantity: (await import("@pazos-dev/money")).Decimal.fromDecimal("1.00"),
        steps: [{ id: "s1", label: "Probar" }],
      }),
    ],
  });
  const received = await WorkOrderCommands.openIntake(e.unitOfWork, scope, intake);
  const receivedAgain = await WorkOrderCommands.openIntake(e.unitOfWork, scope, intake);

  assert.deepEqual(again, { status: "replayed", order: first.order });
  assert.deepEqual(receivedAgain, { status: "replayed", intake: received.intake });
  await assert.rejects(
    WorkOrderCommands.openOrder(e.unitOfWork, scope, { ...input, description: "otra" }),
    named("IdempotencyKeyConflictError"),
  );
  await assert.rejects(
    WorkOrderCommands.openIntake(e.unitOfWork, scope, {
      ...intake,
      customer: { partyId: "p9", snapshot: { name: "Z" } },
    }),
    named("IdempotencyKeyConflictError"),
  );
  assert.equal((await e.open()).number, 1001);
});

/** Envuelve la unidad de trabajo para que el historial falle despues de escribir el estado. */
const failingHistory = (unitOfWork) => ({
  run: (who, work) =>
    unitOfWork.run(who, (tx) =>
      work({
        ...tx,
        history: {
          ...tx.history,
          append: async () => {
            throw new Error("disk full");
          },
        },
      }),
    ),
  runRead: (who, work) => unitOfWork.runRead(who, work),
});

test("state, history, number and idempotency claim roll back together", async () => {
  const e = engine();
  const broken = failingHistory(e.unitOfWork);
  const input = e.openInput();

  await assert.rejects(WorkOrderCommands.openOrder(broken, scope, input), /disk full/);
  const { status, order } = await WorkOrderCommands.openOrder(e.unitOfWork, scope, input);
  assert.deepEqual([status, order.number], ["applied", 1000]);

  const addItem = { idempotencyKey: "k", orderId: order.id, expectedRevision: 1, item: item("i2") };
  await assert.rejects(WorkOrderCommands.addItem(broken, scope, addItem), /disk full/);
  assert.equal((await e.get(order.id)).revision, 1);
  assert.equal((await e.history(order.id)).length, 1);
  assert.equal((await WorkOrderCommands.addItem(e.unitOfWork, scope, addItem)).status, "applied");
});

test("history cannot be altered through what a query returns", async () => {
  const e = engine();
  const order = await e.open();
  const [entry] = await e.history(order.id);

  assert.throws(() => {
    entry.actorId = "eve";
  });
  entry.details.type = "internal";
  assert.equal((await e.history(order.id))[0].details.type, "customer");
});

test("mutating the input after the call changes neither the order, history nor replay", async () => {
  const e = engine();
  const make = () => e.openInput({ idempotencyKey: "same", promisedAt: new Date(PROMISED) });
  const input = make();
  const pending = WorkOrderCommands.openOrder(e.unitOfWork, scope, input);
  input.promisedAt.setTime(hour(500).getTime());
  input.lines[0].description = "mutada";
  const { order } = await pending;

  assert.equal((await e.get(order.id)).promisedAt, PROMISED.toISOString());
  assert.equal(order.lines[0].description, make().lines[0].description);
  const [entry] = await e.history(order.id);
  assert.equal(entry.details.promisedAt, PROMISED.toISOString());
  assert.equal(entry.details.lines[0].description, order.lines[0].description);
  const replay = await WorkOrderCommands.openOrder(e.unitOfWork, scope, make());
  assert.deepEqual([replay.status, replay.order], ["replayed", order]);

  const promisedAt = hour(20);
  const changing = e.run("reschedule", order, { promisedAt, reason: "repuesto" });
  promisedAt.setTime(hour(900).getTime());
  const changed = await changing;
  assert.equal(changed.promisedAt, hour(20).toISOString());
  assert.equal((await e.history(order.id))[1].details.promisedAt, changed.promisedAt);
});

test("input exposed through getters is applied and recorded alike", async () => {
  const e = engine();
  class Customer {
    get partyId() {
      return customer.partyId;
    }
    get snapshot() {
      return customer.snapshot;
    }
  }
  const order = await e.open({ customer: new Customer() });

  assert.equal(order.customer.partyId, customer.partyId);
  const [entry] = await e.history(order.id);
  assert.equal(entry.details.customer.partyId, customer.partyId);
});
