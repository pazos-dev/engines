import { Decimal } from "@pazos-dev/money";
import { QuantityError } from "../errors/index.js";

const ZERO = Decimal.fromDecimal("0");
const ONE = Decimal.fromDecimal("1");

/**
 * Cantidad exacta y estrictamente positiva de cobertura o de reclamo.
 * Nunca usa number flotante; la comparacion y el serializado salen del Decimal del kernel.
 */
export class Quantity {
  readonly #decimal: Decimal;

  private constructor(decimal: Decimal) {
    this.#decimal = decimal;
    Object.freeze(this);
  }

  static fromDecimal(text: string): Quantity {
    if (typeof text !== "string") {
      throw QuantityError.invalid();
    }

    let decimal: Decimal;
    try {
      decimal = Decimal.fromDecimal(text);
    } catch (error) {
      throw QuantityError.invalid("quantity must be a valid exact decimal literal", {
        cause: error,
      });
    }

    return Quantity.fromValue(decimal);
  }

  static fromValue(value: Decimal): Quantity {
    if (!(value instanceof Decimal)) {
      throw QuantityError.invalid();
    }
    if (value.compare(ZERO) <= 0) {
      throw QuantityError.notPositive();
    }
    return new Quantity(value);
  }

  static one(): Quantity {
    return new Quantity(ONE);
  }

  get isOne(): boolean {
    return this.#decimal.compare(ONE) === 0;
  }

  toDecimal(): string {
    return this.#decimal.toDecimal();
  }

  equals(other: Quantity): boolean {
    return other instanceof Quantity && this.#decimal.compare(other.#decimal) === 0;
  }

  compare(other: Quantity): -1 | 0 | 1 {
    if (!(other instanceof Quantity)) {
      throw QuantityError.invalid("expected a Quantity operand");
    }
    return this.#decimal.compare(other.#decimal);
  }

  toString(): string {
    return this.toDecimal();
  }

  toJSON(): string {
    return this.toDecimal();
  }
}
