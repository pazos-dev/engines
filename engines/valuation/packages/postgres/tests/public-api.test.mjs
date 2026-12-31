import test from "node:test";
import assert from "node:assert/strict";

test("API: the Postgres package root exposes the valuation adapter surface", async () => {
  const root = await import("../dist/index.js");

  assert.deepEqual(Object.keys(root).toSorted(), [
    "PgSession",
    "PgValuationDb",
    "ValuationMigrationError",
    "ValuationPostgresError",
    "loadValuationMigrations",
    "rollbackLastValuationMigration",
    "runValuationMigrations",
  ]);
});
