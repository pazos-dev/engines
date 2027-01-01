import assert from "node:assert/strict";
import test from "node:test";
import {
  WorkOrderCommands,
  WorkOrderQueries,
  createMemoryWorkOrderStore,
} from "../../dist/index.js";
import { OPENED, engine, scope } from "./support.mjs";

test("S33: the widest accepted maxRemainingMs still lists the orders", async () => {
  const { unitOfWork, open } = engine();
  await open();
  for (const maxRemainingMs of [Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER]) {
    const { items } = await WorkOrderQueries.listOrders(unitOfWork, scope, { maxRemainingMs });
    assert.equal(items.length, maxRemainingMs > 0 ? 1 : 0);
  }
});

test("S23: a clock that reuses its Date does not change the recorded time", async () => {
  const shared = new Date(OPENED.getTime());
  const clock = { now: () => shared };
  const { unitOfWork } = createMemoryWorkOrderStore({ clock });
  const slow = {
    run: (who, work) =>
      unitOfWork.run(who, (tx) =>
        work({
          ...tx,
          orders: {
            ...tx.orders,
            insert: async (order) => {
              const inserted = await tx.orders.insert(order);
              shared.setTime(OPENED.getTime() + 60_000);
              return inserted;
            },
          },
        }),
      ),
    runRead: (who, work) => unitOfWork.runRead(who, work),
  };
  const { order } = await WorkOrderCommands.openOrder(slow, scope, engine().openInput());
  const [entry] = await WorkOrderQueries.history(unitOfWork, scope, order.id);
  assert.equal(entry.at, order.openedAt);
});
