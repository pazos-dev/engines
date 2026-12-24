import { SellableIdError } from "../errors/index.js";
import { TextRules } from "../rules/text.js";

/** Identificador opaco de un sellable (producto, variante o servicio); no se interpreta. */
export class SellableId {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
    Object.freeze(this);
  }

  static from(value: unknown): SellableId {
    if (!TextRules.isNonEmptyText(value)) {
      throw SellableIdError.invalid();
    }
    return new SellableId(value);
  }

  equals(other: SellableId): boolean {
    return other instanceof SellableId && other.value === this.value;
  }

  toJSON(): string {
    return this.value;
  }
}
