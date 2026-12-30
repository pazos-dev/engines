import { Currency } from "@pazos-dev/money";

export function requireRecord(value: unknown, error: () => Error): Record<string, unknown> {
  if (!isRecord(value)) throw error();
  return value;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function fieldText(
  record: Record<string, unknown>,
  key: string,
  error: () => Error,
): string {
  const value = record[key];
  if (typeof value !== "string") throw error();
  return value;
}

export function fieldNullableText(
  record: Record<string, unknown>,
  key: string,
  error: () => Error,
): string | null {
  const value = record[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw error();
  return value;
}

export function fieldOptionalCurrency(
  record: Record<string, unknown>,
  key: string,
  error: () => Error,
): Currency | undefined {
  const value = record[key];
  if (value === undefined || value === null) return undefined;
  try {
    return Currency.fromJSON(value);
  } catch {
    throw error();
  }
}
