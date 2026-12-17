import { describeValue } from "./describe-value.js";
import { Currency } from "./currency.js";
import { Decimal } from "./decimal.js";
import type { CurrencyJSON } from "./dto/currency-dto.js";
import { MoneyError } from "./money-errors.js";

const ZERO = Decimal.fromDecimal("0");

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
 * tabla ni la busca; el llamador la elige para una operación y se almacena con la línea convertida,
 * por eso una cotización posterior no puede mover lo ya registrado. El factor es un `Decimal`,
 * nunca un número: convierte multiplicando con `Money.multiply`, que redondea una sola vez al final.
 */
export class ExchangeRate {
  readonly #from: Currency;
  readonly #to: Currency;
  readonly #factor: Decimal;

  private constructor(from: Currency, to: Currency, factor: Decimal) {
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
    if (typeof input !== "object" || input === null) {
      throw MoneyError.invalidExchangeRate(
        `expected an input object, received ${describeValue(input)}`,
      );
    }

    const from = requireCurrency(input.from, "from");
    const to = requireCurrency(input.to, "to");
    if (from.equals(to)) {
      throw MoneyError.invalidExchangeRate(`${currencyText(from)} into itself converts nothing`);
    }

    return new ExchangeRate(from, to, requirePositiveFactor(input.factor, from, to));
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

function requireCurrency(value: unknown, field: string): Currency {
  if (!(value instanceof Currency)) {
    throw MoneyError.invalidExchangeRate(
      `${field} must be a Currency, received ${describeValue(value)}`,
    );
  }
  return value;
}

/** Una tasa vale algo: cero y negativos se rechazan en vez de invertir un importe. */
function requirePositiveFactor(value: unknown, from: Currency, to: Currency): Decimal {
  if (!(value instanceof Decimal)) {
    throw MoneyError.invalidExchangeRate(
      `factor must be a Decimal, received ${describeValue(value)}`,
    );
  }
  if (value.compare(ZERO) <= 0) {
    throw MoneyError.invalidExchangeRate(
      `factor ${value.toDecimal()} from ${currencyText(from)} to ${currencyText(to)} is not positive`,
    );
  }
  return value;
}

function currencyText(currency: Currency): string {
  return `${currency.code}/${currency.scale}`;
}
