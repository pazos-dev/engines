import { describeValue } from "../shared/index.js";
import { MoneyError } from "../errors/index.js";
import { isoHasNoMinorUnit, isoScaleOf } from "./currency-catalog.js";

const CODE_PATTERN = /^[A-Z]{3}$/;
const MIN_SCALE = 0;
const MAX_SCALE = 6;

export class CurrencyRules {
  private constructor() {}

  static code(value: unknown): string {
    if (typeof value !== "string" || !CODE_PATTERN.test(value)) {
      throw MoneyError.invalidCurrency(
        `code ${describeValue(value)} must be three uppercase letters A-Z`,
      );
    }
    return value;
  }

  static scale(value: unknown, code: string): number {
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < MIN_SCALE ||
      value > MAX_SCALE
    ) {
      throw MoneyError.invalidCurrency(
        `scale ${describeValue(value)} must be an integer between ${MIN_SCALE} and ${MAX_SCALE}`,
      );
    }

    // Un código ISO sin unidad menor decimal no tiene régimen de moneda propia: el kernel no puede
    // representar una moneda que no tiene unidad menor.
    if (isoHasNoMinorUnit(code)) {
      throw MoneyError.invalidCurrency(
        `code ${describeValue(code)} is an ISO 4217 currency without a decimal minor unit`,
      );
    }

    const official = isoScaleOf(code);
    if (official !== undefined && value !== official) {
      throw MoneyError.invalidCurrency(
        `scale ${value} does not match ISO 4217 scale ${official} for code ${describeValue(code)}`,
      );
    }

    return value;
  }
}
