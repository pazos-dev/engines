import { describeValue } from "./describe-value.js";
import { SellableIdError } from "./errors.js";

/** Identificador opaco de una unidad vendible, emitido por el host. */
export class SellableId {
  readonly #value: string;

  private constructor(value: string) {
    this.#value = value;
    Object.freeze(this);
  }

  static from(value: unknown): SellableId {
    if (typeof value !== "string" || value.length === 0 || value.trim() !== value) {
      throw SellableIdError.invalid(
        `sellable id must be a non-empty string without surrounding whitespace, received ${describeValue(value)}`,
      );
    }
    return new SellableId(value);
  }

  get value(): string {
    return this.#value;
  }

  equals(other: SellableId): boolean {
    return other instanceof SellableId && other.#value === this.#value;
  }

  toJSON(): string {
    return this.#value;
  }
}
