import test from "node:test";
import assert from "node:assert/strict";
import { hour, line, named, open, qty } from "./fixtures.mjs";

const service = { serviceId: "s1", variantId: "v1", snapshot: { name: "Reballing" } };
const fresh = (extra) => open({ lines: [line("l1", extra)] }).line("l1");

// Cada estado alcanzable, incluidos los dos origenes posibles de on_hold.
const states = {
  pending: () => fresh(),
  authorized: () => fresh().authorize(),
  in_progress: () => states.authorized().start(),
  heldAuthorized: () => states.authorized().hold("espera", hour(1)),
  heldInProgress: () => states.in_progress().hold("espera", hour(1)),
  done: () => states.in_progress().execute(qty("1")),
  cancelled: () => fresh().cancel("no va", hour(1)),
};
const actions = {
  authorize: (current) => current.authorize(),
  start: (current) => current.start(),
  hold: (current) => current.hold("espera", hour(2)),
  resume: (current) => current.resume(hour(2)),
  complete: (current) => current.execute(current.quantity),
  cancel: (current) => current.cancel("no va", hour(2)),
  changeScope: (current) => current.changeScope({ description: "Otra cosa" }, hour(2)),
  reject: (current) => current.reject("no quiere", hour(2)),
};
const allowed = {
  pending: {
    authorize: "authorized",
    cancel: "cancelled",
    reject: "cancelled",
    changeScope: "pending",
  },
  authorized: {
    start: "in_progress",
    hold: "on_hold",
    cancel: "cancelled",
    reject: "cancelled",
    changeScope: "pending",
  },
  in_progress: {
    complete: "done",
    hold: "on_hold",
    cancel: "cancelled",
    reject: "cancelled",
    changeScope: "pending",
  },
  heldAuthorized: {
    resume: "authorized",
    cancel: "cancelled",
    reject: "cancelled",
    changeScope: "pending",
  },
  heldInProgress: {
    resume: "in_progress",
    cancel: "cancelled",
    reject: "cancelled",
    changeScope: "pending",
  },
  done: {},
  cancelled: {},
};

test("R1: a line moves only as the transition table says", () => {
  for (const [from, build] of Object.entries(states)) {
    for (const [name, act] of Object.entries(actions)) {
      const current = build();
      const before = current.status;
      const target = allowed[from][name];
      if (target === undefined) {
        const expected =
          from === "done" && name === "changeScope"
            ? "LineRequiresReopeningError"
            : "InvalidLineTransitionError";
        assert.throws(() => act(current), named(expected), `${from} ${name}`);
      } else {
        assert.equal(act(current).status, target, `${from} ${name}`);
      }
      assert.equal(current.status, before, `${from} ${name}`);
    }
  }
});

test("S21: on_hold and cancelled keep a reason", () => {
  assert.equal(states.heldInProgress().reason, "espera");
  assert.equal(states.heldInProgress().resume(hour(2)).reason, undefined);
  assert.equal(
    states.heldInProgress().changeScope({ quantity: qty("2") }, hour(2)).reason,
    undefined,
  );
  assert.equal(states.cancelled().reason, "no va");
  assert.throws(() => states.authorized().hold(" ", hour(1)), named("LineReasonError"));
  assert.throws(() => states.pending().cancel(undefined, hour(1)), named("LineReasonError"));
});

test("R2: only scope changes raise the line revision", () => {
  const original = fresh();
  assert.equal(original.revision, 1);
  const changed = original.changeScope(
    { description: "Nueva", quantity: qty("2.5"), service },
    hour(1),
  );
  assert.equal(changed.revision, 2);
  assert.equal(changed.description, "Nueva");
  assert.equal(changed.quantity.toDecimal(), "2.5");
  assert.equal(changed.service.serviceId, "s1");
  assert.equal(original.description, "Reparar");
  assert.equal(changed.changeScope({ service: null }, hour(1)).service, undefined);
  assert.equal(changed.assign(["a"]).revision, 2);
  assert.equal(changed.withSteps([{ id: "p", label: "Medir" }]).revision, 2);
  assert.equal(changed.workOn([], hour(1)).revision, 2);
  assert.equal(changed.workOn(["i1"], hour(1)).revision, 3);
  assert.equal(changed.authorize().revision, 2);
  assert.throws(() => original.changeScope({}, hour(1)), named("InvalidLineScopeError"));
  assert.throws(
    () => original.changeScope({ quantity: qty("0") }, hour(1)),
    named("InvalidLineQuantityError"),
  );
});

test("S21: a line needs a description and a positive exact quantity", () => {
  assert.equal(fresh({ quantity: qty("0.5") }).quantity.toDecimal(), "0.5");
  for (const quantity of [qty("0"), qty("-1"), 1, "1", undefined]) {
    assert.throws(() => fresh({ quantity }), named("InvalidLineQuantityError"));
  }
  assert.throws(() => fresh({ description: " " }), named("InvalidLineDescriptionError"));
  assert.throws(() => fresh({ id: "" }), named("InvalidLineIdError"));
});

test("S21: a line may reference a catalog service with its snapshot", () => {
  const source = structuredClone(service);
  const current = fresh({ service: source });
  source.snapshot.name = "Otro";
  assert.deepEqual(current.service, service);
  assert.equal(Object.isFrozen(current.service.snapshot), true);
  assert.equal(fresh().service, undefined);
  for (const bad of [
    { serviceId: "", snapshot: { name: "x" } },
    { serviceId: "s" },
    { ...service, variantId: " " },
    { serviceId: "s", snapshot: { name: "x", estimatedMinutes: -1 } },
    { serviceId: "s", snapshot: { name: "x", estimatedMinutes: 1.5 } },
  ]) {
    assert.throws(() => fresh({ service: bad }), named("InvalidLineServiceError"));
  }
});

test("S21: a line keeps a checklist of steps", () => {
  const current = fresh({ steps: [{ id: "p1", label: "Medir" }] });
  assert.deepEqual(current.steps, [{ id: "p1", label: "Medir", done: false }]);
  assert.equal(current.checkStep("p1", true).steps[0].done, true);
  assert.equal(current.checkStep("p1", true).checkStep("p1", false).steps[0].done, false);
  assert.equal(current.steps[0].done, false);
  assert.throws(() => current.checkStep("p9", true), named("UnknownLineStepError"));
  assert.throws(() => fresh({ steps: [{ id: "p", label: "" }] }), named("InvalidLineStepError"));
  assert.throws(
    () =>
      current.withSteps([
        { id: "p", label: "a" },
        { id: "p", label: "b" },
      ]),
    named("InvalidLineStepError"),
  );
});

test("S21: a line has unique actor ids as assignees", () => {
  const current = fresh({ assignees: ["a", "b"] });
  assert.deepEqual(current.assignees, ["a", "b"]);
  assert.deepEqual(current.assign([]).assignees, []);
  assert.deepEqual(current.assignees, ["a", "b"]);
  assert.throws(() => current.assign(["a", "a"]), named("InvalidLineAssigneeError"));
  assert.throws(() => current.assign([" "]), named("InvalidLineAssigneeError"));
});

test("R1: a cancelled line accepts no other change either", () => {
  const current = states.cancelled();
  assert.throws(() => current.assign(["a"]), named("InvalidLineTransitionError"));
  assert.throws(() => current.withSteps([]), named("InvalidLineTransitionError"));
  assert.throws(() => current.workOn([], hour(1)), named("InvalidLineTransitionError"));
  assert.throws(() => current.checkStep("p", true), named("InvalidLineTransitionError"));
});

test("R1: the order technical status is derived with the stated precedence", () => {
  const to = {
    pending: (current) => current,
    authorized: (current) => current.authorize(),
    in_progress: (current) => current.authorize().start(),
    on_hold: (current) => current.authorize().hold("x", hour(1)),
    done: (current) => current.authorize().start().execute(current.quantity),
    cancelled: (current) => current.cancel("x", hour(1)),
  };
  const status = (...targets) =>
    targets.reduce(
      (order, target, index) =>
        order.addLine(line(`l${index}`)).updateLine(`l${index}`, to[target]),
      open(),
    ).technicalStatus;

  assert.equal(status(), "open");
  assert.equal(status("cancelled", "cancelled"), "cancelled");
  assert.equal(status("done", "cancelled"), "done");
  assert.equal(status("done", "done"), "done");
  assert.equal(status("on_hold", "in_progress", "done"), "in_progress");
  assert.equal(status("done", "on_hold", "pending"), "on_hold");
  assert.equal(status("done", "pending"), "in_progress");
  assert.equal(status("done", "authorized"), "in_progress");
  assert.equal(status("pending", "authorized", "cancelled"), "open");
});

test("R6: updating a line bumps the order revision and keeps the line id", () => {
  const order = open({ lines: [line()] });
  const next = order.updateLine("l1", (current) => current.authorize());
  assert.equal(next.revision, 2);
  assert.equal(order.line("l1").status, "pending");
  assert.equal(next.line("l1").status, "authorized");
  const other = open({ lines: [line("l2")] }).line("l2");
  assert.throws(() => order.updateLine("l1", () => other), named("InvalidOrderLineError"));
});

test("S33: a line accumulates the time it waits on hold", () => {
  const ready = states.authorized();
  assert.equal(ready.waitedMs, 0);
  assert.equal(ready.heldSince, undefined);
  const held = ready.hold("repuesto", hour(1));
  assert.equal(held.heldSince.toISOString(), hour(1).toISOString());
  assert.equal(held.waitedMs, 0);
  const resumed = held.resume(hour(3));
  assert.equal(resumed.waitedMs, 2 * 3600000);
  assert.equal(resumed.heldSince, undefined);
  const again = resumed.hold("cliente", hour(5));
  assert.equal(again.resume(hour(6)).waitedMs, 3 * 3600000);
  assert.equal(again.cancel("no va", hour(8)).waitedMs, 5 * 3600000);
  assert.equal(again.changeScope({ description: "Otra" }, hour(7)).waitedMs, 4 * 3600000);
  assert.equal(again.changeScope({ description: "Otra" }, hour(7)).heldSince, undefined);
  assert.equal(held.resume(hour(1)).waitedMs, 0);
});

test("S33: hold instants are valid and never go backwards", () => {
  const held = states.authorized().hold("x", hour(2));
  for (const at of [hour(1), undefined, new Date("x")]) {
    const bad = named("InvalidLineInstantError");
    assert.throws(() => held.resume(at), bad);
    assert.throws(() => held.cancel("no va", at), bad);
    assert.throws(() => held.changeScope({ description: "Otra" }, at), bad);
  }
  assert.throws(() => states.authorized().hold("x"), named("InvalidLineInstantError"));
  assert.throws(() => held.resume(hour(4)).hold("x", hour(3)), named("InvalidLineInstantError"));
  assert.equal(held.status, "on_hold");
  assert.equal(held.waitedMs, 0);
});

test("R2: a scope change validates the description before the quantity", () => {
  assert.throws(
    () => fresh().changeScope({ description: " ", quantity: qty("0") }, hour(1)),
    named("InvalidLineDescriptionError"),
  );
  assert.throws(() => fresh().changeScope({}, hour(1)), {
    name: "InvalidLineScopeError",
    message: "a scope change needs description, quantity, service or materials",
  });
});
