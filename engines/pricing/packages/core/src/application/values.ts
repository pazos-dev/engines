import { Money } from "@pazos-dev/money";
import { SellableId } from "../domain/index.js";
import { PricingApplicationError } from "./errors.js";

export function toSellableId(value: SellableId | string): SellableId {
  return value instanceof SellableId ? value : SellableId.from(value);
}

export function requireCommandObject(input: unknown, label: string): void {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw PricingApplicationError.invalidCommand(`${label} must be an object`);
  }
}

export function resolveGeneratedId(
  generateId: (() => string) | undefined,
  provided: string | undefined,
): string {
  if (provided !== undefined) return provided;
  if (generateId === undefined) {
    throw PricingApplicationError.invalidCommand(
      "command requires an explicit id or a generateId option",
    );
  }
  return generateId();
}

export function sellableFingerprint(value: unknown): unknown {
  return value instanceof SellableId ? value.value : value;
}

export function amountFingerprint(value: unknown): unknown {
  if (value instanceof Money) {
    const json = value.toJSON();
    return {
      currency: { code: json.currency.code, scale: json.currency.scale },
      minorUnits: json.minorUnits,
    };
  }
  return value;
}

export function instantFingerprint(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : String(value);
  }
  return String(value);
}

export function requireQueryInstant(value: unknown, field = "at"): Date {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw PricingApplicationError.invalidQuery(`${field} must be a valid UTC instant`);
  }
  return new Date(value.getTime());
}
