import { PricingApplicationError } from "./errors.js";

/** Ambito de empresa que el host entrega a la instancia del motor. */
export interface PricingCompanyScope {
  readonly companyId: string;
  readonly actorId?: string;
}

/**
 * Normaliza y valida el ambito de empresa. El ambito no se infiere ni se cambia sobre la misma
 * instancia: sin companyId valido no hay acceso a datos de una empresa.
 */
export function requireCompanyScope(scope: unknown): PricingCompanyScope {
  if (typeof scope !== "object" || scope === null || Array.isArray(scope)) {
    throw PricingApplicationError.invalidScope("company scope must be an object with a companyId");
  }

  const candidate = scope as { readonly companyId?: unknown; readonly actorId?: unknown };
  if (typeof candidate.companyId !== "string" || candidate.companyId.trim().length === 0) {
    throw PricingApplicationError.invalidScope("company scope needs a non-empty companyId");
  }
  if (
    candidate.actorId !== undefined &&
    (typeof candidate.actorId !== "string" || candidate.actorId.length === 0)
  ) {
    throw PricingApplicationError.invalidScope("company scope actorId must be a non-empty string");
  }

  const companyId = candidate.companyId.trim();
  return Object.freeze({
    companyId,
    ...(typeof candidate.actorId === "string" ? { actorId: candidate.actorId } : {}),
  });
}
