import { IdempotencyError } from "./errors.js";
import type { IdempotencySafeResult } from "./ports.js";

/** Lee una referencia textual del resultado guardado y falla con nombre si no tiene la forma. */
export function safeText(result: IdempotencySafeResult, field: string): string {
  const value = result[field];

  if (typeof value !== "string" || value.trim() === "") {
    throw IdempotencyError.invalidResult(field);
  }

  return value;
}

/** Lee una lista de referencias del resultado guardado y falla con nombre si no tiene la forma. */
export function safeTextList(result: IdempotencySafeResult, field: string): readonly string[] {
  const value = result[field];

  if (!Array.isArray(value)) {
    throw IdempotencyError.invalidResult(field);
  }

  const texts: string[] = [];

  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw IdempotencyError.invalidResult(field);
    }

    texts.push(entry);
  }

  return texts;
}
