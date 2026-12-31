import { CostTransferRecordIdError } from "../errors/index.js";
import { TextRules } from "../rules/text.js";

/** Identificador opaco de un registro de transferencia de costo; no se interpreta ni normaliza. */
export class CostTransferRecordId {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
    Object.freeze(this);
  }

  static from(value: unknown): CostTransferRecordId {
    if (!TextRules.isNonEmptyText(value)) {
      throw CostTransferRecordIdError.invalid();
    }
    return new CostTransferRecordId(value);
  }

  equals(other: CostTransferRecordId): boolean {
    return other instanceof CostTransferRecordId && other.value === this.value;
  }

  toJSON(): string {
    return this.value;
  }
}
