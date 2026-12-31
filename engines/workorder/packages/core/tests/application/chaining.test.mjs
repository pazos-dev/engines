import test from "node:test";
import assert from "node:assert/strict";
import { qty } from "../domain/fixtures.mjs";
import { closing, output, thing } from "./closing-support.mjs";
import { item, line, other } from "./support.mjs";

/** Orden de cliente que se queda el telefono y lo deja como salida encadenable. */
async function sold(e) {
  let order = await e.open({
    lines: [],
    outputs: [output("out1", { plannedDestination: "retained_sale" })],
  });
  order = await e.dispose(order, thing(), "retained_sale", "lo vendio al taller");
  order = await e.dispose(order, thing("out1", "output"), "retained_sale");
  return e.close(order, { reason: "venta" });
}

const received = (origin) => ({
  type: "internal",
  customer: undefined,
  items: [{ ...item("i1", "scrap"), origin }],
  lines: [line()],
});

test("S18/S24: an internal order receives what the customer order sold, keeping the origin", async () => {
  const e = closing();
  const source = await sold(e);
  const origin = { orderId: source.id, outputId: "out1" };
  const order = await e.open(received(origin));
  origin.outputId = "mutado";
  assert.deepEqual(order.items[0].origin, { orderId: source.id, outputId: "out1" });
  const added = await e.run("addItem", order, {
    item: { ...item("i2", "scrap"), origin: { orderId: source.id, outputId: "out1" } },
  });
  assert.deepEqual(added.items[1].origin, { orderId: source.id, outputId: "out1" });
});

test("S24: an origin must be an existing output of another order of the company", async () => {
  const e = closing();
  const source = await sold(e);
  const order = await e.open({ lines: [line()] });
  const add = (origin) => e.run("addItem", order, { item: { ...item("i2"), origin } });
  for (const [origin, name] of [
    [{ orderId: "nope", outputId: "out1" }, "OriginNotFoundError"],
    [{ orderId: source.id, outputId: "nope" }, "OriginNotFoundError"],
    [{ orderId: order.id, outputId: "out1" }, "OriginNotFoundError"],
    [{ orderId: source.id, outputId: "" }, "InvalidOutputOriginError"],
  ]) {
    await e.rejects(order, () => add(origin), name);
  }
  await assert.rejects(e.open(received({ orderId: source.id, outputId: "out1" }), other), {
    name: "OriginNotFoundError",
  });
});

test("S24: a material fact may come from an output of another order", async () => {
  const e = closing();
  const source = await sold(e);
  let order = await e.finish(await e.open({ lines: [line()] }));
  const record = (factId, origin) =>
    e.send("MaterialCommands", "recordMaterialFact", order, {
      lineId: "l1",
      factId,
      kind: "used",
      materialRef: "m1",
      quantity: qty("1"),
      unit: "un",
      origin,
    });
  const origin = { orderId: source.id, outputId: "out1" };
  await e.rejects(
    order,
    () => record("f1", { orderId: source.id, outputId: "nope" }),
    "OriginNotFoundError",
  );
  await e.rejects(
    order,
    () => record("f1", { orderId: order.id, outputId: "out1" }),
    "OriginNotFoundError",
  );
  order = await record("f1", origin);
  assert.deepEqual(e.published("workorder.material-fact-recorded")[0].origin, origin);
  await e.rejects(order, () => record("f1", undefined), "MaterialFactConflictError");
});
