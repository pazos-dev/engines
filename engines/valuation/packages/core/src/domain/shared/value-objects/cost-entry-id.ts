import { CostEntryIdError } from "../errors/index.js";
import { TextRules } from "../rules/text.js";

/** Identificador opaco de una entrada de costo; no se interpreta ni normaliza. */
export class CostEntryId {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
    Object.freeze(this);
  }

  static from(value: unknown): CostEntryId {
    if (!TextRules.isNonEmptyText(value)) {
      throw CostEntryIdError.invalid();
    }
    return new CostEntryId(value);
  }

  equals(other: CostEntryId): boolean {
    return other instanceof CostEntryId && other.value === this.value;
  }

  toJSON(): string {
    return this.value;
  }
}
