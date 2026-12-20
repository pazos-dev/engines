import { describeValue } from "./describe-value.js";
import { OfferError } from "./errors.js";
import { instantMs } from "./instant.js";
import { SellableId } from "./sellable-id.js";
import { Money } from "@pazos-dev/money";
import type { Currency } from "@pazos-dev/money";

export interface OfferProps {
  readonly id: string;
  readonly sellableId: SellableId;
  readonly amount: Money;
  readonly validFrom: Date;
  readonly validTo?: Date | null | undefined;
  readonly supersedesId?: string | null | undefined;
}

/**
 * Oferta append-only independiente de las listas, con vigencia semiabierta [validFrom, validTo)
 * en instantes UTC. `close` fija `validTo` una sola vez sobre una oferta abierta.
 */
export class Offer {
  readonly #id: string;
  readonly #sellableId: SellableId;
  readonly #amount: Money;
  readonly #validFromMs: number;
  readonly #validToMs: number | undefined;
  readonly #supersedesId: string | undefined;

  private constructor(
    id: string,
    sellableId: SellableId,
    amount: Money,
    validFromMs: number,
    validToMs: number | undefined,
    supersedesId: string | undefined,
  ) {
    this.#id = id;
    this.#sellableId = sellableId;
    this.#amount = amount;
    this.#validFromMs = validFromMs;
    this.#validToMs = validToMs;
    this.#supersedesId = supersedesId;
    Object.freeze(this);
  }

  static create(props: OfferProps): Offer {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw OfferError.invalid(`offer props must be an object, received ${describeValue(props)}`);
    }

    const id = requireOfferId(props.id, "id");
    const validFromMs = requireInstant(props.validFrom, "validFrom");
    const validToMs = optionalInstant(props.validTo, "validTo");
    if (validToMs !== undefined && validToMs <= validFromMs) {
      throw OfferError.invalidValidityWindow(
        `offer validTo must be strictly after validFrom, received ${describeValue(props.validTo)}`,
      );
    }

    return new Offer(
      id,
      requireSellableId(props.sellableId),
      requireAmount(props.amount),
      validFromMs,
      validToMs,
      requireSupersedesId(props.supersedesId, id),
    );
  }

  get id(): string {
    return this.#id;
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

  get supersedesId(): string | undefined {
    return this.#supersedesId;
  }

  get isOpen(): boolean {
    return this.#validToMs === undefined;
  }

  close(at: Date): Offer {
    if (this.#validToMs !== undefined) throw OfferError.alreadyClosed(this.#id);
    const atMs = requireInstant(at, "validTo");
    if (atMs <= this.#validFromMs) {
      throw OfferError.invalidValidityWindow(
        `offer validTo must be strictly after validFrom, received ${describeValue(at)}`,
      );
    }
    return new Offer(
      this.#id,
      this.#sellableId,
      this.#amount,
      this.#validFromMs,
      atMs,
      this.#supersedesId,
    );
  }
}

/** Verifica que la oferta nueva apunte a una anterior del mismo sellable y moneda. */
export function assertOfferSupersedes(offer: Offer, superseded: Offer): void {
  const compatible =
    offer.supersedesId !== undefined &&
    offer.supersedesId === superseded.id &&
    offer.sellableId.equals(superseded.sellableId) &&
    offer.currency.equals(superseded.currency);

  if (!compatible) {
    throw OfferError.invalidSupersedes(
      `offer ${offer.id} cannot supersede ${superseded.id}: supersedesId must reference the same sellable and currency`,
    );
  }
}

function requireOfferId(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value) {
    throw OfferError.invalid(
      `offer ${field} must be a non-empty string without surrounding whitespace, received ${describeValue(value)}`,
    );
  }
  return value;
}

function requireSellableId(value: unknown): SellableId {
  if (!(value instanceof SellableId)) {
    throw OfferError.invalid(
      `offer sellableId must be a SellableId, received ${describeValue(value)}`,
    );
  }
  return value;
}

function requireAmount(value: unknown): Money {
  if (!(value instanceof Money)) {
    throw OfferError.invalid(`offer amount must be a Money, received ${describeValue(value)}`);
  }
  if (value.minorUnits < 0n) {
    throw OfferError.negativePrice(
      `offer amount cannot be negative, received ${value.toDecimal()} ${value.currency.code}`,
    );
  }
  return value;
}

function requireInstant(value: unknown, field: string): number {
  const ms = instantMs(value);
  if (ms === null) {
    throw OfferError.invalidValidityWindow(
      `offer ${field} must be a valid UTC instant, received ${describeValue(value)}`,
    );
  }
  return ms;
}

function optionalInstant(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  return requireInstant(value, field);
}

function requireSupersedesId(value: unknown, ownId: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value) {
    throw OfferError.invalidSupersedes(
      `offer supersedesId must be a non-empty string without surrounding whitespace, received ${describeValue(value)}`,
    );
  }
  if (value === ownId) {
    throw OfferError.invalidSupersedes(`offer ${ownId} cannot supersede itself`);
  }
  return value;
}
