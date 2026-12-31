import test from "node:test";
import assert from "node:assert/strict";

test("API: the package root exposes the adapter, its session, migrations and errors", async () => {
  const root = await import("../dist/index.js");

  assert.deepEqual(Object.keys(root).toSorted(), [
    "PgOutboxDeliveryStore",
    "PgSession",
    "PgUnitOfWork",
    "WorkOrderDb",
    "WorkOrderMigrationError",
    "WorkOrderPostgresError",
    "loadWorkOrderMigrations",
    "rollbackLastWorkOrderMigration",
    "runWorkOrderMigrations",
  ]);
});
