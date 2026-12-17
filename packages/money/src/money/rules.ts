import { DECIMAL_PATTERN, describeValue, splitDecimalLiteral } from "../shared/index.js";
import { MoneyError } from "../errors/index.js";
import { Currency } from "../currency/index.js";
import { Decimal } from "../decimal/index.js";

const CANONICAL_MINOR_UNITS_PATTERN = /^(0|[1-9][0-9]*|-?[1-9][0-9]*)$/;

// El reparto materializa una parte o un peso por posicion: por encima de este tope se rechaza antes
// de reservar memoria, en vez de terminar en un RangeError nativo o en una asignacion gigante.
export const MAX_ALLOCATION_PARTS = 10_000;

export class MoneyRules {
  private constructor() {}

  static minorUnits(value: unknown): bigint {
    if (typeof value !== "bigint") {
      throw MoneyError.invalidMoney(
        `minorUnits must be a bigint, received ${describeValue(value)}`,
      );
    }
    return value;
  }

  static currency(value: unknown): Currency {
    if (!(value instanceof Currency)) {
      throw MoneyError.invalidMoney(`expected a Currency, received ${describeValue(value)}`);
    }
    return value;
  }

  static fromJSON(value: unknown): { readonly minorUnits: bigint; readonly currency: Currency } {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw MoneyError.invalidMoney(`expected an object, received ${describeValue(value)}`);
    }
    if (!("minorUnits" in value) || !("currency" in value)) {
      throw MoneyError.invalidMoney(
        `expected "minorUnits" and "currency", received ${describeValue(value)}`,
      );
    }

    const minorUnits = value.minorUnits;
    if (typeof minorUnits !== "string" || !CANONICAL_MINOR_UNITS_PATTERN.test(minorUnits)) {
      throw MoneyError.invalidMoney(
        `minorUnits ${describeValue(minorUnits)} must be a canonical integer string`,
      );
    }

    return { minorUnits: BigInt(minorUnits), currency: Currency.fromJSON(value.currency) };
  }

  static decimalMinorUnits(text: unknown, currency: Currency): bigint {
    if (typeof text !== "string" || !DECIMAL_PATTERN.test(text)) {
      throw MoneyError.invalidMoney(
        `decimal ${describeValue(text)} must match ${DECIMAL_PATTERN.source}`,
      );
    }

    const { negative, integerPart, fractionPart } = splitDecimalLiteral(text);
    if (fractionPart.length > currency.scale) {
      throw MoneyError.invalidMoney(
        `decimal ${describeValue(text)} has more than ${currency.scale} decimal places`,
      );
    }

    const scale = currency.scale;
    const magnitude = BigInt(`${integerPart}${fractionPart.padEnd(scale, "0")}`);
    return negative ? -magnitude : magnitude;
  }

  static factor(value: unknown): Decimal {
    if (!(value instanceof Decimal)) {
      throw MoneyError.invalidMoney(`expected a Decimal, received ${describeValue(value)}`);
    }
    return value;
  }

  static divisor(value: unknown): bigint {
    if (typeof value !== "bigint") {
      throw MoneyError.invalidMoney(`divisor must be a bigint, received ${describeValue(value)}`);
    }
    if (value === 0n) {
      throw MoneyError.divisionByZero("a divisor cannot be zero");
    }
    return value;
  }

  static weights(parts: number | readonly bigint[]): readonly bigint[] {
    if (typeof parts === "number") {
      if (!Number.isSafeInteger(parts) || parts < 1) {
        throw MoneyError.invalidMoney(
          `part count ${describeValue(parts)} must be a positive safe integer`,
        );
      }
      if (parts > MAX_ALLOCATION_PARTS) {
        throw MoneyError.invalidMoney(
          `part count ${describeValue(parts)} exceeds the maximum of ${MAX_ALLOCATION_PARTS}`,
        );
      }
      return Array.from({ length: parts }, () => 1n);
    }

    if (!Array.isArray(parts) || parts.length === 0) {
      throw MoneyError.invalidMoney(
        `parts ${describeValue(parts)} must be a positive count or a non-empty list of weights`,
      );
    }
    if (parts.length > MAX_ALLOCATION_PARTS) {
      throw MoneyError.invalidMoney(
        `weight count ${parts.length} exceeds the maximum of ${MAX_ALLOCATION_PARTS}`,
      );
    }

    for (const weight of parts) {
      if (typeof weight !== "bigint" || weight <= 0n) {
        throw MoneyError.invalidMoney(`weight ${describeValue(weight)} must be a positive bigint`);
      }
    }

    return parts;
  }
}
