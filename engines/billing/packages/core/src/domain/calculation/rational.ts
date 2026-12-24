import { Decimal, Money } from "@pazos-dev/money";
import type { Currency, RoundingMode } from "@pazos-dev/money";

import { CommercialCalculationError } from "./errors.js";

export interface Rational {
  readonly numerator: bigint;
  readonly denominator: bigint;
}

export function reduceRational(numerator: bigint, denominator: bigint): Rational {
  if (numerator === 0n) {
    return { numerator: 0n, denominator: 1n };
  }
  if (denominator < 0n) {
    return reduceRational(-numerator, -denominator);
  }
  const divisor = gcd(abs(numerator), denominator);
  return { numerator: numerator / divisor, denominator: denominator / divisor };
}

export function addRational(left: Rational, right: Rational): Rational {
  return reduceRational(
    left.numerator * right.denominator + right.numerator * left.denominator,
    left.denominator * right.denominator,
  );
}

export function lcm(left: bigint, right: bigint): bigint {
  if (left === 0n || right === 0n) {
    return 0n;
  }
  return (left / gcd(left, right)) * right;
}

/** Redondea una fraccion exacta una sola vez usando la misma aritmetica del kernel Decimal. */
export function roundRational(value: Rational, mode: RoundingMode): bigint {
  if (value.numerator === 0n) {
    return 0n;
  }
  const left = Decimal.fromDecimal(value.numerator.toString());
  const right = Decimal.fromDecimal(value.denominator.toString());
  return left.divide(right, 0, mode).coefficient;
}

export function moneyForRational(value: Rational, mode: RoundingMode, currency: Currency): Money {
  const minor = roundRational(value, mode);
  if (minor < -9_223_372_036_854_775_808n || minor > 9_223_372_036_854_775_807n) {
    throw CommercialCalculationError.moneyOverflow(
      `rounded rational ${minor.toString()} exceeds the signed BIGINT range`,
    );
  }
  return Money.fromMinorUnits(minor, currency);
}

export function tenPow(exponent: number): bigint {
  return 10n ** BigInt(exponent);
}

function gcd(left: bigint, right: bigint): bigint {
  let a = abs(left);
  let b = abs(right);
  while (b !== 0n) {
    const rest = a % b;
    a = b;
    b = rest;
  }
  return a === 0n ? 1n : a;
}

function abs(value: bigint): bigint {
  return value < 0n ? -value : value;
}
