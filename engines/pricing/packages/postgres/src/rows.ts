import { Currency, Money } from "@pazos-dev/money";
import {
  Offer,
  PriceEntry,
  PriceList,
  SellableId,
  type PriceOrigin,
} from "@pazos-dev/pricing-core";

import { PricingPostgresError } from "./errors.js";

export interface PriceListRow {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
}

export interface PriceEntryRow {
  readonly id: string;
  readonly list_id: string;
  readonly sellable_id: string;
  readonly amount_minor_units: string | number;
  readonly currency_code: string;
  readonly currency_scale: number;
  readonly valid_from: Date;
  readonly valid_to: Date | null;
  readonly origin: string;
  readonly supersedes_id: string | null;
}

export interface OfferRow {
  readonly id: string;
  readonly sellable_id: string;
  readonly amount_minor_units: string | number;
  readonly currency_code: string;
  readonly currency_scale: number;
  readonly valid_from: Date;
  readonly valid_to: Date | null;
  readonly supersedes_id: string | null;
}

export function priceListFromRow(row: PriceListRow): PriceList {
  try {
    return PriceList.create({ id: row.id, name: row.name, active: row.active });
  } catch (error) {
    throw invalidRow("price list", row.id, error);
  }
}

export function priceEntryFromRow(row: PriceEntryRow): PriceEntry {
  try {
    return PriceEntry.create({
      id: row.id,
      listId: row.list_id,
      sellableId: SellableId.from(row.sellable_id),
      amount: moneyFromRow(row),
      validFrom: new Date(row.valid_from.getTime()),
      ...(row.valid_to !== null ? { validTo: new Date(row.valid_to.getTime()) } : {}),
      origin: row.origin as PriceOrigin,
      ...(row.supersedes_id !== null ? { supersedesId: row.supersedes_id } : {}),
    });
  } catch (error) {
    throw invalidRow("price entry", row.id, error);
  }
}

export function offerFromRow(row: OfferRow): Offer {
  try {
    return Offer.create({
      id: row.id,
      sellableId: SellableId.from(row.sellable_id),
      amount: moneyFromRow(row),
      validFrom: new Date(row.valid_from.getTime()),
      ...(row.valid_to !== null ? { validTo: new Date(row.valid_to.getTime()) } : {}),
      ...(row.supersedes_id !== null ? { supersedesId: row.supersedes_id } : {}),
    });
  } catch (error) {
    throw invalidRow("offer", row.id, error);
  }
}

function moneyFromRow(row: {
  readonly amount_minor_units: string | number;
  readonly currency_code: string;
  readonly currency_scale: number;
}): Money {
  const currency = Currency.create(row.currency_code, row.currency_scale);
  return Money.fromMinorUnits(BigInt(row.amount_minor_units), currency);
}

function invalidRow(label: string, id: string, error: unknown): PricingPostgresError {
  return PricingPostgresError.invalidRow(
    `could not rebuild ${label} ${id} from its row: ${error instanceof Error ? error.message : String(error)}`,
  );
}
