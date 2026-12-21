import test from "node:test";
import assert from "node:assert/strict";

test("API: the package root exposes the tenant and durability contracts", async () => {
  const root = await import("../dist/index.js");

  assert.deepEqual(Object.keys(root).toSorted(), [
    "ApplicationError",
    "CompanyScope",
    "CompanyScopeError",
    "DomainError",
    "IdempotencyError",
    "OutboxError",
  ]);
});
