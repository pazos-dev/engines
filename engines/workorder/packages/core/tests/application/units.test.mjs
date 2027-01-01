/** Una unidad fisica (entradas y sus reemplazos) esta en un solo lugar (S35). */
import test from "node:test";
import assert from "node:assert/strict";
import { closing, output, thing } from "./closing-support.mjs";
import { item, line } from "./support.mjs";

const TAKEN = "OutputAlreadyStockedError";
const MIXED = "PendingDestinationError";
const out = (id = "out1") => thing(id, "output");
const part = (id = "part1") => output(id, { replacesItem: false });
const stockedIds = (e) => e.published("workorder.output-to-stock").map((entry) => entry.outputId);

const dispose = (e, order, target, destination) => e.dispose(order, target, destination, "motivo");
const disposeAll = async (e, order, entries) => {
  let next = order;
  for (const [target, destination] of entries) {
    next = await dispose(e, next, target, destination);
  }
  return next;
};
const finished = async (outputs, items = [item("i1")]) => {
  const e = closing();
  const order = await e.finish(await e.open({ items, lines: [line()], outputs }));
  return { e, order };
};
const CUSTOMER = "returned_repaired";

test("S35: representations of one unit close only with destinations in the same place", async () => {
  for (const [ofItem, ofOutput] of [
    [CUSTOMER, "to_stock"],
    ["to_stock", CUSTOMER],
    [CUSTOMER, "scrap"],
    ["turned_into_parts", "scrap"],
    ["scrap", "retained_abandonment"],
  ]) {
    const f = await finished([output()]);
    const order = await disposeAll(f.e, f.order, [
      [thing(), ofItem],
      [out(), ofOutput],
    ]);
    await f.e.rejects(order, () => f.e.close(order), MIXED);
  }
  for (const [ofItem, ofOutput, published] of [
    [CUSTOMER, "returned_unrepaired", []],
    ["retained_sale", "retained_abandonment", []],
    ["turned_into_parts", "turned_into_parts", []],
    ["scrap", "scrap", []],
    ["to_stock", "to_stock", ["out1"]],
    ["retained_sale", "to_stock", ["out1"]],
    ["to_stock", "retained_sale", []],
  ]) {
    const f = await finished([output()]);
    const order = await disposeAll(f.e, f.order, [
      [thing(), ofItem],
      [out(), ofOutput],
    ]);
    await f.e.close(order);
    assert.deepEqual(stockedIds(f.e), published);
  }
});

test("S35: parts are other units, and a merged output joins its items", async () => {
  const f = await finished([part()]);
  const order = await disposeAll(f.e, f.order, [
    [thing(), CUSTOMER],
    [out("part1"), "to_stock"],
  ]);
  await f.e.close(order);
  assert.deepEqual(stockedIds(f.e), ["part1"]);

  const g = await finished([output("both", { itemIds: ["i1", "i2"] })], [item("i1"), item("i2")]);
  const merged = await disposeAll(g.e, g.order, [
    [thing("i1"), "to_stock"],
    [thing("i2"), CUSTOMER],
    [out("both"), "to_stock"],
  ]);
  await g.e.rejects(merged, () => g.e.close(merged), MIXED);
});

test("S35: a unit goes to stock once, even in the same close", async () => {
  const f = await finished([output("out1"), output("out2")]);
  const order = await disposeAll(f.e, f.order, [
    [thing(), "to_stock"],
    [out("out1"), "to_stock"],
    [out("out2"), "to_stock"],
  ]);
  await f.e.rejects(order, () => f.e.close(order), TAKEN);
});

test("S35: a stocked unit is frozen, takes no new replacement and is never handed over", async () => {
  for (const stocked of [output(), part()]) {
    // Con reemplazo publicado, o solo la entrada destinada a stock (se publica una parte).
    const replaced = stocked.replacesItem;
    const f = await finished([stocked], [item("i1"), item("i2")]);
    const { e } = f;
    let order = await disposeAll(e, f.order, [
      [thing("i1"), "to_stock"],
      [thing("i2"), CUSTOMER],
      [out(stocked.id), "to_stock"],
    ]);
    order = await e.reopen(await e.close(order));
    for (const extra of [{}, { itemIds: ["i2", "i1"] }]) {
      await e.rejects(order, () => e.addOutput(order, output("again", extra)), TAKEN);
    }
    const frozen = replaced ? [thing("i1"), out(stocked.id)] : [thing("i1")];
    for (const target of frozen) {
      for (const destination of [CUSTOMER, "scrap", "to_stock"]) {
        await e.rejects(order, () => dispose(e, order, target, destination), TAKEN);
      }
      await e.rejects(order, () => e.plan(order, target, CUSTOMER, "motivo"), TAKEN);
    }
    // Otra parte y otra unidad siguen libres; el trabajo sin terminar no exige volver a registrar.
    order = await e.addOutput(order, part("extra"));
    order = await dispose(e, order, out("extra"), "scrap");
    order = await dispose(e, order, thing("i2"), "returned_unrepaired");
    order = await e.run("addLine", order, { line: line("l2", { itemIds: ["i1"] }) });
    order = await e.run("cancelLine", order, { lineId: "l2", reason: "no" });
    order = await e.close(order);
    assert.deepEqual(stockedIds(e), [stocked.id]);
    for (const target of frozen) {
      await e.rejects(order, () => e.handOver(order, [target]), "NotReturnableError");
      await e.rejects(order, () => e.reenter(order, [target]), "ThingNotOutError");
    }
    await e.handOver(order, [thing("i2")]);
  }
});

test("S35: nothing publishes a unit that has a representation outside the shop", async () => {
  const f = await finished([output()]);
  const { e } = f;
  let order = await disposeAll(e, f.order, [
    [thing(), CUSTOMER],
    [out(), CUSTOMER],
  ]);
  order = await e.reopen(await e.handOver(await e.close(order), [out()]));
  // La entrada volvio; la salida no, y su destino no se puede cambiar.
  order = await e.reenter(order, [thing()]);
  order = await dispose(e, order, thing(), "to_stock");
  await e.rejects(order, () => e.close(order), MIXED);
  await e.rejects(order, () => dispose(e, order, out(), "to_stock"), "ThingNotReenteredError");
});

test("S35: parts, scrap and retention are corrected while nothing went to stock", async () => {
  for (const first of ["turned_into_parts", "scrap", "retained_abandonment"]) {
    const f = await finished([output()]);
    const { e } = f;
    let order = await disposeAll(e, f.order, [
      [thing(), first],
      [out(), first],
    ]);
    order = await e.reopen(await e.close(order));
    order = await disposeAll(e, order, [
      [thing(), "to_stock"],
      [out(), "to_stock"],
    ]);
    await e.close(order);
    assert.deepEqual(stockedIds(e), ["out1"]);
  }
});
