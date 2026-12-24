import { FiscalError } from "./errors.js";

export type FiscalEvidence = Readonly<Record<string, unknown>>;

const SECRET_KEY =
  /(password|passwd|secret|token|api[_-]?key|private[_-]?key|credential|certificate|^cert$)/i;
const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Normaliza evidencia JSON plana, rechaza secretos y congela en profundidad. */
export function normalizeEvidence(value: unknown): FiscalEvidence | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw FiscalError.invalidEvidence("evidence must be a JSON object");
  }
  const normalized = cloneJson(value, "evidence");
  if (typeof normalized !== "object" || normalized === null || Array.isArray(normalized)) {
    throw FiscalError.invalidEvidence("evidence must be a JSON object");
  }
  return normalized as FiscalEvidence;
}

export function evidenceEquals(left: FiscalEvidence | null, right: FiscalEvidence | null): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return stableJson(left) === stableJson(right);
}

function cloneJson(value: unknown, path: string): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw FiscalError.invalidEvidence(`${path} must be a finite number`);
    }
    return value;
  }
  if (Array.isArray(value)) {
    return Object.freeze(value.map((entry, index) => cloneJson(entry, `${path}[${index}]`)));
  }
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw FiscalError.invalidEvidence(`${path} must contain plain JSON objects`);
    }
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (RESERVED_KEYS.has(key)) {
        throw FiscalError.invalidEvidence(`${path} contains reserved key ${key}`);
      }
      if (SECRET_KEY.test(key)) {
        throw FiscalError.invalidEvidence(`${path} contains a secret-like key ${key}`);
      }
      if (entry === undefined) {
        throw FiscalError.invalidEvidence(`${path}.${key} must not be undefined`);
      }
      result[key] = cloneJson(entry, `${path}.${key}`);
    }
    return Object.freeze(result);
  }
  throw FiscalError.invalidEvidence(`${path} is not a JSON value`);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).toSorted(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
