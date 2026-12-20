import { describeValue } from "./describe-value.js";
import { PriceEntryError } from "./errors.js";
import { instantMs } from "./instant.js";
import { SellableId } from "./sellable-id.js";
import { Money } from "@pazos-dev/money";
import type { Currency } from "@pazos-dev/money";

export type PriceOrigin = "list" | "manual";

export interface PriceEntryProps {
  readonly id: string;
  readonly listId: string;
  readonly sellableId: SellableId;
  readonly amount: Money;
  readonly validFrom: Date;
  readonly validTo?: Date | null | undefined;
  readonly origin: PriceOrigin;
  readonly supersedesId?: string | null | undefined;
}

const ORIGINS: readonly PriceOrigin[] = ["list", "manual"];

/**
 * Entrada de precio append-only con vigencia semiabierta [validFrom, validTo) en instantes UTC.
 * El importe y demas campos no cambian; `close` fija `validTo` una sola vez sobre una abierta.
 */
export class PriceEntry {
  readonly #id: string;
  readonly #listId: string;
  readonly #sellableId: SellableId;
  readonly #amount: Money;
  readonly #validFromMs: number;
  readonly #validToMs: number | undefined;
  readonly #origin: PriceOrigin;
  readonly #supersedesId: string | undefined;

  private constructor(
    id: string,
    listId: string,
    sellableId: SellableId,
    amount: Money,
    validFromMs: number,
    validToMs: number | undefined,
    origin: PriceOrigin,
    supersedesId: string | undefined,
  ) {
    this.#id = id;
    this.#listId = listId;
    this.#sellableId = sellableId;
    this.#amount = amount;
    this.#validFromMs = validFromMs;
    this.#validToMs = validToMs;
    this.#origin = origin;
    this.#supersedesId = supersedesId;
    Object.freeze(this);
  }

  static create(props: PriceEntryProps): PriceEntry {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw PriceEntryError.invalid(
        `price entry props must be an object, received ${describeValue(props)}`,
      );
    }

    const id = requireEntryId(props.id, "id");
    const validFromMs = requireInstant(props.validFrom, "validFrom");
    const validToMs = optionalInstant(props.validTo, "validTo");
    if (validToMs !== undefined && validToMs <= validFromMs) {
      throw PriceEntryError.invalidValidityWindow(
        `price entry validTo must be strictly after validFrom, received ${describeValue(props.validTo)}`,
      );
    }

    return new PriceEntry(
      id,
      requireEntryId(props.listId, "listId"),
      requireSellableId(props.sellableId),
      requireAmount(props.amount),
      validFromMs,
      validToMs,
      requireOrigin(props.origin),
      requireSupersedesId(props.supersedesId, id),
    );
  }

  get id(): string {
    return this.#id;
  }

  get listId(): string {
    return this.#listId;
  }

  get sellableId(): SellableId {
    return this.#sellableId;
  }

  get amount(): Money {
    return this.#amount;
  }

  get currency(): Currency {
    return this.#amount.currency;
  }

  get validFrom(): Date {
    return new Date(this.#validFromMs);
  }

  get validTo(): Date | undefined {
    return this.#validToMs === undefined ? undefined : new Date(this.#validToMs);
  }

  get origin(): PriceOrigin {
    return this.#origin;
  }

  get supersedesId(): string | undefined {
    return this.#supersedesId;
  }

  get isOpen(): boolean {
    return this.#validToMs === undefined;
  }

  close(at: Date): PriceEntry {
    if (this.#validToMs !== undefined) throw PriceEntryError.alreadyClosed(this.#id);
    const atMs = requireInstant(at, "validTo");
    if (atMs <= this.#validFromMs) {
      throw PriceEntryError.invalidValidityWindow(
        `price entry validTo must be strictly after validFrom, received ${describeValue(at)}`,
      );
    }
    return new PriceEntry(
      this.#id,
      this.#listId,
      this.#sellableId,
      this.#amount,
      this.#validFromMs,
      atMs,
      this.#origin,
      this.#supersedesId,
    );
  }
}

/** Verifica que la entrada nueva apunte a una anterior de la misma lista, sellable y moneda. */
export function assertEntrySupersedes(entry: PriceEntry, superseded: PriceEntry): void {
  const compatible =
    entry.supersedesId !== undefined &&
    entry.supersedesId === superseded.id &&
    entry.listId === superseded.listId &&
    entry.sellableId.equals(superseded.sellableId) &&
    entry.currency.equals(superseded.currency);

  if (!compatible) {
    throw PriceEntryError.invalidSupersedes(
      `price entry ${entry.id} cannot supersede ${superseded.id}: supersedesId must reference the same list, sellable and currency`,
    );
  }
}

function requireEntryId(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value) {
    throw PriceEntryError.invalid(
      `price entry ${field} must be a non-empty string without surrounding whitespace, received ${describeValue(value)}`,
    );
  }
  return value;
}

function requireSellableId(value: unknown): SellableId {
  if (!(value instanceof SellableId)) {
    throw PriceEntryError.invalid(
      `price entry sellableId must be a SellableId, received ${describeValue(value)}`,
    );
  }
  return value;
}

function requireAmount(value: unknown): Money {
  if (!(value instanceof Money)) {
    throw PriceEntryError.invalid(
      `price entry amount must be a Money, received ${describeValue(value)}`,
    );
  }
  if (value.minorUnits < 0n) {
    throw PriceEntryError.negativePrice(
      `price amount cannot be negative, received ${value.toDecimal()} ${value.currency.code}`,
    );
  }
  return value;
}

function requireInstant(value: unknown, field: string): number {
  const ms = instantMs(value);
  if (ms === null) {
    throw PriceEntryError.invalidValidityWindow(
      `price entry ${field} must be a valid UTC instant, received ${describeValue(value)}`,
    );
  }
  return ms;
}

function optionalInstant(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  return requireInstant(value, field);
}

function requireOrigin(value: unknown): PriceOrigin {
  if (typeof value !== "string" || !ORIGINS.includes(value as PriceOrigin)) {
    throw PriceEntryError.invalid(
      `price entry origin must be list or manual, received ${describeValue(value)}`,
    );
  }
  return value as PriceOrigin;
}

function requireSupersedesId(value: unknown, ownId: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value) {
    throw PriceEntryError.invalidSupersedes(
      `price entry supersedesId must be a non-empty string without surrounding whitespace, received ${describeValue(value)}`,
    );
  }
  if (value === ownId) {
    throw PriceEntryError.invalidSupersedes(`price entry ${ownId} cannot supersede itself`);
  }
  return value;
}
