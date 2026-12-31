import test from "node:test";
import assert from "node:assert/strict";

test("API: the package root exposes the order domain", async () => {
  const root = await import("../dist/index.js");

  assert.deepEqual(Object.keys(root).toSorted(), [
    "CustomerError",
    "DomainError",
    "Intake",
    "IntakeError",
    "IntakeId",
    "ItemError",
    "ItemId",
    "LINE_STATUSES",
    "LineError",
    "LineId",
    "ORDER_TYPES",
    "OrderError",
    "OrderId",
    "OrderNumber",
    "TECHNICAL_STATUSES",
    "WorkOrder",
  ]);
});
