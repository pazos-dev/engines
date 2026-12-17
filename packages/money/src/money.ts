import { describeValue } from "./describe-value.js";
import { DECIMAL_PATTERN, formatScaledDecimal, splitDecimalLiteral } from "./decimal-text.js";
import { Currency } from "./currency.js";
import { Decimal } from "./decimal.js";
import type { MoneyJSON } from "./dto/money-dto.js";
import { MoneyError } from "./money-errors.js";
import { requireRoundingMode, roundQuotient } from "./rounding.js";
import type { RoundingMode } from "./rounding.js";

const CANONICAL_MINOR_UNITS_PATTERN = /^(0|[1-9][0-9]*|-?[1-9][0-9]*)$/;

/**
 * Importe inmutable expresado en unidades menores de su Currency.
 * Exacto por construcción: sin float, sin redondeo implícito y sin conversión de moneda.
 */
export class Money {
  readonly #minorUnits: bigint;
  readonly #currency: Currency;

  private constructor(minorUnits: bigint, currency: Currency) {
    this.#minorUnits = minorUnits;
    this.#currency = currency;
    Object.freeze(this);
  }

  static fromMinorUnits(value: bigint, currency: Currency): Money {
    if (typeof value !== "bigint") {
      throw MoneyError.invalidMoney(
        `minorUnits must be a bigint, received ${describeValue(value)}`,
      );
    }
    return new Money(value, requireCurrency(currency));
  }

  /**
   * Parsea un decimal exacto como "-10.25".
   * Rechaza espacios, prefijos de signo, ceros a la izquierda, exponentes, separadores y cualquier
   * cantidad de decimales mayor que la escala de la moneda, aunque esos decimales sean ceros.
   */
  static fromDecimal(text: string, currency: Currency): Money {
    const target = requireCurrency(currency);
    if (typeof text !== "string" || !DECIMAL_PATTERN.test(text)) {
      throw MoneyError.invalidMoney(
        `decimal ${describeValue(text)} must match ${DECIMAL_PATTERN.source}`,
      );
    }

    const { negative, integerPart, fractionPart } = splitDecimalLiteral(text);
    if (fractionPart.length > target.scale) {
      throw MoneyError.invalidMoney(
        `decimal ${describeValue(text)} has more than ${target.scale} decimal places`,
      );
    }

    const scale = target.scale;
    const magnitude = BigInt(`${integerPart}${fractionPart.padEnd(scale, "0")}`);
    return new Money(negative ? -magnitude : magnitude, target);
  }

  static fromJSON(value: unknown): Money {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw MoneyError.invalidMoney(`expected an object, received ${describeValue(value)}`);
    }
    if (!("minorUnits" in value) || !("currency" in value)) {
      throw MoneyError.invalidMoney(
        `expected "minorUnits" and "currency", received ${describeValue(value)}`,
      );
    }

    const minorUnits = value.minorUnits;
    if (typeof minorUnits !== "string" || !CANONICAL_MINOR_UNITS_PATTERN.test(minorUnits)) {
      throw MoneyError.invalidMoney(
        `minorUnits ${describeValue(minorUnits)} must be a canonical integer string`,
      );
    }

    return new Money(BigInt(minorUnits), Currency.fromJSON(value.currency));
  }

  get minorUnits(): bigint {
    return this.#minorUnits;
  }

  get currency(): Currency {
    return this.#currency;
  }

  add(other: Money): Money {
    return new Money(this.#minorUnits + this.#compatibleMinorUnits(other), this.#currency);
  }

  subtract(other: Money): Money {
    return new Money(this.#minorUnits - this.#compatibleMinorUnits(other), this.#currency);
  }

  /**
   * Multiplica por un factor decimal exacto y redondea el producto exacto una sola vez, al final.
   * El resultado conserva la moneda y la escala del receptor: un factor no tiene moneda propia.
   */
  multiply(factor: Decimal, mode?: RoundingMode): Money {
    if (!(factor instanceof Decimal)) {
      throw MoneyError.invalidMoney(`expected a Decimal, received ${describeValue(factor)}`);
    }

    const rounded = roundQuotient(
      this.#minorUnits * factor.coefficient,
      10n ** BigInt(factor.scale),
      requireRoundingMode(mode),
    );

    return new Money(rounded, this.#currency);
  }

  /**
   * Divide por un divisor entero y redondea el cociente exacto una sola vez, al final.
   * Dividir entre importes no es un importe: el divisor es un entero, no un Money.
   */
  divide(divisor: bigint, mode?: RoundingMode): Money {
    if (typeof divisor !== "bigint") {
      throw MoneyError.invalidMoney(`divisor must be a bigint, received ${describeValue(divisor)}`);
    }
    if (divisor === 0n) {
      throw MoneyError.divisionByZero("a divisor cannot be zero");
    }

    // El helper de redondeo trabaja con denominador positivo; un divisor negativo solo invierte el signo.
    const negative = divisor < 0n;
    const rounded = roundQuotient(
      negative ? -this.#minorUnits : this.#minorUnits,
      negative ? -divisor : divisor,
      requireRoundingMode(mode),
    );

    return new Money(rounded, this.#currency);
  }

  /**
   * Reparte el importe en partes iguales o por pesos positivos; las partes siempre suman el total.
   * Las unidades menores sobrantes van a los mayores residuos con empate por orden de entrada, así
   * que el reparto no tiene modo de redondeo: la regla del resto es la regla.
   */
  allocate(parts: number | readonly bigint[]): readonly Money[] {
    const weights = requireWeights(parts);
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0n);

    const quotients: bigint[] = [];
    const remainders: bigint[] = [];
    for (const weight of weights) {
      const exact = this.#minorUnits * weight;
      const quotient = exact / totalWeight;
      const remainder = exact - quotient * totalWeight;

      quotients.push(quotient);
      remainders.push(remainder < 0n ? -remainder : remainder);
    }

    const truncated = quotients.reduce((sum, quotient) => sum + quotient, 0n);
    const delta = this.#minorUnits - truncated;
    const step = delta > 0n ? 1n : -1n;

    // |delta| siempre es menor que la cantidad de partes, así que el orden no se agota antes.
    const boosted = new Set<number>();
    let pending = delta < 0n ? -delta : delta;
    for (const entry of orderByRemainder(remainders)) {
      if (pending === 0n) break;
      boosted.add(entry.index);
      pending -= 1n;
    }

    const allocated = quotients.map(
      (quotient, index) =>
        new Money(boosted.has(index) ? quotient + step : quotient, this.#currency),
    );

    const allocatedTotal = allocated.reduce((sum, part) => sum + part.minorUnits, 0n);
    if (allocatedTotal !== this.#minorUnits) {
      throw new Error("Invariant violated: an allocation must add up to the total.");
    }

    return allocated;
  }

  compare(other: Money): -1 | 0 | 1 {
    const right = this.#compatibleMinorUnits(other);
    if (this.#minorUnits < right) return -1;
    if (this.#minorUnits > right) return 1;
    return 0;
  }

  equals(other: Money): boolean {
    return (
      other instanceof Money &&
      this.#currency.equals(other.#currency) &&
      this.#minorUnits === other.#minorUnits
    );
  }

  /** Cadena decimal canónica con exactamente `currency.scale` decimales. */
  toDecimal(): string {
    return formatScaledDecimal(this.#minorUnits, this.#currency.scale);
  }

  toJSON(): MoneyJSON {
    return { minorUnits: this.#minorUnits.toString(), currency: this.#currency.toJSON() };
  }

  #compatibleMinorUnits(other: Money): bigint {
    if (!(other instanceof Money)) {
      throw MoneyError.invalidMoney(`expected a Money operand, received ${describeValue(other)}`);
    }
    if (!this.#currency.equals(other.#currency)) {
      const left = `${this.#currency.code}/${this.#currency.scale}`;
      const right = `${other.#currency.code}/${other.#currency.scale}`;
      throw MoneyError.currencyMismatch(`${left} cannot operate with ${right}`);
    }
    return other.#minorUnits;
  }
}

function requireCurrency(value: unknown): Currency {
  if (!(value instanceof Currency)) {
    throw MoneyError.invalidMoney(`expected a Currency, received ${describeValue(value)}`);
  }
  return value;
}

function requireWeights(parts: number | readonly bigint[]): readonly bigint[] {
  if (typeof parts === "number") {
    if (!Number.isSafeInteger(parts) || parts < 1) {
      throw MoneyError.invalidMoney(
        `part count ${describeValue(parts)} must be a positive safe integer`,
      );
    }
    return Array.from({ length: parts }, () => 1n);
  }

  if (!Array.isArray(parts) || parts.length === 0) {
    throw MoneyError.invalidMoney(
      `parts ${describeValue(parts)} must be a positive count or a non-empty list of weights`,
    );
  }

  for (const weight of parts) {
    if (typeof weight !== "bigint" || weight <= 0n) {
      throw MoneyError.invalidMoney(`weight ${describeValue(weight)} must be a positive bigint`);
    }
  }

  return parts;
}

/** Índices de las partes por residuo descendente, con empate por el orden original. */
function orderByRemainder(
  remainders: readonly bigint[],
): readonly { readonly remainder: bigint; readonly index: number }[] {
  return remainders
    .map((remainder, index) => ({ remainder, index }))
    .toSorted((left, right) => {
      if (left.remainder === right.remainder) return left.index - right.index;
      return left.remainder > right.remainder ? -1 : 1;
    });
}
