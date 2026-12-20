import type { Currency } from "@pazos-dev/money";
import type { Offer, PriceEntry, PriceList, SellableId } from "../domain/index.js";
import type { PricingCompanyScope } from "./scope.js";

/** Puerto de listas de precios de una empresa. */
export interface PriceListRepository {
  insert(list: PriceList): Promise<void>;
  update(list: PriceList): Promise<void>;
  /**
   * `forUpdate` pide bloquear la fila hasta el fin de la unidad de trabajo; los comandos que
   * derivan una lista nueva a partir de la actual lo usan para no perder cambios concurrentes.
   */
  findById(id: string, options?: { readonly forUpdate?: boolean }): Promise<PriceList | null>;
  list(): Promise<readonly PriceList[]>;
}

/**
 * Puerto de entradas de precio de una empresa.
 *
 * `closeOpen` es el cierre condicional: cierra solo la vigencia de una entrada abierta y devuelve
 * false cuando no existe o ya estaba cerrada, sin reemplazar el resto de sus campos inmutables.
 * `findOverlapping` acota el chequeo de solapes al ambito de la candidata y a su vigencia; las
 * lecturas de historial completo quedan para las consultas. `findVigent` es la lectura en lote de
 * resolucion: recibe todos los sellableId y devuelve las entradas vigentes en `at`, nunca una
 * entrada por consulta individual.
 */
export interface PriceEntryRepository {
  insert(entry: PriceEntry): Promise<void>;
  closeOpen(id: string, validTo: Date): Promise<boolean>;
  findById(id: string): Promise<PriceEntry | null>;
  findOverlapping(
    listId: string,
    sellableId: SellableId,
    currency: Currency,
    validFrom: Date,
    validTo?: Date,
  ): Promise<readonly PriceEntry[]>;
  findByList(listId: string, sellableId?: SellableId): Promise<readonly PriceEntry[]>;
  findVigent(
    listId: string,
    sellableIds: readonly SellableId[],
    at: Date,
    currency: Currency,
  ): Promise<readonly PriceEntry[]>;
}

/** Puerto de ofertas de una empresa, independiente de las listas de precios. */
export interface OfferRepository {
  insert(offer: Offer): Promise<void>;
  closeOpen(id: string, validTo: Date): Promise<boolean>;
  findById(id: string): Promise<Offer | null>;
  findOverlapping(
    sellableId: SellableId,
    currency: Currency,
    validFrom: Date,
    validTo?: Date,
  ): Promise<readonly Offer[]>;
  list(sellableId?: SellableId): Promise<readonly Offer[]>;
  findVigent(
    sellableIds: readonly SellableId[],
    at: Date,
    currency: Currency,
  ): Promise<readonly Offer[]>;
}

export interface IdempotencyKeyParts {
  readonly companyId: string;
  readonly scope: string;
  readonly operation: string;
  readonly key: string;
}

export interface IdempotencyClaimRequest extends IdempotencyKeyParts {
  readonly fingerprint: string;
}

export type IdempotencyClaimResult =
  | { readonly status: "acquired" }
  | { readonly status: "replayed"; readonly result: unknown }
  | { readonly status: "in_progress" }
  | { readonly status: "conflict" };

export interface IdempotencyCompleteRequest extends IdempotencyKeyParts {
  readonly result: unknown;
}

/**
 * Registro de claves idempotentes por `(companyId, scope, operation, key)`.
 *
 * `claim` inserta la clave en estado `in_progress` dentro de la misma unidad de trabajo del efecto;
 * si la clave ya existe decide por fingerprint: replay, conflicto o en progreso. `complete` marca la
 * clave reclamada como `completed` y guarda el resultado. Un rollback de la unidad descarta el
 * reclamo: el reintento vuelve a ejecutar.
 */
export interface IdempotencyRepository {
  claim(request: IdempotencyClaimRequest): Promise<IdempotencyClaimResult>;
  complete(request: IdempotencyCompleteRequest): Promise<void>;
}

export interface PricingRepositories {
  readonly priceLists: PriceListRepository;
  readonly priceEntries: PriceEntryRepository;
  readonly offers: OfferRepository;
  readonly idempotency: IdempotencyRepository;
}

/** Unidad de trabajo que corre el efecto y su clave idempotente en una sola transaccion. */
export interface PricingUnitOfWork {
  run<T>(work: (repositories: PricingRepositories) => Promise<T>): Promise<T>;
}

/** Superficie que consumen comandos y consultas: lecturas y unidad de trabajo con su ambito. */
export interface PricingStore extends PricingRepositories, PricingUnitOfWork {
  readonly scope: PricingCompanyScope;
}
