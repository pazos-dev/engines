import { OutboxError } from "@pazos-dev/workorder-core";

export function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw OutboxError.invalidRequest(`${field} must be a non-empty string`);
  }
  return value;
}

export function requireInteger(value: unknown, field: string, minimum = 1): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) {
    throw OutboxError.invalidRequest(`${field} must be an integer of at least ${minimum}`);
  }
  return value;
}
