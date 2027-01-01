import test from "node:test";
import assert from "node:assert/strict";
import { OrderId } from "@pazos-dev/workorder-core";

import { parity } from "./support/parity.mjs";
import { open, scope } from "./support/environment.mjs";

test("parity: instants before 1901 round-trip like in memory", async () => {
  for (const year of ["0001", "1900"]) {
    const openedAt = new Date(`${year}-01-01T00:00:00.000Z`);
    const promisedAt = new Date(`${year}-01-02T00:00:00.000Z`);
    const stored = await parity(async ({ unitOfWork }) => {
      await unitOfWork.run(scope, (tx) =>
        tx.orders.insert(open({ id: "old", openedAt, promisedAt })),
      );
      const found = await unitOfWork.run(scope, (tx) => tx.orders.findById(new OrderId("old")));
      return [found.openedAt.toISOString(), found.promisedAt.toISOString()];
    });
    assert.deepEqual(stored, [openedAt.toISOString(), promisedAt.toISOString()]);
  }
});
