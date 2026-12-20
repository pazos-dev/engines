import { PricingApplicationError } from "./errors.js";
import type { PricingRepositories } from "./ports.js";
import type { PricingCompanyScope } from "./scope.js";

export async function runIdempotent<T>(
  repositories: PricingRepositories,
  scope: PricingCompanyScope,
  operation: string,
  key: string | undefined,
  fingerprint: string,
  work: () => Promise<T>,
  serialize: (result: T) => unknown,
  deserialize: (stored: unknown) => T,
): Promise<T> {
  if (key === undefined) return work();
  if (typeof key !== "string" || key.length === 0) {
    throw PricingApplicationError.invalidIdempotencyKey();
  }

  const claim = await repositories.idempotency.claim({
    companyId: scope.companyId,
    scope: scope.companyId,
    operation,
    key,
    fingerprint,
  });

  if (claim.status === "conflict") {
    throw PricingApplicationError.idempotencyKeyConflict(operation);
  }
  if (claim.status === "in_progress") {
    throw PricingApplicationError.idempotencyInProgress(operation);
  }
  if (claim.status === "replayed") {
    return deserialize(claim.result);
  }

  const result = await work();
  await repositories.idempotency.complete({
    companyId: scope.companyId,
    scope: scope.companyId,
    operation,
    key,
    result: serialize(result),
  });
  return result;
}
