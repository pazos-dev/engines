import { ClaimIdError } from "../errors/index.js";
import { TextRules } from "../rules/text.js";

/** Identificador opaco de un reclamo de garantia; no se interpreta ni normaliza. */
export class ClaimId {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
    Object.freeze(this);
  }

  static from(value: unknown): ClaimId {
    if (!TextRules.isNonEmptyText(value)) {
      throw ClaimIdError.invalid();
    }
    return new ClaimId(value);
  }

  equals(other: ClaimId): boolean {
    return other instanceof ClaimId && other.value === this.value;
  }

  toJSON(): string {
    return this.value;
  }
}
