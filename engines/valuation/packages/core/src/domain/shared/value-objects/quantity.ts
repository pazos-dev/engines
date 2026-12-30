import { Decimal } from "@pazos-dev/money";
import { QuantityError } from "../errors/index.js";

const ZERO = Decimal.fromDecimal("0");

/**
 * Cantidad exacta y estrictamente positiva de articulos o movimientos.
 * Nunca usa number flotante; el valor y el serializado salen del Decimal del kernel.
 */
export class Quantity {
  readonly value: Decimal;

  private constructor(decimal: Decimal) {
    this.value = decimal;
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

  compare(other: Quantity): -1 | 0 | 1 {
    if (!(other instanceof Quantity)) {
      throw QuantityError.invalid("expected a Quantity operand");
    }
    return this.value.compare(other.value);
  }

  toDecimal(): string {
    return this.value.toDecimal();
  }

  equals(other: Quantity): boolean {
    return other instanceof Quantity && this.value.compare(other.value) === 0;
  }

  toJSON(): string {
    return this.toDecimal();
  }
}
