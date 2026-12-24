import { PolicyIdError } from "../errors/index.js";
import { TextRules } from "../rules/text.js";

/** Identificador opaco de una politica de garantia; no se interpreta ni normaliza. */
export class PolicyId {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
    Object.freeze(this);
  }

  static from(value: unknown): PolicyId {
    if (!TextRules.isNonEmptyText(value)) {
      throw PolicyIdError.invalid();
    }
    return new PolicyId(value);
  }

  equals(other: PolicyId): boolean {
    return other instanceof PolicyId && other.value === this.value;
  }

  toJSON(): string {
    return this.value;
  }
}
