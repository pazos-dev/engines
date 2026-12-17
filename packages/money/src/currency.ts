import { describeValue } from "./describe-value.js";
import { isoHasNoMinorUnit, isoScaleOf } from "./currency-catalog.js";
import type { CurrencyJSON } from "./dto/currency-dto.js";
import { MoneyError } from "./money-errors.js";

const CODE_PATTERN = /^[A-Z]{3}$/;
const MIN_SCALE = 0;
const MAX_SCALE = 6;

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
    const validatedCode = validateCode(code);

    return new Currency(validatedCode, validateScale(scale, validatedCode));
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

    const code = validateCode(value.code);

    return new Currency(code, validateScale(value.scale, code));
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

function validateCode(code: unknown): string {
  if (typeof code !== "string" || !CODE_PATTERN.test(code)) {
    throw MoneyError.invalidCurrency(
      `code ${describeValue(code)} must be three uppercase letters A-Z`,
    );
  }
  return code;
}

function validateScale(scale: unknown, code: string): number {
  if (
    typeof scale !== "number" ||
    !Number.isInteger(scale) ||
    scale < MIN_SCALE ||
    scale > MAX_SCALE
  ) {
    throw MoneyError.invalidCurrency(
      `scale ${describeValue(scale)} must be an integer between ${MIN_SCALE} and ${MAX_SCALE}`,
    );
  }

  // Un código ISO sin unidad menor decimal no tiene régimen de moneda propia: el kernel no puede
  // representar una moneda que no tiene unidad menor.
  if (isoHasNoMinorUnit(code)) {
    throw MoneyError.invalidCurrency(
      `code ${describeValue(code)} is an ISO 4217 currency without a decimal minor unit`,
    );
  }

  const official = isoScaleOf(code);
  if (official !== undefined && scale !== official) {
    throw MoneyError.invalidCurrency(
      `scale ${scale} does not match ISO 4217 scale ${official} for code ${describeValue(code)}`,
    );
  }

  return scale;
}
