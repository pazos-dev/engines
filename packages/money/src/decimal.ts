import { describeValue } from "./describe-value.js";
import { divisionByZero, invalidDecimal } from "./money-errors.js";
import { requireRoundingMode, roundQuotient } from "./rounding.js";
import type { RoundingMode } from "./rounding-mode.js";

const DECIMAL_PATTERN = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/;
const MAX_DECIMALS = 12;
const MIN_SCALE = 0;

/**
 * Immutable exact decimal with up to 12 fractional digits: a bigint coefficient and a scale.
 * Never a floating point number: parsing keeps the literal's scale, arithmetic is exact and any
 * fraction a division cannot represent is resolved by an explicit rounding mode.
 */
export class Decimal {
  readonly #coefficient: bigint;
  readonly #scale: number;

  private constructor(coefficient: bigint, scale: number) {
    this.#coefficient = coefficient;
    this.#scale = scale;
    Object.freeze(this);
  }

  /**
   * Parses an exact decimal such as "0.21", "-0.5" or "3".
   * Rejects non-strings (including numbers and floats), whitespace, sign prefixes, leading zeros,
   * exponents, commas and more than 12 decimal places.
   */
  static fromDecimal(text: string): Decimal {
    if (typeof text !== "string" || !DECIMAL_PATTERN.test(text)) {
      throw invalidDecimal(`decimal ${describeValue(text)} must match ${DECIMAL_PATTERN.source}`);
    }

    const negative = text.startsWith("-");
    const [integerPart = "", fractionPart = ""] = (negative ? text.slice(1) : text).split(".");
    if (fractionPart.length > MAX_DECIMALS) {
      throw invalidDecimal(
        `decimal ${describeValue(text)} has more than ${MAX_DECIMALS} decimal places`,
      );
    }

    const magnitude = BigInt(`${integerPart}${fractionPart}`);

    return new Decimal(negative ? -magnitude : magnitude, fractionPart.length);
  }

  /** Value of the coefficient: the exact integer formed by the significant digits. */
  get coefficient(): bigint {
    return this.#coefficient;
  }

  /** Number of fractional digits the value carries, between 0 and 12. */
  get scale(): number {
    return this.#scale;
  }

  add(other: Decimal): Decimal {
    const right = requireDecimal(other);
    const scale = Math.max(this.#scale, right.#scale);
    const left = this.#coefficient * 10n ** BigInt(scale - this.#scale);
    const shiftedRight = right.#coefficient * 10n ** BigInt(scale - right.#scale);

    return new Decimal(left + shiftedRight, scale);
  }

  subtract(other: Decimal): Decimal {
    const right = requireDecimal(other);
    const scale = Math.max(this.#scale, right.#scale);
    const left = this.#coefficient * 10n ** BigInt(scale - this.#scale);
    const shiftedRight = right.#coefficient * 10n ** BigInt(scale - right.#scale);

    return new Decimal(left - shiftedRight, scale);
  }

  /**
   * Exact product. The scale is the sum of both scales; when it exceeds 12, trailing zeros are
   * dropped to fit, and a product that still needs more than 12 decimals is rejected instead of rounded.
   */
  multiply(other: Decimal): Decimal {
    const right = requireDecimal(other);
    let coefficient = this.#coefficient * right.#coefficient;
    let scale = this.#scale + right.#scale;

    while (scale > MAX_DECIMALS && coefficient % 10n === 0n) {
      coefficient /= 10n;
      scale -= 1;
    }
    if (scale > MAX_DECIMALS) {
      throw invalidDecimal(`product needs more than ${MAX_DECIMALS} decimal places`);
    }

    return new Decimal(coefficient, scale);
  }

  /**
   * Divides and rounds the exact quotient once, to `targetScale` decimal places.
   * A zero divisor is DIVISION_BY_ZERO; the rounding mode defaults to the explicit kernel default.
   */
  divide(other: Decimal, targetScale: number, mode?: RoundingMode): Decimal {
    const right = requireDecimal(other);
    const scale = requireTargetScale(targetScale);
    const roundingMode = requireRoundingMode(mode);
    if (right.#coefficient === 0n) {
      throw divisionByZero("a divisor cannot be zero");
    }

    let numerator = this.#coefficient * 10n ** BigInt(right.#scale + scale);
    let denominator = right.#coefficient * 10n ** BigInt(this.#scale);
    if (denominator < 0n) {
      numerator = -numerator;
      denominator = -denominator;
    }

    return new Decimal(roundQuotient(numerator, denominator, roundingMode), scale);
  }

  /** Rounds to `scale` decimal places; scaling up pads with zeros without changing the value. */
  round(scale: number, mode?: RoundingMode): Decimal {
    const target = requireTargetScale(scale);
    const roundingMode = requireRoundingMode(mode);
    if (target >= this.#scale) {
      return new Decimal(this.#coefficient * 10n ** BigInt(target - this.#scale), target);
    }

    const divisor = 10n ** BigInt(this.#scale - target);
    return new Decimal(roundQuotient(this.#coefficient, divisor, roundingMode), target);
  }

  negate(): Decimal {
    return new Decimal(-this.#coefficient, this.#scale);
  }

  compare(other: Decimal): -1 | 0 | 1 {
    const right = requireDecimal(other);
    const scale = Math.max(this.#scale, right.#scale);
    const left = this.#coefficient * 10n ** BigInt(scale - this.#scale);
    const shiftedRight = right.#coefficient * 10n ** BigInt(scale - right.#scale);
    if (left < shiftedRight) return -1;
    if (left > shiftedRight) return 1;
    return 0;
  }

  /** Same value, not the same spelling: "0.10" equals "0.1". */
  equals(other: Decimal): boolean {
    return other instanceof Decimal && this.compare(other) === 0;
  }

  /** Exact decimal literal, keeping the scale this value carries: "0.210" from "0.210". */
  toDecimal(): string {
    const decimals = this.#scale;
    const negative = this.#coefficient < 0n;
    const digits = (negative ? -this.#coefficient : this.#coefficient).toString();
    if (decimals === 0) return negative ? `-${digits}` : digits;

    const padded = digits.padStart(decimals + 1, "0");
    return `${negative ? "-" : ""}${padded.slice(0, -decimals)}.${padded.slice(-decimals)}`;
  }
}

function requireDecimal(value: unknown): Decimal {
  if (!(value instanceof Decimal)) {
    throw invalidDecimal(`expected a Decimal operand, received ${describeValue(value)}`);
  }
  return value;
}

function requireTargetScale(scale: unknown): number {
  if (
    typeof scale !== "number" ||
    !Number.isInteger(scale) ||
    scale < MIN_SCALE ||
    scale > MAX_DECIMALS
  ) {
    throw invalidDecimal(
      `scale ${describeValue(scale)} must be an integer between ${MIN_SCALE} and ${MAX_DECIMALS}`,
    );
  }
  return scale;
}
