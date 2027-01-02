import test from "node:test";
import assert from "node:assert/strict";
import { DomainError, Intake, OrderNumber } from "../../dist/index.js";
import { OPENED, PROMISED, customer, hour, item, line, named, open } from "./fixtures.mjs";

test("S29: order numbers start at 1000 and are shown as OT-n", () => {
  assert.equal(new OrderNumber(1000).toString(), "OT-1000");
  assert.equal(new OrderNumber(1001).value, 1001);
  assert.equal(new OrderNumber(1000).equals(new OrderNumber(1000)), true);
  for (const value of [999, 1, 1000.5, "1000", Number.NaN, 2 ** 53]) {
    assert.throws(() => new OrderNumber(value), named("InvalidOrderNumberError"));
  }
});

test("S18: a customer order keeps the party id and its own snapshot copy", () => {
  const source = { partyId: "party-1", snapshot: { name: "Acme" } };
  const order = open({ customer: source });
  source.snapshot.name = "Otro";
  assert.equal(order.type, "customer");
  assert.equal(order.customer.partyId, "party-1");
  assert.equal(order.customer.snapshot.name, "Acme");
  assert.equal(Object.isFrozen(order), true);
  assert.equal(Object.isFrozen(order.customer.snapshot), true);
  assert.equal(order.number.toString(), "OT-1000");
});

test("S18: the order type fixes whether there is a customer", () => {
  const internal = open({
    type: "internal",
    customer: undefined,
    items: [item("i1", "scrap")],
  });
  assert.equal(internal.type, "internal");
  assert.equal(internal.customer, undefined);
  assert.throws(() => open({ type: "internal" }), named("InvalidOrderCustomerError"));
  assert.throws(() => open({ customer: undefined }), named("InvalidOrderCustomerError"));
  assert.throws(() => open({ type: "other" }), named("InvalidOrderTypeError"));
  for (const bad of [{ partyId: " ", snapshot: { name: "A" } }, { partyId: "p" }]) {
    assert.throws(() => open({ customer: bad }), named("InvalidCustomerError"));
  }
});

test("S19: items carry kind, label, identifiers and free attributes", () => {
  const order = open({
    items: [
      {
        ...item(),
        identifiers: [{ type: "imei", value: "123" }],
        attributes: { color: "azul" },
      },
      item("i2"),
    ],
  });
  const [first, second] = order.items;
  assert.equal(first.id.value, "i1");
  assert.equal(first.kind, "board");
  assert.equal(first.label, "Placa");
  assert.deepEqual(first.identifiers, [{ type: "imei", value: "123" }]);
  assert.deepEqual(first.attributes, { color: "azul" });
  assert.deepEqual(second.identifiers, []);
  assert.deepEqual(second.attributes, {});
  assert.equal(Object.isFrozen(first.attributes), true);
  for (const bad of [
    { kind: " " },
    { label: "" },
    { id: "" },
    { identifiers: [{ type: "imei", value: "" }] },
    { attributes: { color: 3 } },
  ]) {
    assert.throws(
      () => open({ items: [{ ...item(), ...bad }] }),
      (error) => error instanceof DomainError && error.name.startsWith("InvalidItem"),
    );
  }
});

test("R3: item and line ids are unique inside the order and lines use known items", () => {
  assert.throws(() => open({ items: [item(), item()] }), named("DuplicateOrderItemError"));
  assert.throws(() => open({ lines: [line(), line()] }), named("DuplicateOrderLineError"));
  assert.throws(
    () => open({ lines: [line("l1", { itemIds: ["nope"] })] }),
    named("UnknownOrderItemError"),
  );
  const order = open({ lines: [line("l1", { itemIds: ["i1"] })] });
  assert.deepEqual(
    order.line("l1").itemIds.map((id) => id.value),
    ["i1"],
  );
  assert.throws(
    () => order.updateLine("l1", (current) => current.workOn(["nope"], hour(1))),
    named("UnknownOrderItemError"),
  );
  assert.throws(() => order.line("l9"), named("UnknownOrderLineError"));
});

test("S19: an order without items needs a description and a place", () => {
  const order = open({ items: [], description: "Instalar camara", place: "Local 3" });
  assert.equal(order.items.length, 0);
  assert.equal(order.description, "Instalar camara");
  assert.equal(order.place, "Local 3");
  for (const bad of [{}, { description: "x" }, { place: "y" }]) {
    assert.throws(() => open({ items: [], ...bad }), named("OrderWithoutItemsError"));
  }
  assert.throws(
    () => open({ items: [], description: " ", place: "y" }),
    named("InvalidOrderTextError"),
  );
});

test("S19: an intake groups the orders received together from one customer", () => {
  const intake = Intake.create({ id: "in1", customer, receivedAt: OPENED, receivedBy: "a" });
  const first = open({ intake });
  const second = open({ id: "o2", number: new OrderNumber(1001), intake });
  assert.equal(first.intakeId.equals(second.intakeId), true);
  assert.equal(intake.receivedAt.toISOString(), OPENED.toISOString());
  assert.equal(open().intakeId, undefined);
  assert.throws(
    () => open({ intake, customer: { partyId: "party-2", snapshot: { name: "B" } } }),
    named("OrderIntakeMismatchError"),
  );
  assert.throws(
    () => open({ intake, type: "internal", customer: undefined }),
    named("OrderIntakeMismatchError"),
  );
  assert.throws(
    () => Intake.create({ id: "", customer, receivedAt: OPENED, receivedBy: "a" }),
    named("InvalidIntakeError"),
  );
});

test("S33: every order has a promised instant and the remaining time uses the given clock", () => {
  const order = open();
  assert.equal(order.promisedAt.toISOString(), PROMISED.toISOString());
  order.promisedAt.setTime(0);
  assert.equal(order.promisedAt.toISOString(), PROMISED.toISOString());
  assert.equal(order.remainingMs(new Date(PROMISED.getTime() - 60000)), 60000);
  assert.equal(order.remainingMs(new Date(PROMISED.getTime() + 1000)), -1000);
  for (const promisedAt of [undefined, "2026-03-05", new Date("x")]) {
    assert.throws(() => open({ promisedAt }), named("InvalidOrderInstantError"));
  }
  assert.throws(() => open({ openedAt: undefined }), named("InvalidOrderInstantError"));
  assert.throws(() => open({ openedBy: " " }), named("InvalidOrderActorError"));
});

test("S33: rescheduling needs a reason and keeps the change", () => {
  const order = open();
  const at = new Date(OPENED.getTime() + 3600000);
  const next = new Date("2026-03-09T18:00:00.000Z");
  const change = { promisedAt: next, reason: "Falta repuesto", at, actorId: "actor-2" };
  const moved = order.reschedule(change);
  const [record] = moved.deadlineChanges;
  assert.equal(moved.promisedAt.toISOString(), next.toISOString());
  assert.equal(record.previousPromisedAt.toISOString(), PROMISED.toISOString());
  assert.equal(record.promisedAt.toISOString(), next.toISOString());
  assert.equal(record.at.toISOString(), at.toISOString());
  assert.equal(record.reason, "Falta repuesto");
  assert.equal(record.actorId, "actor-2");
  assert.equal(record.waitedMs, 0);
  assert.equal(moved.revision, 2);
  assert.equal(order.deadlineChanges.length, 0);
  assert.equal(order.promisedAt.toISOString(), PROMISED.toISOString());
  assert.equal(moved.reschedule({ ...change, promisedAt: PROMISED }).deadlineChanges.length, 2);
  assert.throws(() => order.reschedule({ ...change, reason: " " }), named("OrderReasonError"));
  assert.throws(
    () => order.reschedule({ ...change, at: new Date(OPENED.getTime() - 1) }),
    named("InvalidOrderInstantError"),
  );
  assert.throws(
    () => order.reschedule({ ...change, promisedAt: undefined }),
    named("InvalidOrderInstantError"),
  );
  assert.throws(
    () => order.reschedule({ ...change, actorId: "" }),
    named("InvalidOrderActorError"),
  );
});

test("S33: a deadline change records the time with any line on hold, counted once", () => {
  const change = (at) => ({ promisedAt: PROMISED, reason: "Espera", at, actorId: "a" });
  const order = open({ lines: [line("l1"), line("l2"), line("l3")] })
    .updateLine("l1", (current) => current.authorize().hold("cliente", hour(1)))
    .updateLine("l2", (current) => current.authorize().hold("repuesto", hour(2)))
    .updateLine("l1", (current) => current.resume(hour(4)))
    .updateLine("l2", (current) => current.resume(hour(3)))
    .updateLine("l3", (current) => current.authorize().hold("cliente", hour(6)));
  const waited = (at) => order.reschedule(change(at)).deadlineChanges[0].waitedMs;

  assert.equal(waited(hour(8)), 5 * 3600000);
  assert.equal(waited(hour(5)), 3 * 3600000);
  assert.equal(waited(hour(2)), 3600000);
  assert.equal(waited(OPENED), 0);
  const moved = order.reschedule(change(hour(7)));
  const later = moved.reschedule(change(hour(10))).deadlineChanges;
  assert.deepEqual(
    later.map((record) => record.waitedMs),
    [4 * 3600000, 7 * 3600000],
  );
});

test("S33: the promised delivery is never earlier than the opening", () => {
  const before = new Date(OPENED.getTime() - 1);
  const bad = named("OrderPromisedBeforeOpeningError");
  assert.throws(() => open({ promisedAt: before }), bad);
  assert.equal(open({ promisedAt: OPENED }).promisedAt.toISOString(), OPENED.toISOString());
  const order = open();
  const change = { reason: "Cambio", at: hour(1), actorId: "a" };
  assert.throws(() => order.reschedule({ ...change, promisedAt: before }), bad);
  assert.equal(order.deadlineChanges.length, 0);
  assert.equal(
    order.reschedule({ ...change, promisedAt: OPENED }).promisedAt.toISOString(),
    OPENED.toISOString(),
  );
});

test("R6: each mutation returns the next revision and a stale expectation fails", () => {
  const order = open();
  const next = order.addLine(line()).addItem(item("i2"), hour(1), new Set());
  assert.equal(order.revision, 1);
  assert.equal(order.lines.length, 0);
  assert.equal(order.items.length, 1);
  assert.equal(next.revision, 3);
  assert.equal(next.items.length, 2);
  assert.equal(next.line("l1").status, "pending");
  next.requireRevision(3);
  assert.throws(() => next.requireRevision(2), named("StaleOrderRevisionError"));
  assert.throws(() => next.addLine(line()), named("DuplicateOrderLineError"));
  assert.throws(() => next.addItem(item(), hour(1), new Set()), named("DuplicateOrderItemError"));
});

test("R3: a thing copies and freezes its destination record", () => {
  const order = open({
    outputs: [
      {
        id: "out1",
        kind: "board",
        label: "Placa",
        description: "Placa",
        plannedDestination: "scrap",
      },
    ],
  });
  for (const thing of [order.items[0], order.outputs[0]]) {
    const record = { kind: "scrap", reason: "roto", at: 1, actorId: "ana" };
    const next = thing.withDestination(record);
    record.reason = "otro";

    assert.ok(Object.isFrozen(next.destination));
    assert.deepEqual(next.destination, { kind: "scrap", reason: "roto", at: 1, actorId: "ana" });
  }
});
