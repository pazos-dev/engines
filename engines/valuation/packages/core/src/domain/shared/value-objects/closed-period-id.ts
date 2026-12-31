import { ClosedPeriodIdError } from "../errors/index.js";
import { TextRules } from "../rules/text.js";

/** Identificador opaco de un periodo cerrado; no se interpreta ni normaliza. */
export class ClosedPeriodId {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
    Object.freeze(this);
  }

  static from(value: unknown): ClosedPeriodId {
    if (!TextRules.isNonEmptyText(value)) {
      throw ClosedPeriodIdError.invalid();
    }
    return new ClosedPeriodId(value);
  }

  equals(other: ClosedPeriodId): boolean {
    return other instanceof ClosedPeriodId && other.value === this.value;
  }

  toJSON(): string {
    return this.value;
  }
}
