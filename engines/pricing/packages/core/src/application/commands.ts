import {
  Offer,
  OfferError,
  PriceEntry,
  PriceEntryError,
  PriceList,
  type SellableId,
  assertEntrySupersedes,
  assertNoEntryOverlap,
  assertNoOfferOverlap,
  assertOfferSupersedes,
  type PriceOrigin,
} from "../domain/index.js";
import { offerFromRecord, offerToRecord, priceEntryFromRecord, priceEntryToRecord } from "./dto.js";
import { PricingApplicationError } from "./errors.js";
import { pricingFingerprint } from "./fingerprint.js";
import { runIdempotent } from "./idempotency.js";
import type { PricingStore } from "./ports.js";
import { requireCompanyScope, type PricingCompanyScope } from "./scope.js";
import {
  amountFingerprint,
  instantFingerprint,
  requireCommandObject,
  resolveGeneratedId,
  sellableFingerprint,
  toSellableId,
} from "./values.js";

export interface CreatePriceListInput {
  readonly id?: string | undefined;
  readonly name: string;
  readonly active?: boolean | undefined;
}

export interface AddPriceInput {
  readonly id?: string | undefined;
  readonly listId: string;
  readonly sellableId: SellableId | string;
  readonly amount: PriceEntry["amount"];
  readonly validFrom: Date;
  readonly validTo?: Date | null | undefined;
  readonly origin?: PriceOrigin | undefined;
  readonly supersedesId?: string | null | undefined;
  readonly idempotencyKey?: string | undefined;
}

export interface ChangePriceInput {
  readonly id?: string | undefined;
  readonly supersedesId: string;
  readonly listId: string;
  readonly sellableId: SellableId | string;
  readonly amount: PriceEntry["amount"];
  readonly validFrom: Date;
  readonly validTo?: Date | null | undefined;
  readonly origin?: PriceOrigin | undefined;
  readonly idempotencyKey?: string | undefined;
}

export interface AddOfferInput {
  readonly id?: string | undefined;
  readonly sellableId: SellableId | string;
  readonly amount: Offer["amount"];
  readonly validFrom: Date;
  readonly validTo?: Date | null | undefined;
  readonly supersedesId?: string | null | undefined;
  readonly idempotencyKey?: string | undefined;
}

export interface PricingCommandsOptions {
  readonly generateId?: (() => string) | undefined;
}

/** Comandos de listas, precios y ofertas de la empresa del ambito. */
export class PricingCommands {
  readonly #store: PricingStore;
  readonly #scope: PricingCompanyScope;
  readonly #generateId: (() => string) | undefined;

  constructor(store: PricingStore, options: PricingCommandsOptions = {}) {
    this.#store = store;
    this.#scope = requireCompanyScope(store.scope);
    this.#generateId = options.generateId;
  }

  async createPriceList(input: CreatePriceListInput): Promise<PriceList> {
    requireCommandObject(input, "createPriceList input");
    const list = PriceList.create({
      id: resolveGeneratedId(this.#generateId, input.id),
      name: input.name,
      ...(input.active !== undefined ? { active: input.active } : {}),
    });
    return this.#store.run(async (tx) => {
      await tx.priceLists.insert(list);
      return list;
    });
  }

  async renamePriceList(id: string, name: string): Promise<PriceList> {
    return this.#store.run(async (tx) => {
      const current = await tx.priceLists.findById(id, { forUpdate: true });
      if (current === null) throw PricingApplicationError.priceListNotFound(id);
      const updated = current.rename(name);
      await tx.priceLists.update(updated);
      return updated;
    });
  }

  async activatePriceList(id: string): Promise<PriceList> {
    return this.#setPriceListActive(id, true);
  }

  async deactivatePriceList(id: string): Promise<PriceList> {
    return this.#setPriceListActive(id, false);
  }

  async addPrice(input: AddPriceInput): Promise<PriceEntry> {
    requireCommandObject(input, "addPrice input");
    const fingerprint = pricingFingerprint({
      ...(input.id !== undefined ? { id: input.id } : {}),
      listId: input.listId,
      sellableId: sellableFingerprint(input.sellableId),
      amount: amountFingerprint(input.amount),
      validFrom: instantFingerprint(input.validFrom),
      validTo: instantFingerprint(input.validTo),
      origin: input.origin ?? "list",
      supersedesId: input.supersedesId ?? undefined,
    });

    return this.#store.run((tx) =>
      runIdempotent(
        tx,
        this.#scope,
        "add-price",
        input.idempotencyKey,
        fingerprint,
        async () => {
          const entry = PriceEntry.create({
            id: resolveGeneratedId(this.#generateId, input.id),
            listId: input.listId,
            sellableId: toSellableId(input.sellableId),
            amount: input.amount,
            validFrom: input.validFrom,
            validTo: input.validTo ?? undefined,
            origin: input.origin ?? "list",
            supersedesId: input.supersedesId ?? undefined,
          });
          const list = await tx.priceLists.findById(entry.listId);
          if (list === null) throw PricingApplicationError.priceListNotFound(entry.listId);
          list.assertActive();

          if (entry.supersedesId !== undefined) {
            const superseded = await tx.priceEntries.findById(entry.supersedesId);
            if (superseded === null) {
              throw PriceEntryError.invalidSupersedes(
                `price entry ${entry.id} supersedes unknown entry ${entry.supersedesId}`,
              );
            }
            assertEntrySupersedes(entry, superseded);
          }

          const overlapping = await tx.priceEntries.findOverlapping(
            entry.listId,
            entry.sellableId,
            entry.currency,
            entry.validFrom,
            entry.validTo,
          );
          assertNoEntryOverlap(entry, overlapping);
          await tx.priceEntries.insert(entry);
          return entry;
        },
        priceEntryToRecord,
        priceEntryFromRecord,
      ),
    );
  }

  async changePrice(input: ChangePriceInput): Promise<PriceEntry> {
    requireCommandObject(input, "changePrice input");
    const fingerprint = pricingFingerprint({
      ...(input.id !== undefined ? { id: input.id } : {}),
      supersedesId: input.supersedesId,
      listId: input.listId,
      sellableId: sellableFingerprint(input.sellableId),
      amount: amountFingerprint(input.amount),
      validFrom: instantFingerprint(input.validFrom),
      validTo: instantFingerprint(input.validTo),
      origin: input.origin ?? "list",
    });

    return this.#store.run((tx) =>
      runIdempotent(
        tx,
        this.#scope,
        "change-price",
        input.idempotencyKey,
        fingerprint,
        async () => {
          const entry = PriceEntry.create({
            id: resolveGeneratedId(this.#generateId, input.id),
            listId: input.listId,
            sellableId: toSellableId(input.sellableId),
            amount: input.amount,
            validFrom: input.validFrom,
            validTo: input.validTo ?? undefined,
            origin: input.origin ?? "list",
            supersedesId: input.supersedesId,
          });
          const previousId = entry.supersedesId;
          if (previousId === undefined) {
            throw PriceEntryError.invalidSupersedes(
              `price entry ${entry.id} requires supersedesId on changePrice`,
            );
          }

          const list = await tx.priceLists.findById(entry.listId);
          if (list === null) throw PricingApplicationError.priceListNotFound(entry.listId);
          list.assertActive();

          const previous = await tx.priceEntries.findById(previousId);
          if (previous === null) {
            throw PriceEntryError.invalidSupersedes(
              `price entry ${entry.id} supersedes unknown entry ${previousId}`,
            );
          }
          assertEntrySupersedes(entry, previous);

          const closed = previous.close(entry.validFrom);
          if (!(await tx.priceEntries.closeOpen(previous.id, entry.validFrom))) {
            throw PriceEntryError.alreadyClosed(closed.id);
          }

          const overlapping = await tx.priceEntries.findOverlapping(
            entry.listId,
            entry.sellableId,
            entry.currency,
            entry.validFrom,
            entry.validTo,
          );
          assertNoEntryOverlap(entry, overlapping);
          await tx.priceEntries.insert(entry);
          return entry;
        },
        priceEntryToRecord,
        priceEntryFromRecord,
      ),
    );
  }

  async closePrice(id: string, at: Date): Promise<PriceEntry> {
    return this.#store.run(async (tx) => {
      const entry = await tx.priceEntries.findById(id);
      if (entry === null) throw PricingApplicationError.priceEntryNotFound(id);
      const closed = entry.close(at);
      if (!(await tx.priceEntries.closeOpen(id, at))) {
        throw PriceEntryError.alreadyClosed(entry.id);
      }
      return closed;
    });
  }

  async addOffer(input: AddOfferInput): Promise<Offer> {
    requireCommandObject(input, "addOffer input");
    const fingerprint = pricingFingerprint({
      ...(input.id !== undefined ? { id: input.id } : {}),
      sellableId: sellableFingerprint(input.sellableId),
      amount: amountFingerprint(input.amount),
      validFrom: instantFingerprint(input.validFrom),
      validTo: instantFingerprint(input.validTo),
      supersedesId: input.supersedesId ?? undefined,
    });

    return this.#store.run((tx) =>
      runIdempotent(
        tx,
        this.#scope,
        "add-offer",
        input.idempotencyKey,
        fingerprint,
        async () => {
          const offer = Offer.create({
            id: resolveGeneratedId(this.#generateId, input.id),
            sellableId: toSellableId(input.sellableId),
            amount: input.amount,
            validFrom: input.validFrom,
            validTo: input.validTo ?? undefined,
            supersedesId: input.supersedesId ?? undefined,
          });

          if (offer.supersedesId !== undefined) {
            const superseded = await tx.offers.findById(offer.supersedesId);
            if (superseded === null) {
              throw OfferError.invalidSupersedes(
                `offer ${offer.id} supersedes unknown offer ${offer.supersedesId}`,
              );
            }
            assertOfferSupersedes(offer, superseded);
          }

          const overlapping = await tx.offers.findOverlapping(
            offer.sellableId,
            offer.currency,
            offer.validFrom,
            offer.validTo,
          );
          assertNoOfferOverlap(offer, overlapping);
          await tx.offers.insert(offer);
          return offer;
        },
        offerToRecord,
        offerFromRecord,
      ),
    );
  }

  async closeOffer(id: string, at: Date): Promise<Offer> {
    return this.#store.run(async (tx) => {
      const offer = await tx.offers.findById(id);
      if (offer === null) throw PricingApplicationError.offerNotFound(id);
      const closed = offer.close(at);
      if (!(await tx.offers.closeOpen(id, at))) {
        throw OfferError.alreadyClosed(offer.id);
      }
      return closed;
    });
  }

  async #setPriceListActive(id: string, active: boolean): Promise<PriceList> {
    return this.#store.run(async (tx) => {
      const current = await tx.priceLists.findById(id, { forUpdate: true });
      if (current === null) throw PricingApplicationError.priceListNotFound(id);
      const updated = active ? current.activate() : current.deactivate();
      await tx.priceLists.update(updated);
      return updated;
    });
  }
}
