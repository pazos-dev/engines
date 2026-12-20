import {
  type Offer,
  type PriceEntry,
  type PriceList,
  assertNoEntryOverlap,
  assertNoOfferOverlap,
} from "../../domain/index.js";
import { PricingApplicationError } from "../../application/errors.js";
import { compareIds } from "../../application/ordering.js";
import { intervalsOverlap } from "../../domain/instant.js";
import type {
  IdempotencyClaimRequest,
  IdempotencyClaimResult,
  IdempotencyCompleteRequest,
  IdempotencyRepository,
  OfferRepository,
  PriceEntryRepository,
  PriceListRepository,
  PricingRepositories,
  PricingStore,
} from "../../application/ports.js";
import { requireCompanyScope, type PricingCompanyScope } from "../../application/scope.js";

interface StoredIdempotencyRecord {
  readonly companyId: string;
  readonly scope: string;
  readonly operation: string;
  readonly key: string;
  readonly fingerprint: string;
  readonly status: "in_progress" | "completed";
  readonly result?: unknown;
}

interface MemoryState {
  readonly priceLists: Map<string, PriceList>;
  readonly priceEntries: Map<string, PriceEntry>;
  readonly offers: Map<string, Offer>;
  readonly idempotency: Map<string, StoredIdempotencyRecord>;
}

/**
 * Adaptador en memoria, acotado al ambito de una empresa.
 *
 * Replica el contrato de los puertos: unidad de trabajo con commit/rollback sobre una copia del
 * estado, cierre condicional de vigencias y registro de idempotencia por clave compuesta. Las
 * operaciones de escritura se serializan para que dos reemplazos concurrentes del mismo precio no
 * puedan triunfar los dos; las lecturas ven solo el estado confirmado.
 */
export class InMemoryPricingRepository implements PricingStore {
  readonly #scope: PricingCompanyScope;
  readonly #state: MemoryState;
  readonly priceLists: PriceListRepository;
  readonly priceEntries: PriceEntryRepository;
  readonly offers: OfferRepository;
  readonly idempotency: IdempotencyRepository;
  #queue: Promise<void> = Promise.resolve();

  constructor(scope: PricingCompanyScope) {
    this.#scope = requireCompanyScope(scope);
    this.#state = emptyState();
    const committed = createRepositories(this.#state, this.#scope);
    this.priceLists = committed.priceLists;
    this.priceEntries = committed.priceEntries;
    this.offers = committed.offers;
    this.idempotency = committed.idempotency;
  }

  get scope(): PricingCompanyScope {
    return this.#scope;
  }

  run<T>(work: (repositories: PricingRepositories) => Promise<T>): Promise<T> {
    const result = this.#queue.then(async () => {
      const draft = cloneState(this.#state);
      const repositories = createRepositories(draft, this.#scope);
      const value = await work(repositories);
      commitState(this.#state, draft);
      return value;
    });
    this.#queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

function emptyState(): MemoryState {
  return {
    priceLists: new Map(),
    priceEntries: new Map(),
    offers: new Map(),
    idempotency: new Map(),
  };
}

function cloneState(state: MemoryState): MemoryState {
  return {
    priceLists: new Map(state.priceLists),
    priceEntries: new Map(state.priceEntries),
    offers: new Map(state.offers),
    idempotency: new Map(state.idempotency),
  };
}

function commitState(target: MemoryState, source: MemoryState): void {
  replace(target.priceLists, source.priceLists);
  replace(target.priceEntries, source.priceEntries);
  replace(target.offers, source.offers);
  replace(target.idempotency, source.idempotency);
}

function replace<V>(target: Map<string, V>, source: Map<string, V>): void {
  target.clear();
  for (const [key, value] of source) target.set(key, value);
}

function createRepositories(state: MemoryState, scope: PricingCompanyScope): PricingRepositories {
  return {
    priceLists: createPriceListRepository(state),
    priceEntries: createPriceEntryRepository(state),
    offers: createOfferRepository(state),
    idempotency: createIdempotencyRepository(state, scope),
  };
}

function createPriceListRepository(state: MemoryState): PriceListRepository {
  return {
    async insert(list) {
      if (state.priceLists.has(list.id)) {
        throw PricingApplicationError.priceListAlreadyExists(list.id);
      }
      state.priceLists.set(list.id, list);
    },
    async update(list) {
      if (!state.priceLists.has(list.id)) {
        throw PricingApplicationError.priceListNotFound(list.id);
      }
      state.priceLists.set(list.id, list);
    },
    async findById(id) {
      return state.priceLists.get(id) ?? null;
    },
    async list() {
      return [...state.priceLists.values()].toSorted((left, right) =>
        compareIds(left.id, right.id),
      );
    },
  };
}

function createPriceEntryRepository(state: MemoryState): PriceEntryRepository {
  return {
    async insert(entry) {
      if (state.priceEntries.has(entry.id)) {
        throw PricingApplicationError.priceEntryAlreadyExists(entry.id);
      }
      if (!state.priceLists.has(entry.listId)) {
        throw PricingApplicationError.priceListNotFound(entry.listId);
      }
      const overlapping = overlappingEntries(
        state,
        entry.listId,
        entry.sellableId,
        entry.currency,
        entry.validFrom,
        entry.validTo,
      );
      assertNoEntryOverlap(entry, overlapping);
      state.priceEntries.set(entry.id, entry);
    },
    async closeOpen(id, validTo) {
      const current = state.priceEntries.get(id);
      if (current === undefined || !current.isOpen) return false;
      state.priceEntries.set(id, current.close(validTo));
      return true;
    },
    async findById(id) {
      return state.priceEntries.get(id) ?? null;
    },
    async findOverlapping(listId, sellableId, currency, validFrom, validTo) {
      return overlappingEntries(state, listId, sellableId, currency, validFrom, validTo);
    },
    async findByList(listId, sellableId) {
      return [...state.priceEntries.values()]
        .filter(
          (entry) =>
            entry.listId === listId &&
            (sellableId === undefined || entry.sellableId.equals(sellableId)),
        )
        .toSorted(compareEntries);
    },
    async findVigent(listId, sellableIds, at, currency) {
      const wanted = new Set(sellableIds.map((sellable) => sellable.value));
      const atMs = at.getTime();
      return [...state.priceEntries.values()]
        .filter(
          (entry) =>
            entry.listId === listId &&
            wanted.has(entry.sellableId.value) &&
            entry.currency.equals(currency) &&
            isValidAt(entry.validFrom, entry.validTo, atMs),
        )
        .toSorted(compareEntries);
    },
  };
}

function createOfferRepository(state: MemoryState): OfferRepository {
  return {
    async insert(offer) {
      if (state.offers.has(offer.id)) {
        throw PricingApplicationError.offerAlreadyExists(offer.id);
      }
      const overlapping = overlappingOffers(
        state,
        offer.sellableId,
        offer.currency,
        offer.validFrom,
        offer.validTo,
      );
      assertNoOfferOverlap(offer, overlapping);
      state.offers.set(offer.id, offer);
    },
    async closeOpen(id, validTo) {
      const current = state.offers.get(id);
      if (current === undefined || !current.isOpen) return false;
      state.offers.set(id, current.close(validTo));
      return true;
    },
    async findById(id) {
      return state.offers.get(id) ?? null;
    },
    async findOverlapping(sellableId, currency, validFrom, validTo) {
      return overlappingOffers(state, sellableId, currency, validFrom, validTo);
    },
    async list(sellableId) {
      return [...state.offers.values()]
        .filter((offer) => sellableId === undefined || offer.sellableId.equals(sellableId))
        .toSorted(compareOffers);
    },
    async findVigent(sellableIds, at, currency) {
      const wanted = new Set(sellableIds.map((sellable) => sellable.value));
      const atMs = at.getTime();
      return [...state.offers.values()]
        .filter(
          (offer) =>
            wanted.has(offer.sellableId.value) &&
            offer.currency.equals(currency) &&
            isValidAt(offer.validFrom, offer.validTo, atMs),
        )
        .toSorted(compareOffers);
    },
  };
}

function overlappingEntries(
  state: MemoryState,
  listId: string,
  sellableId: PriceEntry["sellableId"],
  currency: PriceEntry["currency"],
  validFrom: Date,
  validTo: Date | undefined,
): readonly PriceEntry[] {
  const fromMs = validFrom.getTime();
  const toMs = validTo?.getTime();
  return [...state.priceEntries.values()]
    .filter(
      (entry) =>
        entry.listId === listId &&
        entry.sellableId.equals(sellableId) &&
        entry.currency.equals(currency) &&
        intervalsOverlap(entry.validFrom.getTime(), entry.validTo?.getTime(), fromMs, toMs),
    )
    .toSorted(compareEntries);
}

function overlappingOffers(
  state: MemoryState,
  sellableId: Offer["sellableId"],
  currency: Offer["currency"],
  validFrom: Date,
  validTo: Date | undefined,
): readonly Offer[] {
  const fromMs = validFrom.getTime();
  const toMs = validTo?.getTime();
  return [...state.offers.values()]
    .filter(
      (offer) =>
        offer.sellableId.equals(sellableId) &&
        offer.currency.equals(currency) &&
        intervalsOverlap(offer.validFrom.getTime(), offer.validTo?.getTime(), fromMs, toMs),
    )
    .toSorted(compareOffers);
}

function createIdempotencyRepository(
  state: MemoryState,
  scope: PricingCompanyScope,
): IdempotencyRepository {
  return {
    async claim(request: IdempotencyClaimRequest): Promise<IdempotencyClaimResult> {
      assertRequestScope(scope, request.companyId);
      const key = idempotencyKeyOf(request);
      const existing = state.idempotency.get(key);
      if (existing === undefined) {
        state.idempotency.set(key, {
          companyId: request.companyId,
          scope: request.scope,
          operation: request.operation,
          key: request.key,
          fingerprint: request.fingerprint,
          status: "in_progress",
        });
        return { status: "acquired" };
      }
      if (existing.fingerprint !== request.fingerprint) return { status: "conflict" };
      if (existing.status === "completed") {
        return { status: "replayed", result: cloneResult(existing.result) };
      }
      return { status: "in_progress" };
    },
    async complete(request: IdempotencyCompleteRequest): Promise<void> {
      assertRequestScope(scope, request.companyId);
      const key = idempotencyKeyOf(request);
      const existing = state.idempotency.get(key);
      if (existing === undefined || existing.status !== "in_progress") {
        throw PricingApplicationError.idempotencyRecordNotFound(request.operation);
      }
      state.idempotency.set(key, {
        ...existing,
        status: "completed",
        result: cloneResult(request.result),
      });
    },
  };
}

function assertRequestScope(scope: PricingCompanyScope, companyId: string): void {
  if (companyId !== scope.companyId) {
    throw PricingApplicationError.invalidScope(
      "idempotency request company does not match the adapter scope",
    );
  }
}

function idempotencyKeyOf(request: {
  readonly companyId: string;
  readonly scope: string;
  readonly operation: string;
  readonly key: string;
}): string {
  return JSON.stringify([request.companyId, request.scope, request.operation, request.key]);
}

function cloneResult(value: unknown): unknown {
  if (value === undefined) return undefined;
  const text = JSON.stringify(value);
  return text === undefined ? undefined : (JSON.parse(text) as unknown);
}

function isValidAt(validFrom: Date, validTo: Date | undefined, atMs: number): boolean {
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
