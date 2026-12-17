import { describeValue } from "../shared/index.js";
import { MoneyError } from "../errors/index.js";
import { Currency } from "../currency/index.js";
import { Decimal } from "../decimal/index.js";

const ZERO = Decimal.fromDecimal("0");

export class ExchangeRateRules {
  private constructor() {}

  /**
   * Una tasa es exacta, estrictamente positiva y va de una moneda a otra distinta. Un par que no
   * corresponde a la conversión pedida se rechaza igual que un factor que no es un decimal positivo.
   */
  static input(value: unknown): {
    readonly from: Currency;
    readonly to: Currency;
    readonly factor: Decimal;
  } {
    if (typeof value !== "object" || value === null) {
      throw MoneyError.invalidExchangeRate(
        `expected an input object, received ${describeValue(value)}`,
      );
    }

    const from = requireCurrency("from" in value ? value.from : undefined, "from");
    const to = requireCurrency("to" in value ? value.to : undefined, "to");
    if (from.equals(to)) {
      throw MoneyError.invalidExchangeRate(`${currencyText(from)} into itself converts nothing`);
    }

    return {
      from,
      to,
      factor: requirePositiveFactor("factor" in value ? value.factor : undefined, from, to),
    };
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
