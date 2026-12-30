import { Decimal } from "@pazos-dev/treasury-core";

import { TreasuryPostgresError } from "../errors.js";

const PG_BIGINT_MIN = -9_223_372_036_854_775_808n;
const PG_BIGINT_MAX = 9_223_372_036_854_775_807n;
const INTEGER_TEXT = /^-?(?:0|[1-9][0-9]*)$/;
const MAX_DECIMAL_SCALE = 12;

function assertBigintRange(value: bigint, field: string): void {
  if (value < PG_BIGINT_MIN || value > PG_BIGINT_MAX) {
    throw TreasuryPostgresError.storedValueOutOfRange(field, value);
  }
}

/** Serializa `Money.minorUnits` como texto exacto para una columna BIGINT. */
export function encodeMinorUnits(value: bigint): string {
  if (typeof value !== "bigint") {
    throw TreasuryPostgresError.invalidStoredValue("minorUnits", "expected a bigint");
  }
  assertBigintRange(value, "minorUnits");
  return value.toString();
}

/** Lee una columna BIGINT (texto de `pg`) como bigint exacto, sin pasar por `number`. */
export function decodeMinorUnits(value: unknown): bigint {
  if (typeof value === "bigint") {
    assertBigintRange(value, "minorUnits");
    return value;
  }
  if (typeof value !== "string" || !INTEGER_TEXT.test(value)) {
    throw TreasuryPostgresError.invalidStoredValue(
      "minorUnits",
      "expected a canonical integer string from a BIGINT column",
    );
  }
  const parsed = BigInt(value);
  assertBigintRange(parsed, "minorUnits");
  return parsed;
}

/** Serializa un Decimal exacto (escala 0..12) como texto para una columna NUMERIC. */
export function encodeDecimal(value: Decimal): string {
  if (!(value instanceof Decimal)) {
    throw TreasuryPostgresError.invalidStoredValue("decimal", "expected a Decimal");
  }
  if (!Number.isInteger(value.scale) || value.scale < 0 || value.scale > MAX_DECIMAL_SCALE) {
    throw TreasuryPostgresError.invalidStoredValue(
      "decimal",
      `scale ${String(value.scale)} must be between 0 and ${MAX_DECIMAL_SCALE}`,
    );
  }
  return value.toDecimal();
}

/** Lee una columna NUMERIC (texto de `pg`) como Decimal exacto sin truncar la escala. */
export function decodeDecimal(value: unknown): Decimal {
  if (typeof value !== "string") {
    throw TreasuryPostgresError.invalidStoredValue(
      "decimal",
      "expected a decimal string from a NUMERIC column",
    );
  }
  try {
    return Decimal.fromDecimal(value);
  } catch (error) {
    throw TreasuryPostgresError.invalidStoredValue(
      "decimal",
      error instanceof Error ? error.message : String(error),
    );
  }
}
