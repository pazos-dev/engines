import { ISO_3166_1_ALPHA2 } from "./country-codes.js";
import { describeValue } from "./describe-value.js";
import { PartyError } from "./errors.js";

export interface FiscalAddressJSON {
  readonly line1: string;
  readonly line2?: string;
  readonly city: string;
  readonly region?: string;
  readonly postalCode?: string;
  readonly country: string;
  readonly isPrimary: boolean;
}

/** Domicilio fiscal inmutable; el pais es un codigo ISO 3166-1 alpha-2 en mayusculas. */
export class FiscalAddress {
  readonly #line1: string;
  readonly #line2: string | undefined;
  readonly #city: string;
  readonly #region: string | undefined;
  readonly #postalCode: string | undefined;
  readonly #country: string;
  readonly #isPrimary: boolean;

  private constructor(
    line1: string,
    line2: string | undefined,
    city: string,
    region: string | undefined,
    postalCode: string | undefined,
    country: string,
    isPrimary: boolean,
  ) {
    this.#line1 = line1;
    this.#line2 = line2;
    this.#city = city;
    this.#region = region;
    this.#postalCode = postalCode;
    this.#country = country;
    this.#isPrimary = isPrimary;
    Object.freeze(this);
  }

  static create(input: unknown): FiscalAddress {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      throw PartyError.invalidAddress(
        `fiscal address must be an object, received ${describeValue(input)}`,
      );
    }
    const source = input as Record<string, unknown>;

    return new FiscalAddress(
      requiredText(source, "line1"),
      optionalText(source, "line2"),
      requiredText(source, "city"),
      optionalText(source, "region"),
      optionalText(source, "postalCode"),
      countryCode(source),
      primaryFlag(source),
    );
  }

  static fromJSON(value: unknown): FiscalAddress {
    return FiscalAddress.create(value);
  }

  get line1(): string {
    return this.#line1;
  }

  get line2(): string | undefined {
    return this.#line2;
  }

  get city(): string {
    return this.#city;
  }

  get region(): string | undefined {
    return this.#region;
  }

  get postalCode(): string | undefined {
    return this.#postalCode;
  }

  get country(): string {
    return this.#country;
  }

  get isPrimary(): boolean {
    return this.#isPrimary;
  }

  equals(other: FiscalAddress): boolean {
    return (
      other instanceof FiscalAddress &&
      other.#line1 === this.#line1 &&
      other.#line2 === this.#line2 &&
      other.#city === this.#city &&
      other.#region === this.#region &&
      other.#postalCode === this.#postalCode &&
      other.#country === this.#country &&
      other.#isPrimary === this.#isPrimary
    );
  }

  toJSON(): FiscalAddressJSON {
    return Object.freeze({
      line1: this.#line1,
      ...(this.#line2 !== undefined ? { line2: this.#line2 } : {}),
      city: this.#city,
      ...(this.#region !== undefined ? { region: this.#region } : {}),
      ...(this.#postalCode !== undefined ? { postalCode: this.#postalCode } : {}),
      country: this.#country,
      isPrimary: this.#isPrimary,
    });
  }
}

function requiredText(source: Record<string, unknown>, field: string): string {
  const value = source[field];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw PartyError.invalidAddress(
      `${field} must be a non-empty string, received ${describeValue(value)}`,
    );
  }
  return value.trim();
}

function optionalText(source: Record<string, unknown>, field: string): string | undefined {
  const value = source[field];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim().length === 0) {
    throw PartyError.invalidAddress(
      `${field} must be a non-empty string when present, received ${describeValue(value)}`,
    );
  }
  return value.trim();
}

function countryCode(source: Record<string, unknown>): string {
  const raw = source.country;
  const country = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  if (!ISO_3166_1_ALPHA2.has(country)) {
    throw PartyError.invalidAddress(
      `country must be an assigned ISO 3166-1 alpha-2 code, received ${describeValue(raw)}`,
    );
  }
  return country;
}

function primaryFlag(source: Record<string, unknown>): boolean {
  const value = source.isPrimary;
  if (typeof value !== "boolean") {
    throw PartyError.invalidAddress(
      `isPrimary must be a boolean, received ${describeValue(value)}`,
    );
  }
  return value;
}
