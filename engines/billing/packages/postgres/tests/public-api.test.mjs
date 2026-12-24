import test from "node:test";
import assert from "node:assert/strict";

test("API: the package root exposes the Postgres adapter surface", async () => {
  const root = await import("../dist/index.js");

  assert.deepEqual(Object.keys(root).toSorted(), [
    "BillingDb",
    "BillingMigrationError",
    "BillingPostgresError",
    "PgSession",
    "PgUnitOfWork",
    "decodeDecimal",
    "decodeMinorUnits",
    "encodeDecimal",
    "encodeMinorUnits",
    "loadBillingMigrations",
    "rollbackLastBillingMigration",
    "runBillingMigrations",
  ]);
});
