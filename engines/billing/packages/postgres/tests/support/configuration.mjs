import { Decimal } from "@pazos-dev/money";
import { CompanyScope, TaxDefinition } from "@pazos-dev/billing-core";

import { BillingDb, PgSession } from "../../dist/index.js";

export const V1_FROM = "2026-01-01T00:00:00.000Z";
export const SPLIT = "2026-07-01T00:00:00.000Z";

export function scope(companyId) {
  return CompanyScope.from({ companyId });
}

export function definition(overrides) {
  return new TaxDefinition({
    id: overrides.id,
    code: overrides.code ?? "IVA21",
    name: overrides.name ?? "IVA 21%",
    rate: overrides.rate ?? Decimal.fromDecimal("0.21"),
    purchaseTreatment: overrides.purchaseTreatment ?? "credit",
    validFrom: new Date(overrides.validFrom),
    validUntil:
      overrides.validUntil === undefined || overrides.validUntil === null
        ? null
        : new Date(overrides.validUntil),
    version: overrides.version,
  });
}

export function databaseFor(app) {
  const session = new PgSession(app);
  return BillingDb.fromSession(session);
}
