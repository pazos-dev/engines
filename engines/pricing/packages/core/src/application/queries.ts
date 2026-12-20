import { Currency } from "@pazos-dev/money";
import type { Offer, PriceEntry, PriceList, SellableId } from "../domain/index.js";
import { defaultCurrencyFor, type PricingConfig } from "./config.js";
import { PricingApplicationError } from "./errors.js";
import { compareIds } from "./ordering.js";
import type { PricingStore } from "./ports.js";
import { requireCompanyScope, type PricingCompanyScope } from "./scope.js";
import { requireQueryInstant, toSellableId } from "./values.js";

/** Consultas de resolucion determinista, historial y listas de la empresa del ambito. */
export class PricingQueries {
  readonly #store: PricingStore;
  readonly #scope: PricingCompanyScope;
  readonly #config: PricingConfig;

  constructor(store: PricingStore, config: PricingConfig = {}) {
    this.#store = store;
    this.#scope = requireCompanyScope(store.scope);
    this.#config = config;
  }

  async resolve(
    listId: string,
    sellableId: SellableId | string,
    at: Date,
    currency?: Currency,
  ): Promise<PriceEntry | null> {
    const target = toSellableId(sellableId);
    const instant = requireQueryInstant(at);
    const resolvedCurrency = this.#resolveCurrency(currency);
    const list = await this.#store.priceLists.findById(listId);
    if (list === null) return null;
    list.assertActive();
    const found = await this.#store.priceEntries.findVigent(
      listId,
      [target],
      instant,
      resolvedCurrency,
    );
    return pickEntry(found, listId, target, instant, resolvedCurrency);
  }

  async resolveMany(
    listId: string,
    sellableIds: readonly (SellableId | string)[],
    at: Date,
    currency?: Currency,
  ): Promise<readonly (PriceEntry | null)[]> {
    if (!Array.isArray(sellableIds)) {
      throw PricingApplicationError.invalidQuery("sellableIds must be a list");
    }
    const targets = sellableIds.map((id) => toSellableId(id));
    const instant = requireQueryInstant(at);
    const resolvedCurrency = this.#resolveCurrency(currency);
    const list = await this.#store.priceLists.findById(listId);
    if (list === null) return targets.map(() => null);
    list.assertActive();
    if (targets.length === 0) return [];

    const found = await this.#store.priceEntries.findVigent(
      listId,
      targets,
      instant,
      resolvedCurrency,
    );
    const bySellable = new Map<string, PriceEntry>();
    for (const entry of found.toSorted(compareEntries)) {
      if (!belongsTo(entry, listId, instant, resolvedCurrency)) continue;
      if (!bySellable.has(entry.sellableId.value)) bySellable.set(entry.sellableId.value, entry);
    }
    return targets.map((target) => bySellable.get(target.value) ?? null);
  }

  async resolveOffer(
    sellableId: SellableId | string,
    at: Date,
    currency?: Currency,
  ): Promise<Offer | null> {
    const target = toSellableId(sellableId);
    const instant = requireQueryInstant(at);
    const resolvedCurrency = this.#resolveCurrency(currency);
    const found = await this.#store.offers.findVigent([target], instant, resolvedCurrency);
    return pickOffer(found, target, instant, resolvedCurrency);
  }

  async resolveOffers(
    sellableIds: readonly (SellableId | string)[],
    at: Date,
    currency?: Currency,
  ): Promise<readonly (Offer | null)[]> {
    if (!Array.isArray(sellableIds)) {
      throw PricingApplicationError.invalidQuery("sellableIds must be a list");
    }
    const targets = sellableIds.map((id) => toSellableId(id));
    const instant = requireQueryInstant(at);
    const resolvedCurrency = this.#resolveCurrency(currency);
    if (targets.length === 0) return [];

    const found = await this.#store.offers.findVigent(targets, instant, resolvedCurrency);
    const bySellable = new Map<string, Offer>();
    for (const offer of found.toSorted(compareOffers)) {
      if (!offerBelongsTo(offer, instant, resolvedCurrency)) continue;
      if (!bySellable.has(offer.sellableId.value)) bySellable.set(offer.sellableId.value, offer);
    }
    return targets.map((target) => bySellable.get(target.value) ?? null);
  }

  async getPriceList(id: string): Promise<PriceList | null> {
    return this.#store.priceLists.findById(id);
  }

  async listPriceLists(): Promise<readonly PriceList[]> {
    return this.#store.priceLists.list();
  }

  async priceHistory(
    listId: string,
    sellableId?: SellableId | string,
  ): Promise<readonly PriceEntry[]> {
    if (sellableId === undefined) return this.#store.priceEntries.findByList(listId);
    return this.#store.priceEntries.findByList(listId, toSellableId(sellableId));
  }

  async offerHistory(sellableId?: SellableId | string): Promise<readonly Offer[]> {
    if (sellableId === undefined) return this.#store.offers.list();
    return this.#store.offers.list(toSellableId(sellableId));
  }

  #resolveCurrency(explicit: Currency | undefined): Currency {
    if (explicit !== undefined) {
      if (!(explicit instanceof Currency)) {
        throw PricingApplicationError.invalidQuery("currency must be a Currency");
      }
      return explicit;
    }
    const configured = defaultCurrencyFor(this.#config, this.#scope.companyId);
    if (configured === undefined) {
      throw PricingApplicationError.defaultCurrencyNotConfigured(this.#scope.companyId);
    }
    if (!(configured instanceof Currency)) {
      throw PricingApplicationError.invalidQuery("configured default currency must be a Currency");
    }
    return configured;
  }
}

function pickEntry(
  found: readonly PriceEntry[],
  listId: string,
  target: SellableId,
  at: Date,
  currency: Currency,
): PriceEntry | null {
  const match = found
    .filter((entry) => belongsTo(entry, listId, at, currency) && entry.sellableId.equals(target))
    .toSorted(compareEntries)[0];
  return match ?? null;
}

function pickOffer(
  found: readonly Offer[],
  target: SellableId,
  at: Date,
  currency: Currency,
): Offer | null {
  const match = found
    .filter((offer) => offerBelongsTo(offer, at, currency) && offer.sellableId.equals(target))
    .toSorted(compareOffers)[0];
  return match ?? null;
}

function belongsTo(entry: PriceEntry, listId: string, at: Date, currency: Currency): boolean {
  return (
    entry.listId === listId &&
    entry.currency.equals(currency) &&
    isValidAt(entry.validFrom, entry.validTo, at)
  );
}

function offerBelongsTo(offer: Offer, at: Date, currency: Currency): boolean {
  return offer.currency.equals(currency) && isValidAt(offer.validFrom, offer.validTo, at);
}

function isValidAt(validFrom: Date, validTo: Date | undefined, at: Date): boolean {
  const atMs = at.getTime();
  return validFrom.getTime() <= atMs && (validTo === undefined || atMs < validTo.getTime());
}

function compareEntries(left: PriceEntry, right: PriceEntry): number {
  const time = left.validFrom.getTime() - right.validFrom.getTime();
  if (time !== 0) return time;
  return compareIds(left.id, right.id);
}

function compareOffers(left: Offer, right: Offer): number {
  const time = left.validFrom.getTime() - right.validFrom.getTime();
  if (time !== 0) return time;
  return compareIds(left.id, right.id);
}
