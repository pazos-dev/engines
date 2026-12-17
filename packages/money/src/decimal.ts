import { formatScaledDecimal, DECIMAL_PATTERN, splitDecimalLiteral } from "./decimal-text.js";
import { describeValue } from "./describe-value.js";
import { MoneyError } from "./money-errors.js";
import { requireRoundingMode, roundQuotient } from "./rounding.js";
import type { RoundingMode } from "./rounding.js";

const MAX_DECIMALS = 12;
const MIN_SCALE = 0;

/**
 * Decimal exacto inmutable con hasta 12 dígitos fraccionarios: coeficiente bigint y escala.
 * Nunca un número de punto flotante: el parseo conserva la escala del literal, la aritmética es
 * exacta y toda fracción que una división no puede representar se resuelve con un modo explícito.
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
   * Parsea un decimal exacto como "0.21", "-0.5" o "3".
   * Rechaza no-strings (incluidos números y floats), espacios, prefijos de signo, ceros a la
   * izquierda, exponentes, comas y más de 12 decimales.
   */
  static fromDecimal(text: string): Decimal {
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

    return new Decimal(negative ? -magnitude : magnitude, fractionPart.length);
  }

  /** Coeficiente: el entero exacto formado por los dígitos significativos. */
  get coefficient(): bigint {
    return this.#coefficient;
  }

  /** Cantidad de dígitos fraccionarios que lleva el valor, entre 0 y 12. */
  get scale(): number {
    return this.#scale;
  }

  add(other: Decimal): Decimal {
    const { left, right, scale } = this.#aligned(requireDecimal(other));
    return new Decimal(left + right, scale);
  }

  subtract(other: Decimal): Decimal {
    const { left, right, scale } = this.#aligned(requireDecimal(other));
    return new Decimal(left - right, scale);
  }

  /**
   * Producto exacto. La escala es la suma de ambas escalas; si supera 12 se quitan ceros finales
   * para entrar en el tope y, si igual no entra, se rechaza en vez de redondear.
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
      throw MoneyError.invalidDecimal(`product needs more than ${MAX_DECIMALS} decimal places`);
    }

    return new Decimal(coefficient, scale);
  }

  /**
   * Divide y redondea el cociente exacto una sola vez, a `targetScale` decimales.
   * Divisor cero es DIVISION_BY_ZERO; el modo por defecto es el default explícito del kernel.
   */
  divide(other: Decimal, targetScale: number, mode?: RoundingMode): Decimal {
    const right = requireDecimal(other);
    const scale = requireTargetScale(targetScale);
    const roundingMode = requireRoundingMode(mode);
    if (right.#coefficient === 0n) {
      throw MoneyError.divisionByZero("a divisor cannot be zero");
    }

    let numerator = this.#coefficient * 10n ** BigInt(right.#scale + scale);
    let denominator = right.#coefficient * 10n ** BigInt(this.#scale);
    if (denominator < 0n) {
      numerator = -numerator;
      denominator = -denominator;
    }

    return new Decimal(roundQuotient(numerator, denominator, roundingMode), scale);
  }

  /** Redondea a `scale` decimales; agrandar la escala agrega ceros sin cambiar el valor. */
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
    const { left, right } = this.#aligned(requireDecimal(other));
    if (left < right) return -1;
    if (left > right) return 1;
    return 0;
  }

  /** Mismo valor y no misma grafía: "0.10" es igual a "0.1". */
  equals(other: Decimal): boolean {
    return other instanceof Decimal && this.compare(other) === 0;
  }

  /** Literal decimal exacto que conserva la escala que lleva el valor: "0.210" desde "0.210". */
  toDecimal(): string {
    return formatScaledDecimal(this.#coefficient, this.#scale);
  }

  #aligned(other: Decimal): {
    readonly left: bigint;
    readonly right: bigint;
    readonly scale: number;
  } {
    const scale = Math.max(this.#scale, other.#scale);
    return {
      left: this.#coefficient * 10n ** BigInt(scale - this.#scale),
      right: other.#coefficient * 10n ** BigInt(scale - other.#scale),
      scale,
    };
  }
}

function requireDecimal(value: unknown): Decimal {
  if (!(value instanceof Decimal)) {
    throw MoneyError.invalidDecimal(`expected a Decimal operand, received ${describeValue(value)}`);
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
    throw MoneyError.invalidDecimal(
      `scale ${describeValue(scale)} must be an integer between ${MIN_SCALE} and ${MAX_DECIMALS}`,
    );
  }
  return scale;
}
