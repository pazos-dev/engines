import { describeValue, RoundingRules } from "../shared/index.js";
import type { RoundingMode } from "../shared/index.js";
import { MoneyError } from "../errors/index.js";
import { Currency } from "../currency/index.js";
import { Decimal } from "../decimal/index.js";
import { Money } from "../money/index.js";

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

  /**
   * Convierte un importe de la moneda de origen de la tasa a la de destino con un único redondeo a
   * la escala de destino. Un importe que no es Money es INVALID_MONEY; uno de otra moneda o escala
   * es CURRENCY_MISMATCH. El modo omitido usa el default explícito del kernel.
   */
  static convertedMinorUnits(
    amount: unknown,
    from: Currency,
    to: Currency,
    factor: Decimal,
    mode: RoundingMode | undefined,
  ): bigint {
    if (!(amount instanceof Money)) {
      throw MoneyError.invalidMoney(`expected a Money operand, received ${describeValue(amount)}`);
    }
    if (!amount.currency.equals(from)) {
      const amountText = `${amount.currency.code}/${amount.currency.scale}`;
      const rateText = `${from.code}/${from.scale} -> ${to.code}/${to.scale}`;
      throw MoneyError.currencyMismatch(`${amountText} cannot convert with rate ${rateText}`);
    }

    return RoundingRules.quotient(
      amount.minorUnits * factor.coefficient * 10n ** BigInt(to.scale),
      10n ** BigInt(from.scale + factor.scale),
      RoundingRules.mode(mode),
    );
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
