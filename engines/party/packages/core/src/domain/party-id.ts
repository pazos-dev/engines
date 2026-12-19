import { describeValue } from "./describe-value.js";
import { PartyError } from "./errors.js";

/** Identificador opaco de un tercero, emitido por el host. */
export class PartyId {
  readonly #value: string;

  private constructor(value: string) {
    this.#value = value;
    Object.freeze(this);
  }

  static from(value: unknown): PartyId {
    if (typeof value !== "string" || value.length === 0 || value.trim() !== value) {
      throw PartyError.invalidId(
        `party id must be a non-empty string without surrounding whitespace, received ${describeValue(value)}`,
      );
    }
    return new PartyId(value);
  }

  get value(): string {
    return this.#value;
  }

  equals(other: PartyId): boolean {
    return other instanceof PartyId && other.#value === this.#value;
  }

  toJSON(): string {
    return this.#value;
  }
}
