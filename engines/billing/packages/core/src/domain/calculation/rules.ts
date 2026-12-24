import { Currency, Decimal, Money } from "@pazos-dev/money";
import type { RoundingMode } from "@pazos-dev/money";

import { CommercialCalculationError } from "./errors.js";
import { ValidityWindow } from "../shared/index.js";

export const MIN_MONEY_MINOR_UNITS = -9_223_372_036_854_775_808n;
export const MAX_MONEY_MINOR_UNITS = 9_223_372_036_854_775_807n;
const MAX_STOCK_QUANTITY = BigInt(Number.MAX_SAFE_INTEGER);
const ZERO_DECIMAL = Decimal.fromDecimal("0");
const ONE_DECIMAL = Decimal.fromDecimal("1");

type ErrorFactory = (detail: string) => CommercialCalculationError;

export class CalculationRules {
  private constructor() {}

  static zero(currency: Currency): Money {
    return CalculationRules.moneyMinor(0n, currency);
  }

  static moneyMinor(minorUnits: bigint, currency: Currency): Money {
    // El kernel acepta bigints sin tope; Billing persiste BIGINT y rechaza el exceso sin truncar.
    if (minorUnits < MIN_MONEY_MINOR_UNITS || minorUnits > MAX_MONEY_MINOR_UNITS) {
      throw CommercialCalculationError.moneyOverflow(
        `minor units ${minorUnits.toString()} exceed the signed BIGINT range`,
      );
    }
    return Money.fromMinorUnits(minorUnits, currency);
  }

  static requireCurrency(value: unknown): Currency {
    if (!(value instanceof Currency)) {
      throw CommercialCalculationError.invalidInput("currency must be a Currency");
    }
    return value;
  }

  static requireMoney(
    value: unknown,
    detail: string,
    create: ErrorFactory,
    options: { readonly currency?: Currency; readonly nonNegative?: boolean } = {},
  ): Money {
    if (!(value instanceof Money)) {
      throw create(`${detail} must be a Money`);
    }
    assertMoneyRange(value, detail);
    if (options.nonNegative === true && value.minorUnits < 0n) {
      throw create(`${detail} must not be negative`);
    }
    if (options.currency !== undefined && !value.currency.equals(options.currency)) {
      throw create(`${detail} must use currency ${options.currency.code}`);
    }
    return value;
  }

  static add(left: Money, right: Money): Money {
    return CalculationRules.moneyMinor(left.minorUnits + right.minorUnits, left.currency);
  }

  static subtract(left: Money, right: Money): Money {
    return CalculationRules.moneyMinor(left.minorUnits - right.minorUnits, left.currency);
  }

  static multiply(money: Money, factor: Decimal, mode: RoundingMode, detail = "product"): Money {
    const result = money.multiply(factor, mode);
    assertMoneyRange(result, detail);
    return result;
  }

  static convert(
    rate: { convert(amount: Money, mode?: RoundingMode): Money },
    money: Money,
    mode: RoundingMode,
  ): Money {
    const result = rate.convert(money, mode);
    assertMoneyRange(result, "currency conversion");
    return result;
  }

  static requireNonEmptyText(value: unknown, field: string, create: ErrorFactory): string {
    if (typeof value !== "string" || value.trim() === "") {
      throw create(`${field} must be a non-empty string`);
    }
    return value.trim();
  }

  static optionalText(value: unknown, field: string, create: ErrorFactory): string | null {
    if (value === undefined || value === null) {
      return null;
    }
    return CalculationRules.requireNonEmptyText(value, field, create);
  }

  static requireDecimal(value: unknown, field: string, create: ErrorFactory): Decimal {
    if (!(value instanceof Decimal)) {
      throw create(`${field} must be a Decimal`);
    }
    return value;
  }

  static requireNonNegativeRate(value: unknown, field: string, create: ErrorFactory): Decimal {
    const decimal = CalculationRules.requireDecimal(value, field, create);
    if (decimal.compare(ZERO_DECIMAL) < 0) {
      throw create(`${field} must not be negative`);
    }
    return decimal;
  }

  static requireDiscountRate(value: unknown, field: string, create: ErrorFactory): Decimal {
    const decimal = CalculationRules.requireNonNegativeRate(value, field, create);
    if (decimal.compare(ONE_DECIMAL) > 0) {
      throw create(`${field} must be between 0 and 1`);
    }
    return decimal;
  }

  static quantity(value: unknown, stockAffecting: boolean): Decimal {
    const quantity = CalculationRules.requireDecimal(
      value,
      "quantity",
      CommercialCalculationError.invalidQuantity,
    );
    if (quantity.compare(ZERO_DECIMAL) <= 0) {
      throw CommercialCalculationError.invalidQuantity("quantity must be positive");
    }
    if (!stockAffecting) {
      return quantity;
    }

    const divisor = 10n ** BigInt(quantity.scale);
    if (quantity.coefficient % divisor !== 0n) {
      throw CommercialCalculationError.invalidQuantity(
        "stock-affecting quantity must be a whole number",
      );
    }
    const whole = quantity.coefficient / divisor;
    if (whole <= 0n || whole > MAX_STOCK_QUANTITY) {
      throw CommercialCalculationError.invalidQuantity(
        "stock-affecting quantity must fit a positive safe integer",
      );
    }
    return quantity;
  }

  static requireValidityWindow(
    value: unknown,
    field: string,
    create: ErrorFactory,
  ): ValidityWindow {
    if (!(value instanceof ValidityWindow)) {
      throw create(`${field} must be a ValidityWindow`);
    }
    return value;
  }

  static discount(
    input: unknown,
    base: Money,
    currency: Currency,
    mode: RoundingMode,
    label: string,
  ): Money {
    if (input === undefined || input === null) {
      return CalculationRules.zero(currency);
    }
    if (typeof input !== "object") {
      throw CommercialCalculationError.invalidDiscount(`${label} must be an object`);
    }
    const kind = (input as { readonly kind?: unknown }).kind;
    if (kind === "amount") {
      const value = CalculationRules.requireMoney(
        (input as { readonly amount?: unknown }).amount,
        `${label} amount`,
        CommercialCalculationError.invalidDiscount,
        { currency, nonNegative: true },
      );
      if (value.compare(base) > 0) {
        throw CommercialCalculationError.invalidDiscount(`${label} exceeds its base`);
      }
      return value;
    }
    if (kind === "rate") {
      const rate = CalculationRules.requireDiscountRate(
        (input as { readonly rate?: unknown }).rate,
        `${label} rate`,
        CommercialCalculationError.invalidDiscount,
      );
      const value = CalculationRules.multiply(base, rate, mode, `${label} rate`);
      if (value.compare(base) > 0) {
        throw CommercialCalculationError.invalidDiscount(`${label} exceeds its base`);
      }
      return value;
    }
    throw CommercialCalculationError.invalidDiscount(`${label} has an unsupported kind`);
  }

  static sumRates(rates: readonly Decimal[]): Decimal {
    let sum = ZERO_DECIMAL;
    for (const rate of rates) {
      sum = sum.add(rate);
    }
    return sum;
  }
}

function assertMoneyRange(value: Money, detail: string): void {
  if (value.minorUnits < MIN_MONEY_MINOR_UNITS || value.minorUnits > MAX_MONEY_MINOR_UNITS) {
    throw CommercialCalculationError.moneyOverflow(
      `${detail} has minor units ${value.minorUnits.toString()} outside BIGINT range`,
    );
  }
}
