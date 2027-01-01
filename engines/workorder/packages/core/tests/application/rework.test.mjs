import test from "node:test";
import assert from "node:assert/strict";
import * as core from "../../dist/index.js";
import { closing } from "./closing-support.mjs";
import { line, other, scope } from "./support.mjs";

const list = (e, filter, page, who = scope) =>
  core.WorkOrderQueries.listOrders(e.unitOfWork, who, filter, page);
const closedOrder = async (e, extra) => e.close(await e.closable(extra));
const internal = { type: "internal", customer: undefined };

test("S31: a rework is a new order linked to a closed one, in its DTO, history and listing", async () => {
  const e = closing();
  const original = await closedOrder(e);
  const rework = await e.open({ originalOrderId: original.id });
  assert.equal(rework.originalOrderId, original.id);
  assert.notEqual(rework.number, original.number);
  assert.equal((await e.history(rework.id))[0].details.originalOrderId, original.id);
  assert.equal((await e.get(rework.id)).originalOrderId, original.id);
  assert.deepEqual(await e.get(original.id), {
    ...original,
    ...pick(await e.get(original.id), ["remainingMs", "overdue"]),
  });
  const found = await list(e, { originalOrderId: original.id }, { total: true });
  assert.deepEqual(
    found.items.map((order) => order.id),
    [rework.id],
  );
  assert.equal(found.total, 1);
  assert.deepEqual((await list(e, { originalOrderId: rework.id })).items, []);
  assert.deepEqual((await list(e, { originalOrderId: original.id }, {}, other)).items, []);
});

const pick = (value, keys) =>
  Object.fromEntries(keys.filter((key) => key in value).map((key) => [key, value[key]]));

test("S31: the link is immutable and survives reopening the original", async () => {
  const e = closing();
  const original = await closedOrder(e);
  let rework = await e.open({ originalOrderId: original.id });
  await e.reopen(original);
  rework = await e.run("addLine", rework, { line: line("l9") });
  assert.equal(rework.originalOrderId, original.id);
});

test("S31: the original must exist in the company, be closed and belong to the same customer", async () => {
  const e = closing();
  const original = await closedOrder(e);
  const unclosed = await e.open();
  const internalOriginal = await e.close(
    await e.open({ ...internal, lines: [], items: [], description: "x", place: "taller" }),
    { reason: "nada" },
  );
  const someoneElse = { partyId: "party-2", snapshot: { name: "Otro" } };
  const count = async () => (await list(e, {}, { total: true })).total;
  const before = [await count(), e.messages()];
  for (const [extra, name, who] of [
    [{ originalOrderId: "nope" }, "OriginalOrderNotFoundError"],
    [{ originalOrderId: original.id }, "OriginalOrderNotFoundError", other],
    [{ originalOrderId: "" }, "InvalidOrderIdError"],
    [{ originalOrderId: unclosed.id }, "OriginalOrderNotClosedError"],
    [{ originalOrderId: original.id, customer: someoneElse }, "OriginalOrderMismatchError"],
    [{ originalOrderId: internalOriginal.id }, "OriginalOrderMismatchError"],
  ]) {
    await assert.rejects(e.open(extra, who), { name });
  }
  assert.deepEqual([await count(), e.messages()], before);
  const inHouse = await e.open({ ...internal, originalOrderId: original.id });
  assert.equal(inHouse.originalOrderId, original.id);
});

test("S31: an order without a rework link does not expose one", async () => {
  const e = closing();
  assert.equal("originalOrderId" in (await e.open()), false);
});
