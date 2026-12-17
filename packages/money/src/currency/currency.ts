import { describeValue } from "../shared/index.js";
import { MoneyError } from "../errors/index.js";
import type { CurrencyJSON } from "./currency-dto.js";
import { CurrencyRules } from "./rules.js";

/**
 * Moneda inmutable identificada por un código de tres letras y una escala.
 * Un código ISO 4217 con unidad menor decimal fija su escala: la oficial, que el llamador no elige.
 * Cualquier otro código bien formado es moneda propia y el llamador define su escala.
 */
export class Currency {
  readonly #code: string;
  readonly #scale: number;

  private constructor(code: string, scale: number) {
    this.#code = code;
    this.#scale = scale;
    Object.freeze(this);
  }

  static create(code: string, scale: number): Currency {
    const validatedCode = CurrencyRules.code(code);

    return new Currency(validatedCode, CurrencyRules.scale(scale, validatedCode));
  }

  static fromJSON(value: unknown): Currency {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw MoneyError.invalidCurrency(`expected an object, received ${describeValue(value)}`);
    }
    if (!("code" in value) || !("scale" in value)) {
      throw MoneyError.invalidCurrency(
        `expected "code" and "scale", received ${describeValue(value)}`,
      );
    }

    const code = CurrencyRules.code(value.code);

    return new Currency(code, CurrencyRules.scale(value.scale, code));
  }

  get code(): string {
    return this.#code;
  }

  get scale(): number {
    return this.#scale;
  }

  equals(other: Currency): boolean {
    return other instanceof Currency && this.#code === other.#code && this.#scale === other.#scale;
  }

  toJSON(): CurrencyJSON {
    return { code: this.#code, scale: this.#scale };
  }
}
