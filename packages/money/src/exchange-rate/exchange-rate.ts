import type { Currency } from "../currency/index.js";
import type { CurrencyJSON } from "../currency/index.js";
import type { Decimal } from "../decimal/index.js";
import { MoneyError } from "../errors/index.js";
import { ExchangeRateRules } from "./rules.js";

// TS borra `private constructor` en runtime: el token impide que JavaScript saltee las fábricas.
const EXCHANGE_RATE_FACTORY = Symbol("ExchangeRate");

/** Tasa serializada: ambas monedas y el factor decimal exacto como texto, nunca un número. */
export interface ExchangeRateJSON {
  readonly from: CurrencyJSON;
  readonly to: CurrencyJSON;
  readonly factor: string;
}

/**
 * Tasa de cambio inmutable de una moneda a otra, expresada como factor exacto.
 *
 * Una tasa no es una cotización: no tiene fecha, fuente ni historial. El kernel nunca guarda una
 * tabla ni la busca; el llamador la elige para una operación y se almacena junto a la línea que la
 * usó, por eso una cotización posterior no puede mover lo ya registrado. El factor es un `Decimal`,
 * nunca un número. `ExchangeRate` valida y conserva el par y el factor, pero no convierte importes:
 * `Money.multiply` aplica un factor y mantiene la moneda y la escala del receptor, así que no hace
 * conversión entre monedas.
 */
export class ExchangeRate {
  readonly #from: Currency;
  readonly #to: Currency;
  readonly #factor: Decimal;

  private constructor(from: Currency, to: Currency, factor: Decimal, factory: symbol) {
    if (factory !== EXCHANGE_RATE_FACTORY) {
      throw MoneyError.invalidExchangeRate("use ExchangeRate.create");
    }
    this.#from = from;
    this.#to = to;
    this.#factor = factor;
    Object.freeze(this);
  }

  /**
   * Crea la tasa de `from` a `to`.
   * Todo operando se valida acá: un factor que no es un `Decimal` estrictamente positivo, un
   * operando que no es `Currency` y una tasa de una moneda a sí misma son INVALID_EXCHANGE_RATE.
   */
  static create(input: {
    readonly from: Currency;
    readonly to: Currency;
    readonly factor: Decimal;
  }): ExchangeRate {
    const { from, to, factor } = ExchangeRateRules.input(input);
    return new ExchangeRate(from, to, factor, EXCHANGE_RATE_FACTORY);
  }

  get from(): Currency {
    return this.#from;
  }

  get to(): Currency {
    return this.#to;
  }

  /** Cuántas unidades de `to` vale una de `from`: un decimal exacto, nunca un float. */
  get factor(): Decimal {
    return this.#factor;
  }

  /** Mismo par y mismo valor: "41.25" es igual a "41.250", porque el decimal es un valor. */
  equals(other: ExchangeRate): boolean {
    return (
      other instanceof ExchangeRate &&
      this.#from.equals(other.#from) &&
      this.#to.equals(other.#to) &&
      this.#factor.equals(other.#factor)
    );
  }

  toJSON(): ExchangeRateJSON {
    return { from: this.#from.toJSON(), to: this.#to.toJSON(), factor: this.#factor.toDecimal() };
  }
}
