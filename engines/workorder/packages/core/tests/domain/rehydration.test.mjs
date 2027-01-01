import test from "node:test";
import assert from "node:assert/strict";
import { Execution, MaterialFact, WorkOrder } from "../../dist/index.js";
import { OPENED, PROMISED, customer, hour, named, qty } from "./fixtures.mjs";

const at = (n) => hour(n).getTime();

/** Orden guardada con un poco de todo, en la forma plana que entrega un adaptador. */
const stored = (extra = {}) => ({
  id: "o1",
  number: 1002,
  type: "customer",
  customer,
  items: [
    {
      id: "i1",
      kind: "board",
      label: "Placa",
      plannedDestination: "returned_repaired",
      destination: { kind: "returned_repaired", at: at(5), actorId: "ana" },
    },
  ],
  lines: [storedLine()],
  outputs: [
    {
      id: "out1",
      kind: "part",
      label: "Repuesto",
      description: "Sobrante",
      itemIds: ["i1"],
      replacesItem: false,
      plannedDestination: "to_stock",
      stocked: true,
    },
  ],
  closures: [
    {
      at: at(6),
      actorId: "ana",
      reopened: { at: at(7), actorId: "bob", reason: "volvio" },
    },
  ],
  handovers: [
    {
      id: "h1",
      things: [{ kind: "item", id: "i1" }],
      receivedBy: "Juan",
      handedOverBy: "ana",
      at: at(6),
      closure: 1,
    },
  ],
  openedAt: OPENED,
  openedBy: "ana",
  promisedAt: hour(200),
  deadlineChanges: [
    {
      previousPromisedAt: PROMISED,
      promisedAt: hour(200),
      at: hour(2),
      reason: "repuesto",
      actorId: "ana",
      waitedMs: 1234,
    },
  ],
  revision: 9,
  ...extra,
});

function storedLine(extra = {}) {
  return {
    id: "l1",
    description: "Reparar",
    quantity: "2.50",
    itemIds: ["i1"],
    steps: [{ id: "s1", label: "Probar", done: true }],
    assignees: ["tec-1"],
    materials: [{ materialRef: "m1", quantity: "1.000", unit: "u" }],
    status: "on_hold",
    revision: 3,
    reason: "espera",
    heldFrom: "in_progress",
    holds: [{ from: at(1), to: at(2) }, { from: at(3) }],
    executedQuantity: "0.75",
    consumption: [{ materialRef: "m1", quantity: "0.0", unit: "u" }],
    unpublishedFacts: [
      {
        id: "f1",
        orderId: "o1",
        lineId: "l1",
        kind: "used",
        materialRef: "m1",
        quantity: "1.5",
        unit: "u",
        actorId: "ana",
        recordedAt: hour(3),
      },
    ],
    ...extra,
  };
}

test("rehydration restores every stored field of the aggregate", () => {
  const order = WorkOrder.rehydrate(stored());
  assert.equal(order.number.value, 1002);
  assert.equal(order.revision, 9);
  assert.equal(order.closed, false);
  assert.equal(order.reopened, true);
  assert.equal(order.promisedAt.getTime(), at(200));
  assert.equal(order.deadlineChanges[0].waitedMs, 1234);
  assert.equal(order.items[0].destination.kind, "returned_repaired");
  assert.equal(order.outputs[0].stocked, true);
  assert.equal(order.handovers[0].closure, 1);
  const [line] = order.lines;
  assert.equal(line.quantity.toDecimal(), "2.50");
  assert.equal(line.executedQuantity.toDecimal(), "0.75");
  assert.equal(line.consumption[0].quantity.toDecimal(), "0.0");
  assert.equal(line.unpublishedFacts[0].quantity.toDecimal(), "1.5");
  assert.equal(line.heldFrom, "in_progress");
  assert.deepEqual(line.holds, [
    { from: at(1), to: at(2) },
    { from: at(3), to: undefined },
  ]);
  assert.ok(Object.isFrozen(order) && Object.isFrozen(line) && Object.isFrozen(line.holds[0]));
  // La orden restaurada sigue cumpliendo las reglas de siempre: lo entregado tiene que volver.
  const resume = (current) => current.updateLine("l1", (entry) => entry.resume(hour(4)));
  assert.throws(() => resume(order), { name: "ThingNotReenteredError" });
  const back = order.recordReentry({
    id: "r1",
    things: [{ kind: "item", id: "i1" }],
    broughtBy: "Juan",
    at: hour(4),
    actorId: "ana",
  });
  assert.equal(resume(back).revision, 11);
});

test("rehydration rejects stored state the domain could never have produced", () => {
  const rejects = (extra, name = "InvalidStoredOrderError") =>
    assert.throws(() => WorkOrder.rehydrate(stored(extra)), named(name));
  const line = (extra, name) => rejects({ lines: [storedLine(extra)] }, name);

  rejects({ revision: 0 });
  rejects({ type: "other" }, "InvalidOrderTypeError");
  rejects({ type: "internal" }, "InvalidOrderCustomerError");
  rejects({ number: 999 }, "InvalidOrderNumberError");
  rejects({ promisedAt: hour(100) });
  rejects({ handovers: [{ ...stored().handovers[0], closure: 2 }] });
  const back = {
    id: "r1",
    things: [{ kind: "item", id: "i1" }],
    broughtBy: "Juan",
    receivedBy: "ana",
    at: at(9),
    afterHandovers: 1,
  };
  assert.equal(WorkOrder.rehydrate(stored({ reentries: [back] })).reentries.length, 1);
  rejects({ reentries: [{ ...back, afterHandovers: 2 }] });
  rejects({ reentries: [{ ...back, afterHandovers: 0 }] });
  rejects({ reentries: [{ ...back, things: [] }] });
  rejects({ closures: [{ at: at(6), actorId: "ana" }, stored().closures[0]] });
  line({ status: "paused" });
  line({ status: "done", reason: undefined, heldFrom: undefined, holds: [] });
  line({ reason: undefined });
  line({ heldFrom: undefined });
  line({ holds: [{ from: at(1), to: at(2) }] });
  line({ holds: [{ from: at(3), to: at(2) }, { from: at(4) }] });
  line({ executedQuantity: "3" });
  line({ revision: 0 });
  line({ quantity: "0" }, "InvalidLineQuantityError");
});

test("stored executions and material facts are rebuilt from exact decimal text", () => {
  const owner = { id: "x1", orderId: "o1", lineId: "l1", actorId: "tec", recordedAt: hour(2) };
  const covered = { ...owner, lineRevision: 2, authorizationId: "a1" };
  const execution = Execution.rehydrate({ ...covered, quantity: "1.250", effectiveAt: hour(1) });
  assert.deepEqual([execution.lineRevision, execution.authorizationId], [2, "a1"]);
  for (const missing of [{ lineRevision: 0 }, { authorizationId: " " }]) {
    assert.throws(
      () => Execution.rehydrate({ ...covered, ...missing, quantity: "1", effectiveAt: hour(1) }),
      named("InvalidExecutionError"),
    );
  }
  // Una devolucion guardada antes de exigir la referencia se reconstruye sin ella.
  const legacy = { ...owner, kind: "returned", materialRef: "flux", unit: "ml", quantity: "1" };
  assert.equal(MaterialFact.rehydrate(legacy).reversesFactId, undefined);
  assert.throws(
    () => MaterialFact.create({ ...legacy, quantity: qty("1") }),
    named("InvalidMaterialReversalError"),
  );
  const fact = MaterialFact.rehydrate({
    ...owner,
    kind: "used",
    materialRef: "flux",
    unit: "ml",
    quantity: "0.000000000001",
  });
  assert.equal(execution.quantity.toDecimal(), "1.250");
  assert.equal(fact.quantity.toDecimal(), "0.000000000001");
  assert.ok(Object.isFrozen(execution) && Object.isFrozen(fact));
  assert.throws(
    () => Execution.rehydrate({ ...covered, quantity: "0", effectiveAt: hour(1) }),
    named("InvalidExecutionError"),
  );
  assert.throws(
    () =>
      MaterialFact.rehydrate({
        ...owner,
        kind: "used",
        materialRef: "f",
        unit: "u",
        quantity: "0",
      }),
    named("InvalidMaterialFactError"),
  );
});
