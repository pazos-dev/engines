import { describeValue, formatScaledDecimal, RoundingRules } from "../shared/index.js";
import type { RoundingMode } from "../shared/index.js";
import type { Currency } from "../currency/index.js";
import type { Decimal } from "../decimal/index.js";
import { MoneyError } from "../errors/index.js";
import type { MoneyJSON } from "./money-dto.js";
import { MoneyRules } from "./rules.js";

// TS borra `private constructor` en runtime: el token impide que JavaScript saltee las fábricas.
const MONEY_FACTORY = Symbol("Money");

/**
 * Importe inmutable expresado en unidades menores de su Currency.
 * Exacto por construcción: sin float, sin redondeo implícito y sin conversión de moneda.
 */
export class Money {
  readonly #minorUnits: bigint;
  readonly #currency: Currency;

  private constructor(minorUnits: bigint, currency: Currency, factory: symbol) {
    if (factory !== MONEY_FACTORY) {
      throw MoneyError.invalidMoney(
        "use Money.fromMinorUnits, Money.fromDecimal or Money.fromJSON",
      );
    }
    this.#minorUnits = minorUnits;
    this.#currency = currency;
    Object.freeze(this);
  }

  static fromMinorUnits(value: bigint, currency: Currency): Money {
    return new Money(MoneyRules.minorUnits(value), MoneyRules.currency(currency), MONEY_FACTORY);
  }

  /**
   * Parsea un decimal exacto como "-10.25".
   * Rechaza espacios, prefijos de signo, ceros a la izquierda, exponentes, separadores y cualquier
   * cantidad de decimales mayor que la escala de la moneda, aunque esos decimales sean ceros.
   */
  static fromDecimal(text: string, currency: Currency): Money {
    const target = MoneyRules.currency(currency);
    return new Money(MoneyRules.decimalMinorUnits(text, target), target, MONEY_FACTORY);
  }

  static fromJSON(value: unknown): Money {
    const parsed = MoneyRules.fromJSON(value);
    return new Money(parsed.minorUnits, parsed.currency, MONEY_FACTORY);
  }

  get minorUnits(): bigint {
    return this.#minorUnits;
  }

  get currency(): Currency {
    return this.#currency;
  }

  add(other: Money): Money {
    return new Money(
      this.#minorUnits + this.#compatibleMinorUnits(other),
      this.#currency,
      MONEY_FACTORY,
    );
  }

  subtract(other: Money): Money {
    return new Money(
      this.#minorUnits - this.#compatibleMinorUnits(other),
      this.#currency,
      MONEY_FACTORY,
    );
  }

  /**
   * Multiplica por un factor decimal exacto y redondea el producto exacto una sola vez, al final.
   * El resultado conserva la moneda y la escala del receptor: un factor no tiene moneda propia y
   * esta operación no convierte entre monedas.
   */
  multiply(factor: Decimal, mode?: RoundingMode): Money {
    const right = MoneyRules.factor(factor);
    const rounded = RoundingRules.quotient(
      this.#minorUnits * right.coefficient,
      10n ** BigInt(right.scale),
      RoundingRules.mode(mode),
    );

    return new Money(rounded, this.#currency, MONEY_FACTORY);
  }

  /**
   * Divide por un divisor entero y redondea el cociente exacto una sola vez, al final.
   * Dividir entre importes no es un importe: el divisor es un entero, no un Money.
   */
  divide(divisor: bigint, mode?: RoundingMode): Money {
    const right = MoneyRules.divisor(divisor);
    // El helper de redondeo trabaja con denominador positivo; un divisor negativo solo invierte el signo.
    const negative = right < 0n;
    const rounded = RoundingRules.quotient(
      negative ? -this.#minorUnits : this.#minorUnits,
      negative ? -right : right,
      RoundingRules.mode(mode),
    );

    return new Money(rounded, this.#currency, MONEY_FACTORY);
  }

  /**
   * Reparte el importe en partes iguales o por pesos positivos; las partes siempre suman el total.
   * Las unidades menores sobrantes van a los mayores residuos con empate por orden de entrada, así
   * que el reparto no tiene modo de redondeo: la regla del resto es la regla.
   * Admite hasta 10 000 partes o pesos por reparto; una entrada mayor es INVALID_MONEY.
   */
  allocate(parts: number | readonly bigint[]): readonly Money[] {
    const weights = MoneyRules.weights(parts);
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
        new Money(boosted.has(index) ? quotient + step : quotient, this.#currency, MONEY_FACTORY),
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
