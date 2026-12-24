import type { DomainError } from "../errors/domain-error.js";

export type WarrantyTracking = "quantity" | "unit";

export interface WarrantyPolicySnapshot {
  readonly policyId?: string | undefined;
  readonly tracking: WarrantyTracking;
  readonly [key: string]: unknown;
}

/**
 * Normaliza el sobre opaco de politica de garantia congelado por la linea comercial.
 * Billing solo entiende `policyId` y `tracking`; el resto de condiciones se conserva intacto.
 */
export function normalizeWarrantyPolicy(
  value: unknown,
  invalid: (detail: string) => DomainError,
): WarrantyPolicySnapshot | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw invalid("warrantyPolicy must be an object when present");
  }
  const candidate = value as Record<string, unknown>;
  if (candidate.tracking !== "quantity" && candidate.tracking !== "unit") {
    throw invalid("warrantyPolicy tracking must be quantity or unit");
  }
  const tracking = candidate.tracking;
  let policyId: string | null = null;
  if (candidate.policyId !== undefined && candidate.policyId !== null) {
    if (typeof candidate.policyId !== "string" || candidate.policyId.trim() === "") {
      throw invalid("warrantyPolicy policyId must be a non-empty string when present");
    }
    policyId = candidate.policyId.trim();
  }
  const cloned = cloneJson(candidate, invalid, "warrantyPolicy") as Record<string, unknown>;
  const extras: Record<string, unknown> = {};
  for (const key of Object.keys(cloned)) {
    if (key === "policyId" || key === "tracking") continue;
    extras[key] = cloned[key];
  }
  if (policyId !== null) {
    extras.policyId = policyId;
  }
  extras.tracking = tracking;
  return Object.freeze(extras) as WarrantyPolicySnapshot;
}

function cloneJson(
  value: unknown,
  invalid: (detail: string) => DomainError,
  path: string,
): unknown {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw invalid(`${path} must contain finite numbers`);
    }
    return value;
  }
  if (Array.isArray(value)) {
    return Object.freeze(
      value.map((entry, index) => cloneJson(entry, invalid, `${path}[${index}]`)),
    );
  }
  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw invalid(`${path} must contain plain JSON values`);
    }
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source)) {
      const entry = source[key];
      if (entry === undefined) {
        throw invalid(`${path}.${key} cannot be undefined`);
      }
      out[key] = cloneJson(entry, invalid, `${path}.${key}`);
    }
    return Object.freeze(out);
  }
  throw invalid(`${path} must contain JSON values`);
}
