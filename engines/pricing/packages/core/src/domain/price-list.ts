import { describeValue } from "./describe-value.js";
import { PriceListError } from "./errors.js";

export interface PriceListProps {
  readonly id: string;
  readonly name: string;
  readonly active?: boolean | undefined;
}

/** Lista comercial inmutable: renombrar o activar devuelve una lista nueva sin tocar los precios. */
export class PriceList {
  readonly #id: string;
  readonly #name: string;
  readonly #active: boolean;

  private constructor(id: string, name: string, active: boolean) {
    this.#id = id;
    this.#name = name;
    this.#active = active;
    Object.freeze(this);
  }

  static create(props: PriceListProps): PriceList {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw PriceListError.invalid(
        `price list props must be an object, received ${describeValue(props)}`,
      );
    }
    return new PriceList(
      requireId(props.id),
      requireName(props.name),
      props.active === undefined ? true : requireActive(props.active),
    );
  }

  get id(): string {
    return this.#id;
  }

  get name(): string {
    return this.#name;
  }

  get active(): boolean {
    return this.#active;
  }

  rename(name: string): PriceList {
    return new PriceList(this.#id, requireName(name), this.#active);
  }

  activate(): PriceList {
    return new PriceList(this.#id, this.#name, true);
  }

  deactivate(): PriceList {
    return new PriceList(this.#id, this.#name, false);
  }

  assertActive(): void {
    if (!this.#active) throw PriceListError.inactive(this.#id);
  }
}

function requireId(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value) {
    throw PriceListError.invalid(
      `price list id must be a non-empty string without surrounding whitespace, received ${describeValue(value)}`,
    );
  }
  return value;
}

function requireName(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw PriceListError.invalid(
      `price list name must be a non-empty string, received ${describeValue(value)}`,
    );
  }
  return value.trim();
}

function requireActive(value: unknown): boolean {
  if (typeof value !== "boolean") {
    throw PriceListError.invalid(
      `price list active must be a boolean, received ${describeValue(value)}`,
    );
  }
  return value;
}
