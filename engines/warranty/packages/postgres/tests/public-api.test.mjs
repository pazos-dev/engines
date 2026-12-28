import test from "node:test";
import assert from "node:assert/strict";

test("API: the Postgres package root exposes the minimal host adapter surface", async () => {
  const root = await import("../dist/index.js");

  assert.deepEqual(Object.keys(root).toSorted(), [
    "PostgresWarrantyPolicyStore",
    "WarrantyPostgresError",
    "loadWarrantyMigrations",
    "rollbackLastWarrantyMigration",
    "runWarrantyMigrations",
  ]);
  for (const internal of [
    "PgOutboxStore",
    "PgSession",
    "PgUnitOfWork",
    "createWarrantyClaimRepository",
  ]) {
    assert.equal(internal in root, false, `${internal} must not be public`);
  }
});
