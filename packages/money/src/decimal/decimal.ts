import { describeValue, formatScaledDecimal, RoundingRules } from "../shared/index.js";
import type { RoundingMode } from "../shared/index.js";
import { MoneyError } from "../errors/index.js";
import { DecimalRules, MAX_DECIMALS } from "./rules.js";

// TS borra `private constructor` en runtime: el token impide que JavaScript saltee las fábricas.
const DECIMAL_FACTORY = Symbol("Decimal");

/**
 * Decimal exacto inmutable con hasta 12 dígitos fraccionarios: coeficiente bigint y escala.
 * Nunca un número de punto flotante: el parseo conserva la escala del literal, la aritmética es
 * exacta y toda fracción que una división no puede representar se resuelve con un modo explícito.
 */
export class Decimal {
  readonly #coefficient: bigint;
  readonly #scale: number;

  private constructor(coefficient: bigint, scale: number, factory: symbol) {
    if (factory !== DECIMAL_FACTORY) {
      throw MoneyError.invalidDecimal("use Decimal.fromDecimal");
    }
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
    const { coefficient, scale } = DecimalRules.literal(text);

    return new Decimal(coefficient, scale, DECIMAL_FACTORY);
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
    return new Decimal(left + right, scale, DECIMAL_FACTORY);
  }

  subtract(other: Decimal): Decimal {
    const { left, right, scale } = this.#aligned(requireDecimal(other));
    return new Decimal(left - right, scale, DECIMAL_FACTORY);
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

    return new Decimal(coefficient, scale, DECIMAL_FACTORY);
  }

  /**
   * Divide y redondea el cociente exacto una sola vez, a `targetScale` decimales.
   * Divisor cero es DIVISION_BY_ZERO; el modo por defecto es el default explícito del kernel.
   */
  divide(other: Decimal, targetScale: number, mode?: RoundingMode): Decimal {
    const right = requireDecimal(other);
    const scale = DecimalRules.targetScale(targetScale);
    const roundingMode = RoundingRules.mode(mode);
    if (right.#coefficient === 0n) {
      throw MoneyError.divisionByZero("a divisor cannot be zero");
    }

    let numerator = this.#coefficient * 10n ** BigInt(right.#scale + scale);
    let denominator = right.#coefficient * 10n ** BigInt(this.#scale);
    if (denominator < 0n) {
      numerator = -numerator;
      denominator = -denominator;
    }

    return new Decimal(
      RoundingRules.quotient(numerator, denominator, roundingMode),
      scale,
      DECIMAL_FACTORY,
    );
  }

  /** Redondea a `scale` decimales; agrandar la escala agrega ceros sin cambiar el valor. */
  round(scale: number, mode?: RoundingMode): Decimal {
    const target = DecimalRules.targetScale(scale);
    const roundingMode = RoundingRules.mode(mode);
    if (target >= this.#scale) {
      return new Decimal(
        this.#coefficient * 10n ** BigInt(target - this.#scale),
        target,
        DECIMAL_FACTORY,
      );
    }

    const divisor = 10n ** BigInt(this.#scale - target);
    return new Decimal(
      RoundingRules.quotient(this.#coefficient, divisor, roundingMode),
      target,
      DECIMAL_FACTORY,
    );
  }

  negate(): Decimal {
    return new Decimal(-this.#coefficient, this.#scale, DECIMAL_FACTORY);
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
