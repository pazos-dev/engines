import test from "node:test";
import assert from "node:assert/strict";
import * as core from "../../dist/index.js";
import { qty } from "../domain/fixtures.mjs";
import { closing, output, thing } from "./closing-support.mjs";
import { hour, item, line, scope } from "./support.mjs";

const CLOSED = "workorder.order-closed";
const HANDED = "workorder.order-handed-over";
const STOCKED = "workorder.output-to-stock";

test("R1: closing needs a finished order", async () => {
  const e = closing();
  let order = await e.open({ lines: [line()] });
  order = await e.dispose(order, thing(), "returned_unrepaired", "pendiente");
  await e.rejects(order, () => e.close(order), "OrderNotFinishedError");
  order = await e.run("cancelLine", order, { lineId: "l1", reason: "no quiere" });
  order = await e.close(order);
  assert.equal(order.closed, true);
});

test("R1: an order without lines closes only with a reason", async () => {
  const e = closing();
  let order = await e.open({ lines: [] });
  order = await e.dispose(order, thing(), "returned_unrepaired", "no se hizo");
  await e.rejects(order, () => e.close(order), "OrderReasonError");
  await e.rejects(order, () => e.close(order, { reason: " " }), "OrderReasonError");
  order = await e.close(order, { reason: "solo consulta" });
  assert.equal(order.closures[0].reason, "solo consulta");
});

test("R1/S20: every item and output needs a destination before closing", async () => {
  const e = closing();
  let order = await e.finish(await e.open({ lines: [line()], outputs: [output()] }));
  await e.rejects(order, () => e.close(order), "PendingDestinationError");
  order = await e.dispose(order, thing(), "returned_repaired");
  await e.rejects(order, () => e.close(order), "PendingDestinationError");
  order = await e.dispose(order, thing("out1", "output"), "returned_repaired");
  assert.equal((await e.close(order)).closed, true);
});

test("S18/S24: what the shop keeps must leave as an output", async () => {
  for (const kind of ["to_stock", "turned_into_parts", "retained_sale", "retained_abandonment"]) {
    const e = closing();
    let order = await e.finish(await e.open({ lines: [line()] }));
    order = await e.dispose(order, thing(), kind, "acordado");
    await e.rejects(order, () => e.close(order), "MissingOutputError");
    // En repuestos, lo que sale es una parte; lo retenido sigue siendo el equipo.
    const made = { plannedDestination: "to_stock", replacesItem: kind !== "turned_into_parts" };
    order = await e.addOutput(order, output("out1", made));
    order = await e.dispose(order, thing("out1", "output"), "to_stock");
    assert.equal((await e.close(order)).closed, true);
  }
});

test("S20: closing is a stored fact with history and publishes what the host needs", async () => {
  const e = closing();
  let order = await e.closable({
    outputs: [
      output("out1"),
      output("out2", { itemIds: [], plannedDestination: "to_stock", attributes: { a: "b" } }),
    ],
  });
  order = await e.dispose(order, thing("out1", "output"), "returned_repaired");
  order = await e.dispose(order, thing("out2", "output"), "to_stock");
  assert.equal(order.closed, false);
  assert.deepEqual(e.published(CLOSED), []);
  e.at(hour(4));
  const closed = await e.close(order);
  assert.equal(closed.revision, order.revision + 1);
  assert.deepEqual(closed.closures, [{ at: hour(4).toISOString(), actorId: "ana" }]);
  assert.equal((await e.history(order.id)).at(-1).operation, "close-order");
  assert.deepEqual(e.published(CLOSED), [
    {
      payloadVersion: 1,
      workOrderId: order.id,
      number: 1000,
      type: "customer",
      partyId: "party-1",
      outcome: "done",
      closedAt: hour(4).toISOString(),
      items: [{ itemId: "i1", destination: "returned_repaired" }],
      outputs: [
        { outputId: "out1", destination: "returned_repaired", itemIds: ["i1"], replacesItem: true },
        { outputId: "out2", destination: "to_stock", itemIds: [], replacesItem: false },
      ],
    },
  ]);
  assert.deepEqual(e.published(STOCKED), [
    {
      payloadVersion: 1,
      workOrderId: order.id,
      outputId: "out2",
      kind: "board",
      label: "Placa",
      description: "Placa reparada",
      identifiers: [],
      attributes: { a: "b" },
      itemIds: [],
      replacesItem: false,
    },
  ]);
});

test("R6: closing replays without publishing twice and rejects a stale revision", async () => {
  const e = closing();
  const order = await e.closable();
  const input = {
    idempotencyKey: "close-1",
    orderId: order.id,
    expectedRevision: order.revision,
  };
  const close = (value) => core.ClosingCommands.closeOrder(e.unitOfWork, scope, value);
  await e.rejects(
    order,
    () => close({ ...input, idempotencyKey: "stale", expectedRevision: 1 }),
    "StaleOrderRevisionError",
  );
  assert.equal((await close(input)).status, "applied");
  assert.equal((await close(input)).status, "replayed");
  assert.equal(e.published(CLOSED).length, 1);
});

test("R1: a closed order rejects work changes", async () => {
  const e = closing();
  const planned = { materialRef: "m1", quantity: qty("1"), unit: "un" };
  let order = await e.closable({
    lines: [line("l1", { steps: [{ id: "s1", label: "Probar" }] })],
  });
  order = await e.close(order);
  for (const operation of [
    () => e.run("addItem", order, { item: item("i2") }),
    () => e.run("addLine", order, { line: line("l2") }),
    () => e.run("reschedule", order, { promisedAt: hour(500), reason: "r" }),
    () => e.run("assignLine", order, { lineId: "l1", assignees: ["bob"] }),
    () => e.run("setLineItems", order, { lineId: "l1", itemIds: [] }),
    () => e.run("setLineSteps", order, { lineId: "l1", steps: [] }),
    () => e.run("checkLineStep", order, { lineId: "l1", stepId: "s1", done: true }),
    () => e.run("changeLineScope", order, { lineId: "l1", scope: { materials: [planned] } }),
    () => e.addOutput(order, output()),
    () => e.plan(order, thing(), "scrap", "r"),
    () => e.dispose(order, thing(), "scrap", "r"),
    () => e.close(order),
  ]) {
    await e.rejects(order, operation, "OrderClosedError");
  }
});

test("R5: a closed order still records material corrections and notes, which are append-only", async () => {
  const e = closing();
  let order = await e.close(await e.closable());
  const record = (factId, kind, extra = {}) =>
    e.send("MaterialCommands", "recordMaterialFact", order, {
      lineId: "l1",
      factId,
      kind,
      materialRef: "m1",
      quantity: qty("1"),
      unit: "un",
      ...extra,
    });
  order = await record("f1", "used");
  order = await record("f2", "returned", { reversesFactId: "f1" });
  assert.equal(order.closed, true);
  assert.deepEqual(
    e.published("workorder.material-fact-recorded").map((payload) => payload.factId),
    ["f1", "f2"],
  );
  const { note } = await core.NoteCommands.addNote(e.unitOfWork, scope, {
    idempotencyKey: e.key(),
    orderId: order.id,
    kind: "note",
    text: "llamo despues",
  });
  assert.equal(note.versions.at(-1).text, "llamo despues");
});

test("R1: handover is partial per thing and records who receives and who hands over", async () => {
  const e = closing();
  let order = await e.closable({ items: [item("i1"), item("i2")] });
  order = await e.dispose(order, thing("i2"), "scrap", "quemada");
  await e.rejects(order, () => e.handOver(order, [thing()]), "OrderNotClosedError");
  order = await e.close(order);
  const holes = [thing()];
  holes.length = 2;
  for (const [things, receivedBy, name] of [
    [[], "Juan", "InvalidHandoverError"],
    [holes, "Juan", "InvalidHandoverError"],
    [[thing(), thing()], "Juan", "InvalidHandoverError"],
    [[thing()], " ", "InvalidHandoverError"],
    [[thing("zz")], "Juan", "UnknownOrderItemError"],
    [[thing("i2")], "Juan", "NotReturnableError"],
  ]) {
    await e.rejects(order, () => e.handOver(order, things, receivedBy), name);
  }
  e.at(hour(6));
  const handed = await e.handOver(order, [thing()]);
  assert.equal(handed.revision, order.revision + 1);
  assert.equal(handed.closed, true);
  const [handover] = handed.handovers;
  assert.deepEqual(handover, {
    id: handover.id,
    things: [thing()],
    receivedBy: "Juan",
    handedOverBy: "ana",
    at: hour(6).toISOString(),
    closure: 1,
  });
  assert.deepEqual(e.published(HANDED), [
    {
      payloadVersion: 1,
      workOrderId: order.id,
      handoverId: handover.id,
      partyId: "party-1",
      things: [thing()],
      receivedBy: "Juan",
      handedOverBy: "ana",
      handedOverAt: hour(6).toISOString(),
    },
  ]);
  await e.rejects(handed, () => e.handOver(handed, [thing()]), "AlreadyHandedOverError");
});

test("S30: internal orders have no handover", async () => {
  const e = closing();
  let order = await e.open({ type: "internal", customer: undefined, lines: [] });
  order = await e.dispose(order, thing(), "scrap");
  order = await e.close(order, { reason: "descarte" });
  await e.rejects(order, () => e.handOver(order, [thing()]), "HandoverNotAllowedError");
});

test("S31: reopening needs a reason and preserves what already happened", async () => {
  const e = closing();
  let order = await e.closable();
  await e.rejects(order, () => e.reopen(order), "OrderNotClosedError");
  order = await e.handOver(await e.close(order), [thing()]);
  await e.rejects(order, () => e.reopen(order, " "), "OrderReasonError");
  const authorizations = () =>
    core.AuthorizationQueries.listAuthorizations(e.unitOfWork, scope, order.id);
  const executions = () => core.ExecutionQueries.listExecutions(e.unitOfWork, scope, order.id);
  const before = [await authorizations(), await executions()];
  e.at(hour(8));
  const reopened = await e.reopen(order);
  assert.equal(reopened.closed, false);
  assert.equal(reopened.number, order.number);
  assert.deepEqual(reopened.handovers, order.handovers);
  assert.deepEqual(reopened.items, order.items);
  assert.deepEqual([await authorizations(), await executions()], before);
  assert.deepEqual(reopened.closures[0].reopened, {
    at: hour(8).toISOString(),
    actorId: "ana",
    reason: "falla de nuevo",
  });
  assert.equal((await e.history(order.id)).at(-1).operation, "reopen-order");
});

test("R1: a reopened order takes new lines and a done line goes back to pending, then closes again", async () => {
  const e = closing();
  let order = await e.handOver(await e.close(await e.closable()), [thing()]);
  order = await e.reopen(order);
  order = await e.reenter(order, [thing()]);
  order = await e.run("changeLineScope", order, { lineId: "l1", scope: { quantity: qty("2") } });
  assert.equal(order.lines[0].status, "pending");
  assert.equal(order.lines[0].revision, 2);
  assert.equal(order.lines[0].executedQuantity, "1");
  order = await e.run("addLine", order, { line: line("l2") });
  order = await e.run("cancelLine", order, { lineId: "l2", reason: "no hace falta" });
  order = await e.finish(order);
  // La linea cancelada despues del destino deja trabajo sin terminar: hay que explicarlo.
  await e.rejects(order, () => e.close(order), "PendingDestinationError");
  order = await e.dispose(order, thing(), "returned_repaired", "sin el segundo trabajo");
  order = await e.close(order);
  assert.equal(order.closures.length, 2);
  assert.equal(e.published(CLOSED).length, 2);
  order = await e.handOver(order, [thing()]);
  assert.deepEqual(
    order.handovers.map((handover) => handover.closure),
    [1, 2],
  );
});

test("S24: an output already sent to stock is published once and keeps its destination", async () => {
  const e = closing();
  let order = await e.closable({
    outputs: [output("out1", { itemIds: [], plannedDestination: "to_stock" })],
  });
  order = await e.dispose(order, thing("out1", "output"), "to_stock");
  order = await e.reopen(await e.close(order));
  await e.rejects(
    order,
    () => e.dispose(order, thing("out1", "output"), "scrap", "r"),
    "OutputAlreadyStockedError",
  );
  await e.rejects(
    order,
    () => e.plan(order, thing("out1", "output"), "scrap", "r"),
    "OutputAlreadyStockedError",
  );
  assert.equal((await e.close(order)).closed, true);
  assert.equal(e.published(STOCKED).length, 1);
});

test("S20: unfinished work added after a destination needs its reason to close", async () => {
  for (const [lines, outputs, target] of [
    [[line()], [], thing()],
    [[line()], [output()], thing("out1", "output")],
  ]) {
    const e = closing();
    let order = await e.finish(await e.open({ lines, outputs }));
    order = await e.dispose(order, thing(), "returned_repaired");
    for (const made of outputs) {
      order = await e.dispose(order, thing(made.id, "output"), "returned_repaired");
    }
    order = await e.run("addLine", order, { line: line("l2", { itemIds: ["i1"] }) });
    order = await e.run("cancelLine", order, { lineId: "l2", reason: "no quiere" });
    await e.rejects(order, () => e.close(order), "PendingDestinationError");
    for (const current of [thing(), ...outputs.map((made) => thing(made.id, "output"))]) {
      order = await e.dispose(order, current, "returned_repaired", "falto una parte");
    }
    assert.equal((await e.close(order)).closed, true, target.kind);
  }
});

test("S20/S31: an output already in stock does not block closing again", async () => {
  const e = closing();
  const made = output("out1", { plannedDestination: "to_stock", replacesItem: false });
  let order = await e.closable({ outputs: [made] });
  order = await e.dispose(order, thing("out1", "output"), "to_stock");
  order = await e.reopen(await e.close(order));
  order = await e.run("addLine", order, { line: line("l2") });
  order = await e.run("cancelLine", order, { lineId: "l2", reason: "no quiere" });
  await e.rejects(order, () => e.close(order), "PendingDestinationError");
  order = await e.dispose(order, thing(), "returned_repaired", "falto una parte");
  assert.equal((await e.close(order)).closed, true);
});
