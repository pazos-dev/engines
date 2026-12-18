import { Money as KernelMoney } from "@pazos-dev/money";
import type { Currency, RoundingMode } from "@pazos-dev/money";
import { describeValue } from "../describe-value.js";
import type { MoneyJSON } from "./dto/money-dto.js";
import { kernelDecimalOf, MoneyFactor } from "./factor.js";
import { MoneyError } from "./money-errors.js";

/**
 * Importe inmutable expresado en unidades menores de su Currency.
 * Exacto por construcción: sin float, sin redondeo implícito y sin conversión de moneda.
 * Adaptador fino sobre `Money` de `@pazos-dev/money`: conserva la API pública de Contabilidad con
 * `MoneyFactor` como factor y delega la aritmética y la validación en el kernel.
 */
export class Money {
  readonly #inner: KernelMoney;

  private constructor(inner: KernelMoney) {
    this.#inner = inner;
    Object.freeze(this);
  }

  static fromMinorUnits(value: bigint, currency: Currency): Money {
    return new Money(KernelMoney.fromMinorUnits(value, currency));
  }

  /**
   * Parsea un decimal exacto como "-10.25".
   * Rechaza espacios, prefijos de signo, ceros a la izquierda, exponentes, separadores y cualquier
   * cantidad de decimales mayor que la escala de la moneda, aunque esos decimales sean ceros.
   */
  static fromDecimal(text: string, currency: Currency): Money {
    return new Money(KernelMoney.fromDecimal(text, currency));
  }

  static fromJSON(value: unknown): Money {
    return new Money(KernelMoney.fromJSON(value));
  }

  get minorUnits(): bigint {
    return this.#inner.minorUnits;
  }

  get currency(): Currency {
    return this.#inner.currency;
  }

  add(other: Money): Money {
    return new Money(this.#inner.add(this.#operand(other)));
  }

  subtract(other: Money): Money {
    return new Money(this.#inner.subtract(this.#operand(other)));
  }

  /**
   * Multiplica por un factor decimal exacto y redondea el producto exacto una sola vez, al final.
   * El resultado conserva la moneda y la escala del receptor: un factor no tiene moneda propia y
   * esta operación no convierte entre monedas.
   */
  multiply(factor: MoneyFactor, mode?: RoundingMode): Money {
    if (!(factor instanceof MoneyFactor)) {
      throw MoneyError.invalidMoney(`expected a MoneyFactor, received ${describeValue(factor)}`);
    }
    return new Money(this.#inner.multiply(kernelDecimalOf(factor), mode));
  }

  /**
   * Divide por un divisor entero y redondea el cociente exacto una sola vez, al final.
   * Dividir entre importes no es un importe: el divisor es un entero, no un Money.
   */
  divide(divisor: bigint, mode?: RoundingMode): Money {
    return new Money(this.#inner.divide(divisor, mode));
  }

  /**
   * Reparte el importe en partes iguales o por pesos positivos; las partes siempre suman el total.
   * Las unidades menores sobrantes van a los mayores residuos con empate por orden de entrada, así
   * que el reparto no tiene modo de redondeo: la regla del resto es la regla.
   * Admite hasta 10 000 partes o pesos por reparto; una entrada mayor es INVALID_MONEY.
   */
  allocate(parts: number | readonly bigint[]): readonly Money[] {
    return this.#inner.allocate(parts).map((part) => new Money(part));
  }

  compare(other: Money): -1 | 0 | 1 {
    return this.#inner.compare(this.#operand(other));
  }

  equals(other: Money): boolean {
    return other instanceof Money && this.#inner.equals(other.#inner);
  }

  /** Cadena decimal canónica con exactamente `currency.scale` decimales. */
  toDecimal(): string {
    return this.#inner.toDecimal();
  }

  toJSON(): MoneyJSON {
    return this.#inner.toJSON();
  }

  #operand(other: Money): KernelMoney {
    if (!(other instanceof Money)) {
      throw MoneyError.invalidMoney(`expected a Money operand, received ${describeValue(other)}`);
    }
    return other.#inner;
  }
}
