import test from "node:test";
import assert from "node:assert/strict";
import * as core from "../../dist/index.js";
import { qty } from "../domain/fixtures.mjs";
import { closing, output, thing } from "./closing-support.mjs";
import { item, line, scope } from "./support.mjs";

const OUT = "ThingNotReenteredError";
const out = (id = "out1") => thing(id, "output");
const NOT_RETURNED = [
  "to_stock",
  "turned_into_parts",
  "scrap",
  "retained_sale",
  "retained_abandonment",
];

/** Orden cerrada con las entradas y salidas devueltas al cliente. */
async function closedReturned(e, outputs, items = [item("i1"), item("i2")]) {
  let order = await e.closable({ items, outputs });
  for (const { id } of items.slice(1)) {
    order = await e.dispose(order, thing(id), "returned_repaired");
  }
  for (const { id } of outputs) order = await e.dispose(order, out(id), "returned_repaired");
  return e.close(order);
}

test("S35: one handover never includes the same physical unit twice", async () => {
  const e = closing();
  let order = await closedReturned(e, [
    output("out1"),
    output("out2"),
    output("both", { itemIds: ["i1", "i2"] }),
    output("part", { replacesItem: false }),
  ]);
  for (const things of [
    [thing("i1"), out("out1")],
    [out("out1"), thing("i1")],
    [out("out1"), out("out2")],
    [thing("i2"), out("both")],
    [out("both"), out("out1")],
  ]) {
    await e.rejects(order, () => e.handOver(order, things), "InvalidHandoverError");
  }
  // Una parte es otra unidad.
  order = await e.handOver(order, [thing("i1"), out("part"), thing("i2")]);
  assert.equal(order.handovers.length, 1);
});

test("S35: a delivered thing takes no destination that keeps it in the shop", async () => {
  const e = closing();
  let order = await closedReturned(e, [output("out1"), output("part", { replacesItem: false })]);
  order = await e.reopen(await e.handOver(order, [out("out1"), thing("i2")]));
  order = await e.addOutput(order, output("late"));
  for (const target of [thing("i1"), thing("i2"), out("out1"), out("late")]) {
    for (const destination of NOT_RETURNED) {
      await e.rejects(order, () => e.dispose(order, target, destination, "cambio"), OUT);
    }
  }
  // Volver a registrar una devolucion es compatible; una parte se queda sola.
  order = await e.dispose(order, out("out1"), "returned_unrepaired", "volvio a fallar");
  order = await e.dispose(order, out("part"), "to_stock", "queda");

  // La entrada volvio, pero la salida que la representa no.
  order = await e.reenter(order, [thing("i1")]);
  await e.rejects(order, () => e.dispose(order, out("out1"), "to_stock", "queda"), OUT);
  order = await e.reenter(order, [out("out1"), thing("i2")]);
  // La unidad entera va al mismo lugar.
  order = await e.dispose(order, thing("i1"), "scrap", "rota");
  order = await e.dispose(order, out("out1"), "scrap", "rota");
  order = await e.dispose(order, out("late"), "scrap", "rota");
  order = await e.dispose(order, thing("i2"), "scrap", "rota");
  await e.close(order);
  assert.deepEqual(
    e.published("workorder.output-to-stock").map((payload) => payload.outputId),
    ["part"],
  );
});

test("R5: compensations of published consumption go out at once on a reopened line", async () => {
  const e = closing();
  const fact = (order, factId, kind, extra = {}) =>
    e.send("MaterialCommands", "recordMaterialFact", order, {
      lineId: "l1",
      factId,
      kind,
      materialRef: "m1",
      unit: "un",
      quantity: qty("1"),
      ...extra,
    });
  const ids = () => e.published("workorder.material-fact-recorded").map((entry) => entry.factId);
  let order = await e.open({ lines: [line()] });
  order = await fact(order, "u1", "used", { quantity: qty("3") });
  order = await e.dispose(await e.finish(order), thing(), "returned_repaired", "listo");
  order = await e.reopen(await e.close(order));
  order = await e.run("changeLineScope", order, { lineId: "l1", scope: { quantity: qty("2") } });
  assert.equal(order.lines[0].status, "pending");
  assert.deepEqual(ids(), ["u1"]);

  order = await fact(order, "r1", "returned", { reversesFactId: "u1" });
  order = await fact(order, "j1", "rejected", { reversesFactId: "u1" });
  assert.deepEqual(ids(), ["u1", "r1", "j1"]);
  // Lo nuevo, y lo que compensa algo todavia sin publicar, esperan a que la linea termine.
  order = await fact(order, "u2", "used");
  order = await fact(order, "r2", "returned", { reversesFactId: "u2" });
  assert.deepEqual(ids(), ["u1", "r1", "j1"]);
  order = await e.run("cancelLine", order, { lineId: "l1", reason: "no" });
  assert.deepEqual(ids(), ["u1", "r1", "j1", "u2", "r2"]);
  await core.WorkOrderQueries.getOrder(e.unitOfWork, scope, order.id);
});
