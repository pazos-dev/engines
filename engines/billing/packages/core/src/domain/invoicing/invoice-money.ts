import { Money } from "@pazos-dev/money";

import { InvoiceError } from "./invoice-errors.js";

const MIN_BIGINT = -9_223_372_036_854_775_808n;
const MAX_BIGINT = 9_223_372_036_854_775_807n;

/** Suma importes exactos y rechaza desbordes del rango BIGINT persistible. */
export function addInvoiceMoney(left: Money, right: Money, detail: string): Money {
  if (!left.currency.equals(right.currency)) {
    throw InvoiceError.invalidLine(`mixed currencies in ${detail}`);
  }
  const sum = left.minorUnits + right.minorUnits;
  if (sum < MIN_BIGINT || sum > MAX_BIGINT) {
    throw InvoiceError.validAmountOverflow(detail);
  }
  return Money.fromMinorUnits(sum, left.currency);
}

export function zeroInvoiceMoney(currency: Money["currency"]): Money {
  return Money.fromMinorUnits(0n, currency);
}

export function sameInvoiceMoney(left: Money, right: Money): boolean {
  return left.currency.equals(right.currency) && left.minorUnits === right.minorUnits;
}

export function requireNonNegativeMoney(
  value: unknown,
  currency: Money["currency"],
  detail: string,
): Money {
  if (!(value instanceof Money)) {
    throw InvoiceError.invalidUsage(`${detail} must be a Money`);
  }
  if (!value.currency.equals(currency)) {
    throw InvoiceError.invalidUsage(`${detail} must use the source currency`);
  }
  if (value.minorUnits < 0n || value.minorUnits > MAX_BIGINT) {
    throw InvoiceError.invalidUsage(`${detail} must be within the non-negative BIGINT range`);
  }
  return value;
}
