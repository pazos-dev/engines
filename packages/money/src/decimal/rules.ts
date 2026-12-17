import { DECIMAL_PATTERN, describeValue, splitDecimalLiteral } from "../shared/index.js";
import { MoneyError } from "../errors/index.js";

export const MAX_DECIMALS = 12;
const MIN_SCALE = 0;

export class DecimalRules {
  private constructor() {}

  static literal(text: unknown): { readonly coefficient: bigint; readonly scale: number } {
    if (typeof text !== "string" || !DECIMAL_PATTERN.test(text)) {
      throw MoneyError.invalidDecimal(
        `decimal ${describeValue(text)} must match ${DECIMAL_PATTERN.source}`,
      );
    }

    const { negative, integerPart, fractionPart } = splitDecimalLiteral(text);
    if (fractionPart.length > MAX_DECIMALS) {
      throw MoneyError.invalidDecimal(
        `decimal ${describeValue(text)} has more than ${MAX_DECIMALS} decimal places`,
      );
    }

    const magnitude = BigInt(`${integerPart}${fractionPart}`);

    return { coefficient: negative ? -magnitude : magnitude, scale: fractionPart.length };
  }

  static targetScale(value: unknown): number {
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < MIN_SCALE ||
      value > MAX_DECIMALS
    ) {
      throw MoneyError.invalidDecimal(
        `scale ${describeValue(value)} must be an integer between ${MIN_SCALE} and ${MAX_DECIMALS}`,
      );
    }
    return value;
  }
}
