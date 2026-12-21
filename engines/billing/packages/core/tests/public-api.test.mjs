import test from "node:test";
import assert from "node:assert/strict";

test("API: the package root exposes the tenant, durability and calculation contracts", async () => {
  const root = await import("../dist/index.js");

  assert.deepEqual(Object.keys(root).toSorted(), [
    "ApplicationError",
    "CommercialCalculation",
    "CommercialCalculationError",
    "CompanyScope",
    "CompanyScopeError",
    "DomainError",
    "IdempotencyError",
    "OutboxError",
    "PriceSnapshot",
    "RoundingPolicy",
    "RoundingPolicySetting",
    "RoundingPolicySettingError",
    "TaxDefinition",
    "TaxDefinitionError",
    "ValidityWindow",
    "ValidityWindowError",
  ]);
});
