import test from "node:test";
import assert from "node:assert/strict";
import { closing } from "./closing-support.mjs";
import { item, line } from "./support.mjs";

/** Listas con un hueco, al principio y al final. */
const holes = (entry) => [
  [, entry],
  [entry, ,],
];
const step = { id: "s2", label: "Medir" };

test("S21: steps and assignees with empty slots are rejected by both commands", async () => {
  const e = closing();
  const order = await e.open();
  for (const [command, field, entry, name] of [
    ["setLineSteps", "steps", step, "InvalidLineStepError"],
    ["assignLine", "assignees", "bob", "InvalidLineAssigneeError"],
  ]) {
    for (const list of holes(entry)) {
      const extra = { lineId: "l1", [field]: list, idempotencyKey: `${command}-${list[0]}` };
      await e.rejects(order, () => e.run(command, order, extra), name);
      // El reintento falla igual: no quedo un resultado guardado que repetir.
      await e.rejects(order, () => e.run(command, order, extra), name);
    }
  }
});

test("S21: steps and assignees with empty slots are rejected when a line is born", async () => {
  const e = closing();
  const order = await e.open();
  for (const [field, entry, name] of [
    ["steps", step, "InvalidLineStepError"],
    ["assignees", "bob", "InvalidLineAssigneeError"],
  ]) {
    for (const list of holes(entry)) {
      const born = line("l2", { [field]: list });
      await e.rejects(order, () => e.run("addLine", order, { line: born }), name);
      await assert.rejects(e.open({ lines: [born] }), { name });
    }
  }
  assert.equal((await e.open()).number, order.number + 1);
});

test("S19: items, lines and item identifiers with empty slots are rejected", async () => {
  const e = closing();
  const order = await e.open();
  for (const items of holes(item())) {
    await assert.rejects(e.open({ items }), { name: "InvalidItemIdError" });
  }
  for (const lines of holes(line())) {
    await assert.rejects(e.open({ lines }), { name: "InvalidLineIdError" });
  }
  for (const identifiers of holes({ type: "imei", value: "1" })) {
    const added = { ...item("i2"), identifiers };
    const name = "InvalidItemIdentifierError";
    await e.rejects(order, () => e.run("addItem", order, { item: added }), name);
    await assert.rejects(e.open({ items: [added] }), { name });
  }
  assert.equal((await e.open()).number, order.number + 1);
});

test("S21: a text is not accepted as a list of assignees", async () => {
  const e = closing();
  const order = await e.open();
  await e.rejects(
    order,
    () => e.run("assignLine", order, { lineId: "l1", assignees: "joe" }),
    "InvalidLineAssigneeError",
  );
  const born = line("l2", { assignees: "joe" });
  await e.rejects(order, () => e.run("addLine", order, { line: born }), "InvalidLineAssigneeError");
});
