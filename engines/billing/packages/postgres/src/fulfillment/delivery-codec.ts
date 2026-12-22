import type { DeliveryLot, DeliveryLotInput } from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import { decodeDecimal, encodeDecimal } from "../persistence/index.js";

type JsonRecord = Record<string, unknown>;

export function encodeLots(lots: readonly DeliveryLot[] | null): string | null {
  if (lots === null) return null;
  return JSON.stringify(
    lots.map((lot) => ({ lotId: lot.lotId, quantity: encodeDecimal(lot.quantity) })),
  );
}

export function decodeLots(value: unknown): readonly DeliveryLotInput[] | undefined {
  if (value === null || value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw BillingPostgresError.invalidStoredValue("delivery_lines.lots", "expected an array");
  }
  return value.map((entry) => {
    const record = asRecord(entry, "delivery_lines.lots[]");
    return {
      lotId: requireString(record.lotId, "delivery_lines.lots[].lotId"),
      quantity: decodeDecimal(requireString(record.quantity, "delivery_lines.lots[].quantity")),
    };
  });
}

export function decodeOccurredAt(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return new Date(value.getTime());
  }
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  throw BillingPostgresError.invalidStoredValue(
    "deliveries.occurred_at",
    "expected a valid timestamp",
  );
}

function asRecord(value: unknown, field: string): JsonRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw BillingPostgresError.invalidStoredValue(field, "expected an object");
  }
  return value as JsonRecord;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw BillingPostgresError.invalidStoredValue(field, "expected a string");
  }
  return value;
}
