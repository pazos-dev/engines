import test from "node:test";
import assert from "node:assert/strict";
import { closing, output, thing } from "./closing-support.mjs";
import { hour, item, line } from "./support.mjs";

test("R3: outputs keep a stable id, description, identifiers, attributes and provenance", async () => {
  const e = closing();
  const identifiers = [{ type: "serial", value: "S1" }];
  const attributes = { color: "verde" };
  let order = await e.open({ outputs: [output("out1", { identifiers, attributes })] });
  identifiers[0].value = "mutado";
  attributes.color = "mutado";
  assert.deepEqual(order.outputs, [
    {
      id: "out1",
      kind: "board",
      label: "Placa",
      description: "Placa reparada",
      identifiers: [{ type: "serial", value: "S1" }],
      attributes: { color: "verde" },
      itemIds: ["i1"],
      replacesItem: true,
      plannedDestination: "returned_repaired",
    },
  ]);
  order = await e.addOutput(order, output("out2", { description: "Router", itemIds: [] }));
  assert.deepEqual(order.outputs[1].itemIds, []);
  assert.equal(order.outputs[0].id, "out1");
  assert.equal((await e.history(order.id)).at(-1).operation, "add-output");
});

test("R3: invalid outputs are rejected without changing the order", async () => {
  const e = closing();
  const order = await e.open({ outputs: [output()] });
  const holes = ["i1"];
  holes.length = 2;
  for (const [value, name] of [
    [output("out1"), "DuplicateOrderOutputError"],
    [output(""), "InvalidOutputIdError"],
    [output("x", { description: " " }), "InvalidOutputError"],
    [output("x", { itemIds: ["nope"] }), "UnknownOrderItemError"],
    [output("x", { itemIds: holes }), "InvalidOutputError"],
    [output("x", { identifiers: [{ type: "serial", value: "" }] }), "InvalidOutputError"],
    [output("x", { attributes: { color: "" } }), "InvalidOutputError"],
    [output("x", { plannedDestination: "sold" }), "InvalidDestinationError"],
    [output("x", { plannedDestination: undefined }), "InvalidDestinationError"],
  ]) {
    await e.rejects(order, () => e.addOutput(order, value), name);
  }
  const sparse = [output("a")];
  sparse.length = 2;
  await assert.rejects(e.open({ outputs: sparse }), { name: "InvalidOutputError" });
});

test("S20: the planned destination is declared at opening and changes only with a reason", async () => {
  const e = closing();
  let order = await e.open({
    items: [{ ...item(), plannedDestination: "returned_repaired" }],
    outputs: [output()],
  });
  assert.equal(order.items[0].plannedDestination, "returned_repaired");
  await e.rejects(order, () => e.plan(order, thing(), "scrap", " "), "OrderReasonError");
  await e.rejects(order, () => e.plan(order, thing("zz"), "scrap", "r"), "UnknownOrderItemError");
  await e.rejects(
    order,
    () => e.plan(order, thing("zz", "output"), "scrap", "r"),
    "UnknownOrderOutputError",
  );
  order = await e.plan(order, thing(), "scrap", "no tiene arreglo");
  order = await e.plan(order, thing("out1", "output"), "to_stock", "se la queda el taller");
  assert.equal(order.items[0].plannedDestination, "scrap");
  assert.equal(order.outputs[0].plannedDestination, "to_stock");
  assert.equal((await e.history(order.id)).at(-1).details.reason, "se la queda el taller");
});

test("S20: the actual destination is recorded, with a reason when it differs or was not completed", async () => {
  const e = closing();
  let order = await e.open({
    items: [{ ...item(), plannedDestination: "returned_repaired" }],
    lines: [line()],
  });
  await e.rejects(order, () => e.dispose(order, thing(), "returned_repaired"), "OrderReasonError");
  order = await e.finish(order);
  await e.rejects(order, () => e.dispose(order, thing(), "scrap"), "OrderReasonError");
  await e.rejects(
    order,
    () => e.dispose(order, thing(), "returned_unrepaired"),
    "OrderReasonError",
  );
  await e.rejects(order, () => e.dispose(order, thing(), "lost", "r"), "InvalidDestinationError");
  e.at(hour(3));
  order = await e.dispose(order, thing(), "returned_repaired");
  assert.deepEqual(order.items[0].destination, {
    kind: "returned_repaired",
    at: hour(3).toISOString(),
    actorId: "ana",
  });
  order = await e.dispose(order, thing(), "scrap", "se rompio al probar");
  assert.deepEqual(order.items[0].destination, {
    kind: "scrap",
    reason: "se rompio al probar",
    at: hour(3).toISOString(),
    actorId: "ana",
  });
});

test("S18: internal orders cannot use customer destinations", async () => {
  const e = closing();
  const order = await e.open({ type: "internal", customer: undefined, lines: [] });
  for (const kind of [
    "returned_repaired",
    "returned_unrepaired",
    "retained_sale",
    "retained_abandonment",
  ]) {
    await e.rejects(
      order,
      () => e.dispose(order, thing(), kind, "r"),
      "DestinationNotAllowedError",
    );
    await e.rejects(order, () => e.plan(order, thing(), kind, "r"), "DestinationNotAllowedError");
  }
  await assert.rejects(e.open({ type: "internal", customer: undefined, outputs: [output()] }), {
    name: "DestinationNotAllowedError",
  });
});

test("S20: a cancelled line leaves its item unfinished, so the destination needs a reason", async () => {
  const e = closing();
  const on = { itemIds: ["i1"] };
  let order = await e.open({
    items: [{ ...item(), plannedDestination: "returned_repaired" }],
    lines: [line("l1", on), line("l2", on)],
  });
  order = await e.finish(order);
  order = await e.run("cancelLine", order, { lineId: "l2", reason: "no quiere" });
  await e.rejects(order, () => e.dispose(order, thing(), "returned_repaired"), "OrderReasonError");
  order = await e.dispose(order, thing(), "returned_repaired", "sin la bateria");
  assert.equal(order.items[0].destination.reason, "sin la bateria");
});

test("S20: a new plan that differs from an unexplained actual destination blocks closing", async () => {
  const e = closing();
  let order = await e.closable();
  order = await e.plan(order, thing(), "scrap", "cambio de idea");
  await e.rejects(order, () => e.close(order), "PendingDestinationError");
  await e.rejects(order, () => e.dispose(order, thing(), "returned_repaired"), "OrderReasonError");
  order = await e.dispose(order, thing(), "returned_repaired", "el cliente la quiere");
  assert.equal((await e.close(order)).closed, true);
});

test("S20: a new plan keeps a matching or already explained actual destination", async () => {
  const e = closing();
  let order = await e.closable();
  order = await e.plan(order, thing(), "returned_repaired", "se confirma");
  order = await e.close(order);
  assert.equal(order.closed, true);
  order = await e.dispose(await e.reopen(order), thing(), "scrap", "se rompio");
  order = await e.plan(order, thing(), "returned_unrepaired", "cambio de idea");
  assert.equal((await e.close(order)).closed, true);
});
