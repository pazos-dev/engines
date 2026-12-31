import { CostOutflowRecordIdError } from "../errors/index.js";
import { TextRules } from "../rules/text.js";

/** Identificador opaco de un registro de salida de costo distinta de venta; no se interpreta. */
export class CostOutflowRecordId {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
    Object.freeze(this);
  }

  static from(value: unknown): CostOutflowRecordId {
    if (!TextRules.isNonEmptyText(value)) {
      throw CostOutflowRecordIdError.invalid();
    }
    return new CostOutflowRecordId(value);
  }

  equals(other: CostOutflowRecordId): boolean {
    return other instanceof CostOutflowRecordId && other.value === this.value;
  }

  toJSON(): string {
    return this.value;
  }
}
