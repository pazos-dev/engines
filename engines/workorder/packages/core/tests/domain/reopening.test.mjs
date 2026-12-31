import test from "node:test";
import assert from "node:assert/strict";
import { hour, line, named, open, qty } from "./fixtures.mjs";

test("R1: the domain refuses done to pending unless the order was reopened", () => {
  const order = open({ lines: [line()] });
  const done = order.updateLine("l1", (l) => l.authorize().start().execute(qty("1")));
  const rescope = (options) => (l) => l.changeScope({ description: "Otra" }, hour(1), options);
  assert.throws(() => done.updateLine("l1", rescope()), named("LineRequiresReopeningError"));
  assert.throws(
    () => done.updateLine("l1", rescope({ reopened: true })),
    named("LineRequiresReopeningError"),
  );
});
