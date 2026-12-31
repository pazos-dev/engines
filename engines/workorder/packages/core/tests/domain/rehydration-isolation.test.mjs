import test from "node:test";
import assert from "node:assert/strict";
import { WorkOrder } from "../../dist/index.js";
import { OPENED, PROMISED, customer, hour, item } from "./fixtures.mjs";

test("S33: changing the stored dates afterwards does not rewrite the deadline history", () => {
  const previousPromisedAt = new Date(PROMISED.getTime());
  const order = WorkOrder.rehydrate({
    id: "o1",
    number: 1000,
    type: "customer",
    customer,
    items: [{ ...item(), plannedDestination: "returned_repaired" }],
    lines: [],
    outputs: [],
    closures: [],
    handovers: [],
    openedAt: OPENED,
    openedBy: "ana",
    promisedAt: hour(200),
    deadlineChanges: [
      {
        previousPromisedAt,
        promisedAt: hour(200),
        at: hour(2),
        reason: "part",
        actorId: "ana",
        waitedMs: 0,
      },
    ],
    revision: 2,
  });
  previousPromisedAt.setUTCFullYear(1990);

  assert.equal(order.deadlineChanges[0].previousPromisedAt.getTime(), PROMISED.getTime());
});
