import { OutboxError, type OutboxPayload } from "@pazos-dev/warranty-core/internal";

export const OUTBOX_PRODUCER = "warranty";

/** Valida que el payload sea un objeto JSON con `payloadVersion` entero positivo. */
export function validatePayload(value: unknown): OutboxPayload {
  const payload = payloadFromRow(value);

  const version = payload.payloadVersion;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw OutboxError.invalidPayload("payloadVersion must be a positive integer");
  }

  return payload;
}

export function payloadFromRow(value: unknown): OutboxPayload {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw OutboxError.invalidPayload("expected a JSON object");
  }

  return value as OutboxPayload;
}

export function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw OutboxError.invalidRequest(`${field} must be a non-empty string`);
  }

  return value;
}

export function requirePositiveInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw OutboxError.invalidRequest(`${field} must be a positive integer`);
  }

  return value;
}

export function requireNonNegativeInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw OutboxError.invalidRequest(`${field} must be a non-negative integer`);
  }

  return value;
}

export function requireString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw OutboxError.invalidRequest(`${field} must be a string`);
  }

  return value;
}

export function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const { code } = error as { readonly code: unknown };
  return typeof code === "string" ? code : undefined;
}
