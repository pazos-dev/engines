import { GrantIdError } from "../errors/index.js";
import { TextRules } from "../rules/text.js";

/** Identificador opaco de una garantia otorgada o recibida; no se interpreta ni normaliza. */
export class GrantId {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
    Object.freeze(this);
  }

  static from(value: unknown): GrantId {
    if (!TextRules.isNonEmptyText(value)) {
      throw GrantIdError.invalid();
    }
    return new GrantId(value);
  }

  equals(other: GrantId): boolean {
    return other instanceof GrantId && other.value === this.value;
  }

  toJSON(): string {
    return this.value;
  }
}
