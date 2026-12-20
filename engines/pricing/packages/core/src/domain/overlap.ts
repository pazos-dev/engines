import { PriceEntryError, OfferError } from "./errors.js";
import { intervalsOverlap } from "./instant.js";
import type { Offer } from "./offer.js";
import type { PriceEntry } from "./price-entry.js";

/**
 * Rechaza una entrada que se solape con otra del mismo listId, sellableId y moneda.
 * La vigencia es semiabierta: dos intervalos que solo se tocan no se solapan.
 */
export function assertNoEntryOverlap(candidate: PriceEntry, existing: readonly PriceEntry[]): void {
  for (const other of existing) {
    const sameScope =
      candidate.listId === other.listId &&
      candidate.sellableId.equals(other.sellableId) &&
      candidate.currency.equals(other.currency);
    if (!sameScope) continue;

    if (overlaps(candidate, other)) {
      throw PriceEntryError.overlappingValidity(
        `price entry ${candidate.id} overlaps entry ${other.id} for list ${candidate.listId}, sellable ${candidate.sellableId.value} and currency ${candidate.currency.code}`,
      );
    }
  }
}

/** Rechaza una oferta que se solape con otra del mismo sellableId y moneda. */
export function assertNoOfferOverlap(candidate: Offer, existing: readonly Offer[]): void {
  for (const other of existing) {
    const sameScope =
      candidate.sellableId.equals(other.sellableId) && candidate.currency.equals(other.currency);
    if (!sameScope) continue;

    if (overlaps(candidate, other)) {
      throw OfferError.overlappingValidity(
        `offer ${candidate.id} overlaps offer ${other.id} for sellable ${candidate.sellableId.value} and currency ${candidate.currency.code}`,
      );
    }
  }
}

function overlaps(
  left: { validFrom: Date; validTo: Date | undefined },
  right: { validFrom: Date; validTo: Date | undefined },
): boolean {
  return intervalsOverlap(
    left.validFrom.getTime(),
    left.validTo?.getTime(),
    right.validFrom.getTime(),
    right.validTo?.getTime(),
  );
}
