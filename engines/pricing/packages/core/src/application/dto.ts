import { Money } from "@pazos-dev/money";
import type { MoneyJSON } from "@pazos-dev/money";
import { Offer, PriceEntry, SellableId, type PriceOrigin } from "../domain/index.js";
import { PricingApplicationError } from "./errors.js";

export interface PriceEntryRecord {
  readonly id: string;
  readonly listId: string;
  readonly sellableId: string;
  readonly amount: MoneyJSON;
  readonly validFrom: string;
  readonly validTo: string | null;
  readonly origin: PriceOrigin;
  readonly supersedesId: string | null;
}

export interface OfferRecord {
  readonly id: string;
  readonly sellableId: string;
  readonly amount: MoneyJSON;
  readonly validFrom: string;
  readonly validTo: string | null;
  readonly supersedesId: string | null;
}

export function priceEntryToRecord(entry: PriceEntry): PriceEntryRecord {
  return {
    id: entry.id,
    listId: entry.listId,
    sellableId: entry.sellableId.value,
    amount: entry.amount.toJSON(),
    validFrom: entry.validFrom.toISOString(),
    validTo: entry.validTo?.toISOString() ?? null,
    origin: entry.origin,
    supersedesId: entry.supersedesId ?? null,
  };
}

export function priceEntryFromRecord(value: unknown): PriceEntry {
  try {
    const record = recordOf(value, "price entry");
    const validTo = dateOfOptional(record.validTo, "validTo");
    const supersedesId = textOfOptional(record.supersedesId, "supersedesId");
    return PriceEntry.create({
      id: textOf(record.id, "id"),
      listId: textOf(record.listId, "listId"),
      sellableId: SellableId.from(textOf(record.sellableId, "sellableId")),
      amount: Money.fromJSON(record.amount as MoneyJSON),
      validFrom: dateOf(record.validFrom, "validFrom"),
      ...(validTo !== undefined ? { validTo } : {}),
      origin: textOf(record.origin, "origin") as PriceOrigin,
      ...(supersedesId !== undefined ? { supersedesId } : {}),
    });
  } catch (error) {
    if (error instanceof PricingApplicationError) throw error;
    throw PricingApplicationError.invalidIdempotencyResult(
      error instanceof Error ? error.message : String(error),
    );
  }
}

export function offerToRecord(offer: Offer): OfferRecord {
  return {
    id: offer.id,
    sellableId: offer.sellableId.value,
    amount: offer.amount.toJSON(),
    validFrom: offer.validFrom.toISOString(),
    validTo: offer.validTo?.toISOString() ?? null,
    supersedesId: offer.supersedesId ?? null,
  };
}

export function offerFromRecord(value: unknown): Offer {
  try {
    const record = recordOf(value, "offer");
    const validTo = dateOfOptional(record.validTo, "validTo");
    const supersedesId = textOfOptional(record.supersedesId, "supersedesId");
    return Offer.create({
      id: textOf(record.id, "id"),
      sellableId: SellableId.from(textOf(record.sellableId, "sellableId")),
      amount: Money.fromJSON(record.amount as MoneyJSON),
      validFrom: dateOf(record.validFrom, "validFrom"),
      ...(validTo !== undefined ? { validTo } : {}),
      ...(supersedesId !== undefined ? { supersedesId } : {}),
    });
  } catch (error) {
    if (error instanceof PricingApplicationError) throw error;
    throw PricingApplicationError.invalidIdempotencyResult(
      error instanceof Error ? error.message : String(error),
    );
  }
}

function recordOf(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw PricingApplicationError.invalidIdempotencyResult(`${label} result must be an object`);
  }
  return value as Record<string, unknown>;
}

function textOf(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw PricingApplicationError.invalidIdempotencyResult(`${field} must be a non-empty string`);
  }
  return value;
}

function textOfOptional(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return textOf(value, field);
}

function dateOf(value: unknown, field: string): Date {
  const text = textOf(value, field);
  const date = new Date(text);
  if (!Number.isFinite(date.getTime())) {
    throw PricingApplicationError.invalidIdempotencyResult(`${field} must be a valid instant`);
  }
  return date;
}

function dateOfOptional(value: unknown, field: string): Date | undefined {
  if (value === undefined || value === null) return undefined;
  return dateOf(value, field);
}
