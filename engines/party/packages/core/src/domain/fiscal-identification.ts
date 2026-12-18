import { describeValue } from "./describe-value.js";
import { PartyError } from "./errors.js";

export type FiscalIdType = "RUT" | "CI";

export interface FiscalIdentificationJSON {
  readonly type: FiscalIdType;
  readonly value: string;
}

const RUT_LENGTH = 12;
const CI_LENGTH = 8;
const RUT_WEIGHTS = [4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] as const;
const CI_WEIGHTS = [2, 9, 8, 7, 6, 3, 4] as const;
const SEPARATORS = /[\s.-]/g;
const DIGITS = /^[0-9]+$/;

/**
 * Identificacion fiscal uruguaya (`RUT` o `CI`) normalizada y con digito verificador validado.
 *
 * La normalizacion quita puntos, guiones y espacios, exige solo digitos y completa con ceros a la
 * izquierda hasta la longitud del documento. Un valor sin digito verificador valido se rechaza.
 */
export class FiscalIdentification {
  readonly #type: FiscalIdType;
  readonly #value: string;

  private constructor(type: FiscalIdType, value: string) {
    this.#type = type;
    this.#value = value;
    Object.freeze(this);
  }

  static create(input: unknown): FiscalIdentification {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      throw PartyError.invalidFiscalId(
        `fiscal identification must be an object with type and value, received ${describeValue(input)}`,
      );
    }
    if (!("type" in input) || !("value" in input)) {
      throw PartyError.invalidFiscalId(
        `fiscal identification needs type and value, received ${describeValue(input)}`,
      );
    }

    const type = requireType(input.type);
    const rawValue = input.value;
    if (typeof rawValue !== "string") {
      throw PartyError.invalidFiscalId(
        `fiscal identification value must be a string, received ${describeValue(rawValue)}`,
      );
    }

    const digits = rawValue.replace(SEPARATORS, "");
    if (digits.length === 0 || !DIGITS.test(digits)) {
      throw PartyError.invalidFiscalId(
        `fiscal identification value ${describeValue(rawValue)} must contain only digits and separators`,
      );
    }

    const length = type === "RUT" ? RUT_LENGTH : CI_LENGTH;
    if (digits.length > length) {
      throw PartyError.invalidFiscalId(
        `${type} ${describeValue(rawValue)} has more than ${length} digits`,
      );
    }

    const value = digits.padStart(length, "0");
    if (/^0+$/.test(value)) {
      throw PartyError.invalidFiscalId(`${type} ${value} cannot be an all-zero document`);
    }
    const expected = type === "RUT" ? rutCheckDigit(value) : ciCheckDigit(value);
    if (expected === null) {
      throw PartyError.invalidFiscalId(`${type} ${value} has no valid check digit`);
    }
    if (Number(value.charAt(length - 1)) !== expected) {
      throw PartyError.invalidFiscalId(
        `${type} ${value} has an invalid check digit, expected ${expected}`,
      );
    }

    return new FiscalIdentification(type, value);
  }

  static fromJSON(value: unknown): FiscalIdentification {
    return FiscalIdentification.create(value);
  }

  get type(): FiscalIdType {
    return this.#type;
  }

  get value(): string {
    return this.#value;
  }

  equals(other: FiscalIdentification): boolean {
    return (
      other instanceof FiscalIdentification &&
      other.#type === this.#type &&
      other.#value === this.#value
    );
  }

  toJSON(): FiscalIdentificationJSON {
    return Object.freeze({ type: this.#type, value: this.#value });
  }
}

function requireType(value: unknown): FiscalIdType {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (normalized !== "RUT" && normalized !== "CI") {
    throw PartyError.invalidFiscalId(
      `fiscal identification type must be RUT or CI, received ${describeValue(value)}`,
    );
  }
  return normalized;
}

/** Modulo 11 con los pesos oficiales del RUT; el resto 10 no tiene digito verificador posible. */
function rutCheckDigit(value: string): number | null {
  let sum = 0;
  for (const [index, weight] of RUT_WEIGHTS.entries()) {
    sum += Number(value.charAt(index)) * weight;
  }

  const rest = 11 - (sum % 11);
  if (rest === 11) return 0;
  if (rest === 10) return null;
  return rest;
}

/** Modulo 10 de la cedula uruguaya: resto 0 da 0 y cualquier otro resto se resta de 10. */
function ciCheckDigit(value: string): number {
  let sum = 0;
  for (const [index, weight] of CI_WEIGHTS.entries()) {
    sum += Number(value.charAt(index)) * weight;
  }

  const rest = sum % 10;
  return rest === 0 ? 0 : 10 - rest;
}
