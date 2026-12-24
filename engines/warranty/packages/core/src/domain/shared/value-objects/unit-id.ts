import { UnitIdError } from "../errors/index.js";
import { TextRules } from "../rules/text.js";

/** Identificador opaco de una unidad fisica; no se asume serial/IMEI ni se normaliza. */
export class UnitId {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
    Object.freeze(this);
  }

  static from(value: unknown): UnitId {
    if (!TextRules.isNonEmptyText(value)) {
      throw UnitIdError.invalid();
    }
    return new UnitId(value);
  }

  equals(other: UnitId): boolean {
    return other instanceof UnitId && other.value === this.value;
  }

  toJSON(): string {
    return this.value;
  }
}
