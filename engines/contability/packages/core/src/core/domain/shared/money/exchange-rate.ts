import { ExchangeRate as KernelExchangeRate } from "@pazos-dev/money";
import type { Currency, ExchangeRateJSON } from "@pazos-dev/money";
import { describeValue } from "../describe-value.js";
import { kernelDecimalOf, MoneyFactor } from "./factor.js";
import { MoneyError } from "./money-errors.js";

export type { ExchangeRateJSON };

/**
 * Tasa de cambio inmutable de una moneda a otra, expresada como factor exacto.
 *
 * Una tasa no es una cotización: no tiene fecha, fuente ni historial. El kernel nunca guarda una
 * tabla ni la busca; el llamador la elige para una operación y se almacena junto a la línea que la
 * usó (009d), por eso una cotización posterior no puede mover lo ya registrado. El factor es un
 * `MoneyFactor`, nunca un número: `41.25` es 4125/100.
 *
 * Adaptador fino sobre `ExchangeRate` de `@pazos-dev/money`: conserva la superficie pública de
 * Contabilidad (`create` con `MoneyFactor` y `factor` como `MoneyFactor`) y valida con el kernel.
 */
export class ExchangeRate {
  readonly #inner: KernelExchangeRate;
  readonly #factor: MoneyFactor;

  private constructor(inner: KernelExchangeRate, factor: MoneyFactor) {
    this.#inner = inner;
    this.#factor = factor;
    Object.freeze(this);
  }

  /**
   * Crea la tasa de `from` a `to`.
   * Todo operando se valida acá: un factor que no es un `MoneyFactor`, un operando que no es
   * `Currency` y una tasa de una moneda a sí misma son `INVALID_EXCHANGE_RATE`.
   */
  static create(input: {
    readonly from: Currency;
    readonly to: Currency;
    readonly factor: MoneyFactor;
  }): ExchangeRate {
    if (typeof input !== "object" || input === null) {
      throw MoneyError.invalidExchangeRate(
        `expected an input object, received ${describeValue(input)}`,
      );
    }

    const factor = "factor" in input ? input.factor : undefined;
    if (!(factor instanceof MoneyFactor)) {
      throw MoneyError.invalidExchangeRate(
        `factor must be a MoneyFactor, received ${describeValue(factor)}`,
      );
    }

    const inner = KernelExchangeRate.create({
      from: input.from,
      to: input.to,
      factor: kernelDecimalOf(factor),
    });
    return new ExchangeRate(inner, factor);
  }

  /** La moneda del importe que esta tasa convierte. */
  get from(): Currency {
    return this.#inner.from;
  }

  /** La moneda a la que se convierte el importe; para un asiento, la moneda funcional del ledger. */
  get to(): Currency {
    return this.#inner.to;
  }

  /** Cuántas unidades de `to` vale una de `from`: un decimal exacto, nunca un float. */
  get factor(): MoneyFactor {
    return this.#factor;
  }

  /** Mismo par y mismo valor: `41.25` es igual a `41.250`, porque el decimal es un valor. */
  equals(other: ExchangeRate): boolean {
    return other instanceof ExchangeRate && this.#inner.equals(other.#inner);
  }

  toJSON(): ExchangeRateJSON {
    return this.#inner.toJSON();
  }
}
