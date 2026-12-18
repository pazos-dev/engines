import { Decimal, MoneyError as KernelMoneyError } from "@pazos-dev/money";
import { describeValue } from "../describe-value.js";
import { MoneyError } from "./money-errors.js";

const DECIMAL_PATTERN = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/;
const MAX_DECIMALS = 12;

/** Decimal del kernel que respalda a cada factor; uso interno de los adaptadores de esta carpeta. */
const decimals = new WeakMap<MoneyFactor, Decimal>();

/**
 * Factor decimal exacto inmutable: `0.21` es 21/100, nunca un número de punto flotante.
 * Adaptador de Contabilidad sobre `Decimal` de `@pazos-dev/money`: conserva la superficie pública
 * (`numerator`, `denominator`, `toDecimal`) y el código estable `INVALID_FACTOR`, que el kernel no
 * usa para `Decimal` (`INVALID_DECIMAL`).
 */
export class MoneyFactor {
  readonly #decimal: Decimal;

  private constructor(decimal: Decimal) {
    this.#decimal = decimal;
    decimals.set(this, decimal);
    Object.freeze(this);
  }

  /**
   * Parsea un factor decimal exacto como "0.21", "-0.5" o "3".
   * Rechaza espacios, prefijos de signo, ceros a la izquierda, exponentes, comas y más de 12
   * decimales; todo rechazo es `INVALID_FACTOR`.
   */
  static fromDecimal(text: string): MoneyFactor {
    try {
      return new MoneyFactor(Decimal.fromDecimal(text));
    } catch (error) {
      if (error instanceof KernelMoneyError && error.code === "INVALID_DECIMAL") {
        throw MoneyError.invalidFactor(factorProblem(text));
      }
      throw error;
    }
  }

  get numerator(): bigint {
    return this.#decimal.coefficient;
  }

  get denominator(): bigint {
    return 10n ** BigInt(this.#decimal.scale);
  }

  /**
   * El literal decimal exacto con el que se parseó el factor. `fromDecimal` y `toDecimal` son
   * inversos para todo literal aceptado, incluidos los ceros escritos (`"0.210"` sigue siendo
   * `"0.210"`). Nunca pasa por un número.
   */
  toDecimal(): string {
    return this.#decimal.toDecimal();
  }
}

/** Decimal del kernel que respalda al factor; lo usan los adaptadores de `Money` y `ExchangeRate`. */
export function kernelDecimalOf(value: unknown): Decimal {
  const decimal = value instanceof MoneyFactor ? decimals.get(value) : undefined;
  if (decimal === undefined) {
    throw MoneyError.invalidFactor(`expected a MoneyFactor, received ${describeValue(value)}`);
  }
  return decimal;
}

function factorProblem(text: unknown): string {
  if (typeof text !== "string" || !DECIMAL_PATTERN.test(text)) {
    return `factor ${describeValue(text)} must match ${DECIMAL_PATTERN.source}`;
  }
  return `factor ${describeValue(text)} has more than ${MAX_DECIMALS} decimal places`;
}
