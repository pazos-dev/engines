import { CounterpartyIdError } from "../errors/index.js";
import { TextRules } from "../rules/text.js";

/** Identificador opaco de un tercero de Party; no se interpreta ni normaliza. */
export class CounterpartyId {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
    Object.freeze(this);
  }

  static from(value: unknown): CounterpartyId {
    if (!TextRules.isNonEmptyText(value)) {
      throw CounterpartyIdError.invalid();
    }
    return new CounterpartyId(value);
  }

  equals(other: CounterpartyId): boolean {
    return other instanceof CounterpartyId && other.value === this.value;
  }

  toJSON(): string {
    return this.value;
  }
}
