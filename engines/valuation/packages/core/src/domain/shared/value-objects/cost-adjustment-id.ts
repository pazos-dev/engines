import { CostAdjustmentIdError } from "../errors/index.js";
import { TextRules } from "../rules/text.js";

/** Identificador opaco de un ajuste de costo; no se interpreta ni normaliza. */
export class CostAdjustmentId {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
    Object.freeze(this);
  }

  static from(value: unknown): CostAdjustmentId {
    if (!TextRules.isNonEmptyText(value)) {
      throw CostAdjustmentIdError.invalid();
    }
    return new CostAdjustmentId(value);
  }

  equals(other: CostAdjustmentId): boolean {
    return other instanceof CostAdjustmentId && other.value === this.value;
  }

  toJSON(): string {
    return this.value;
  }
}
