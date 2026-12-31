import { CostOfSaleRecordIdError } from "../errors/index.js";
import { TextRules } from "../rules/text.js";

/** Identificador opaco de un registro de costo de ventas; no se interpreta ni normaliza. */
export class CostOfSaleRecordId {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
    Object.freeze(this);
  }

  static from(value: unknown): CostOfSaleRecordId {
    if (!TextRules.isNonEmptyText(value)) {
      throw CostOfSaleRecordIdError.invalid();
    }
    return new CostOfSaleRecordId(value);
  }

  equals(other: CostOfSaleRecordId): boolean {
    return other instanceof CostOfSaleRecordId && other.value === this.value;
  }

  toJSON(): string {
    return this.value;
  }
}
