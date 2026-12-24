import test from "node:test";
import assert from "node:assert/strict";

test("API: the package root exposes the T10.2 warranty foundations", async () => {
  const root = await import("../dist/index.js");

  assert.deepEqual(Object.keys(root).toSorted(), [
    "ApplicationError",
    "AssignmentId",
    "AssignmentIdError",
    "ClaimId",
    "ClaimIdError",
    "CompanyScope",
    "CompanyScopeError",
    "CounterpartyId",
    "CounterpartyIdError",
    "DIRECTIONS",
    "DirectionError",
    "DirectionRules",
    "DomainError",
    "GrantId",
    "GrantIdError",
    "InstantRules",
    "PhysicalReference",
    "PhysicalReferenceError",
    "PolicyId",
    "PolicyIdError",
    "Quantity",
    "QuantityError",
    "SellableId",
    "SellableIdError",
    "Term",
    "TermError",
    "UnitId",
    "UnitIdError",
  ]);
});
