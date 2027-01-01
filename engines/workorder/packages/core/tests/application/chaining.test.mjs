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
});

const used = "OriginAlreadyUsedError";
const again = (source, id = "i2") => ({
  ...item(id, "scrap"),
  origin: { orderId: source.id, outputId: "out1" },
});

test("S34: an output enters as a thing only once, by any order and any command", async () => {
  const e = closing();
  const source = await sold(e);
  const order = await e.open(received({ orderId: source.id, outputId: "out1" }));
  const second = await e.open({ lines: [line()] });
  for (const target of [order, second]) {
    await e.rejects(target, () => e.run("addItem", target, { item: again(source) }), used);
  }
  const messages = e.messages();
  await assert.rejects(e.open(received({ orderId: source.id, outputId: "out1" })), {
    name: used,
  });
  assert.deepEqual(e.messages(), messages);
  assert.equal((await e.open({ lines: [line()] })).number, second.number + 1);
});

test("S34: one order cannot receive the same output twice, on opening or later", async () => {
  const e = closing();
  const source = await sold(e);
  const twice = [again(source, "i1"), again(source, "i2")];
  await assert.rejects(e.open({ type: "internal", customer: undefined, items: twice, lines: [] }), {
    name: used,
  });
  const order = await e.open(received({ orderId: source.id, outputId: "out1" }));
  assert.equal(order.number, source.number + 1);
  await e.rejects(order, () => e.run("addItem", order, { item: again(source) }), used);
});

test("S34: another output of the same order is still free", async () => {
  const e = closing();
  const source = await e.open({ lines: [], outputs: [output("out1"), output("out2")] });
  const order = await e.open(received({ orderId: source.id, outputId: "out1" }));
  const added = await e.run("addItem", order, {
    item: { ...item("i2", "scrap"), origin: { orderId: source.id, outputId: "out2" } },
  });
  assert.deepEqual(added.items[1].origin, { orderId: source.id, outputId: "out2" });
});

test("S34: concurrent claims of one output leave a single winner", async () => {
  const e = closing();
  const source = await sold(e);
  const results = await Promise.allSettled(
    [1, 2, 3].map(() => e.open(received({ orderId: source.id, outputId: "out1" }))),
  );
  assert.deepEqual(
    results.map((result) => (result.status === "fulfilled" ? "ok" : result.reason.name)).toSorted(),
    [used, used, "ok"],
  );
});

test("S34: a cancelled order keeps the claim; the chain goes on through its outputs", async () => {
  const e = closing();
  const source = await sold(e);
  let order = await e.open(received({ orderId: source.id, outputId: "out1" }));
  order = await e.run("cancelLine", order, { lineId: "l1", reason: "no se hace" });
  order = await e.addOutput(order, output("left", { plannedDestination: "to_stock" }));
  order = await e.dispose(order, thing(), "to_stock", "sin trabajo");
  order = await e.dispose(order, thing("left", "output"), "to_stock", "sin trabajo");
  order = await e.close(order);
  await assert.rejects(e.open(received({ orderId: source.id, outputId: "out1" })), {
    name: used,
  });
  const next = await e.open(received({ orderId: order.id, outputId: "left" }));
  assert.deepEqual(next.items[0].origin, { orderId: order.id, outputId: "left" });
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
  // S34: como material se repite, aun despues de haber entrado como cosa.
  await e.open(received(origin));
  order = await record("f2", origin);
  order = await record("f3", origin);
  await e.rejects(order, () => record("f1", undefined), "MaterialFactConflictError");
});
