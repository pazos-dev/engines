import test from "node:test";
import assert from "node:assert/strict";

test("API: the package root exposes the tenant, durability, calculation and sales contracts", async () => {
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
    "PaginationError",
    "PartySnapshot",
    "PartySnapshotError",
    "PriceSnapshot",
    "Purchase",
    "PurchaseCommands",
    "PurchaseCostBreakdown",
    "PurchaseCostComponent",
    "PurchaseError",
    "PurchaseLine",
    "PurchaseQueries",
    "Quote",
    "QuoteCommands",
    "QuoteError",
    "QuoteLine",
    "QuoteQueries",
    "RoundingPolicy",
    "RoundingPolicySetting",
    "RoundingPolicySettingError",
    "Sale",
    "SaleCommands",
    "SaleError",
    "SaleLine",
    "SaleQueries",
    "TaxDefinition",
    "TaxDefinitionError",
    "ValidityWindow",
    "ValidityWindowError",
  ]);
});
