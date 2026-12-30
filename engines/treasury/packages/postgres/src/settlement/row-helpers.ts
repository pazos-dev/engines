import { Currency, Money } from "@pazos-dev/treasury-core";

import { TreasuryPostgresError } from "../errors.js";
import { decodeMinorUnits } from "../persistence/index.js";

export function decodeCurrency(code: unknown, scale: unknown, field: string): Currency {
  try {
    return Currency.fromJSON({ code, scale });
  } catch (error) {
    throw TreasuryPostgresError.invalidStoredValue(
      field,
      error instanceof Error ? error.message : String(error),
    );
  }
}

export function decodeMoney(
  minorUnits: unknown,
  code: unknown,
  scale: unknown,
  field: string,
): Money {
  const currency = decodeCurrency(code, scale, `${field}.currency`);
  return Money.fromMinorUnits(decodeMinorUnits(minorUnits), currency);
}

export function decodeDateText(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw TreasuryPostgresError.invalidStoredValue(field, "expected a date string");
  }
  return value;
}

export function decodeNullableDateText(value: unknown, field: string): string | null {
  return value === null || value === undefined ? null : decodeDateText(value, field);
}

export function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const { code } = error as { readonly code: unknown };
  return typeof code === "string" ? code : undefined;
}

export function errorConstraint(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("constraint" in error)) {
    return undefined;
  }
  const { constraint } = error as { readonly constraint: unknown };
  return typeof constraint === "string" ? constraint : undefined;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    const { message } = error as { readonly message: unknown };
    if (typeof message === "string") return message;
  }
  return String(error);
}
