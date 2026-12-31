import { Decimal } from "@pazos-dev/money";
import { UnitCostError } from "../errors/index.js";

const ZERO = Decimal.fromDecimal("0");

/** Costo unitario exacto y no negativo; nunca un number flotante. */
export class UnitCost {
  readonly value: Decimal;

  private constructor(decimal: Decimal) {
    this.value = decimal;
    Object.freeze(this);
  }

  static fromDecimal(text: string): UnitCost {
    if (typeof text !== "string") {
      throw UnitCostError.invalid();
    }

    let decimal: Decimal;
    try {
      decimal = Decimal.fromDecimal(text);
    } catch (error) {
      throw UnitCostError.invalid("unit cost must be a valid exact decimal literal", {
        cause: error,
      });
    }

    return UnitCost.fromValue(decimal);
  }

  static fromValue(value: Decimal): UnitCost {
    if (!(value instanceof Decimal)) {
      throw UnitCostError.invalid();
    }
    if (value.compare(ZERO) < 0) {
      throw UnitCostError.negative();
    }
    return new UnitCost(value);
  }

  compare(other: UnitCost): -1 | 0 | 1 {
    if (!(other instanceof UnitCost)) {
      throw UnitCostError.invalid("expected a UnitCost operand");
    }
    return this.value.compare(other.value);
  }

  toDecimal(): string {
    return this.value.toDecimal();
  }

  equals(other: UnitCost): boolean {
    return other instanceof UnitCost && this.value.compare(other.value) === 0;
  }

  toJSON(): string {
    return this.toDecimal();
  }
}
