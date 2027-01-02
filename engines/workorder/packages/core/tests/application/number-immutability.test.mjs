import assert from "node:assert/strict";
import test from "node:test";
import { OrderNumber, WorkOrder } from "../../dist/index.js";
import { OPENED, PROMISED, engine, hour, item, scope } from "./support.mjs";

for (const number of [1000, 1009]) {
  test(`S29/R6: a repository update cannot renumber an order to ${number}`, async () => {
    const { unitOfWork, open, get } = engine();
    await open();
    const original = await open();
    const before = await get(original.id);
    const replacement = WorkOrder.create({
      id: original.id,
      number: new OrderNumber(number),
      type: "internal",
      items: [item("i1", "scrap")],
      openedAt: OPENED,
      openedBy: scope.actorId,
      promisedAt: PROMISED,
    }).addItem(item("second-item", "scrap"), hour(1), new Set());

    await assert.rejects(
      unitOfWork.run(scope, (tx) => tx.orders.update(replacement, original.revision)),
      { name: "OrderNumberImmutableError" },
    );
    assert.deepEqual(await get(original.id), before);
  });
}
