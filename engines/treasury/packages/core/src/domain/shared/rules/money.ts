import { Money } from "@pazos-dev/money";
import type { Currency } from "@pazos-dev/money";

/** Predicados de importe y moneda que comparten los conceptos de liquidacion. */
export class MoneyRules {
  private constructor() {}

  static isMoney(value: unknown): value is Money {
    return value instanceof Money;
  }

  static isPositiveMoney(value: unknown): value is Money {
    return value instanceof Money && value.minorUnits > 0n;
  }

  static isNonNegativeMoney(value: unknown): value is Money {
    return value instanceof Money && value.minorUnits >= 0n;
  }

  static isSameCurrency(left: Money, right: Money): boolean {
    return left.currency.equals(right.currency);
  }

  static zero(currency: Currency): Money {
    return Money.fromMinorUnits(0n, currency);
  }
}
