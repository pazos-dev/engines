import type {
  IdempotencyRepository,
  OfferRepository,
  PriceEntryRepository,
  PriceListRepository,
  PricingCompanyScope,
  PricingRepositories,
  PricingStore,
} from "@pazos-dev/pricing-core";
import type { Pool, PoolClient } from "pg";

import { PricingPostgresError } from "./errors.js";
import { createExecutor, type CompanyExecutor } from "./pg-executor.js";
import { createPricingRepositories } from "./repositories.js";

/**
 * Almacen Postgres del motor de precios para el ambito de una empresa.
 *
 * El pool se comparte, pero el adaptador se construye con el `CompanyScope` de la operacion: cada
 * unidad de trabajo abre una transaccion y fija `app.company_id` de forma transaccion-local, asi RLS
 * acota lectura y escritura y la conexion vuelve al pool sin contexto (docs/multiempresa.md). Las
 * operaciones de escritura comparten la transaccion con el registro de idempotencia.
 */
export class PostgresPricingRepository implements PricingStore {
  readonly scope: PricingCompanyScope;
  readonly priceLists: PriceListRepository;
  readonly priceEntries: PriceEntryRepository;
  readonly offers: OfferRepository;
  readonly idempotency: IdempotencyRepository;
  readonly #executor: CompanyExecutor;

  constructor(pool: Pool, scope: PricingCompanyScope);
  constructor(client: PoolClient, scope: PricingCompanyScope, sharedTransaction: true);
  constructor(source: Pool | PoolClient, scope: PricingCompanyScope, sharedTransaction = false) {
    this.scope = requireScope(scope);
    this.#executor = createExecutor(source, this.scope, sharedTransaction);
    const repositories = createPricingRepositories(
      (work) => this.#executor.withCompany(work),
      this.scope,
    );
    this.priceLists = repositories.priceLists;
    this.priceEntries = repositories.priceEntries;
    this.offers = repositories.offers;
    this.idempotency = repositories.idempotency;
  }

  /**
   * Adaptador dentro de una transaccion que abre y cierra el host: no fija `app.company_id` y exige
   * que la transaccion compartida ya tenga el mismo ambito. Cada `run` usa un savepoint para que un
   * comando fallido revierta solo su unidad de trabajo sin abortar la transaccion del host.
   */
  static onTransaction(client: PoolClient, scope: PricingCompanyScope): PostgresPricingRepository {
    return new PostgresPricingRepository(client, scope, true);
  }

  run<T>(work: (repositories: PricingRepositories) => Promise<T>): Promise<T> {
    return this.#executor.transaction((client) => {
      const repositories = createPricingRepositories((task) => task(client), this.scope);
      return work(repositories);
    });
  }
}

function requireScope(scope: unknown): PricingCompanyScope {
  if (typeof scope !== "object" || scope === null || Array.isArray(scope)) {
    throw PricingPostgresError.invalidScope("company scope must be an object with a companyId");
  }
  const candidate = scope as { readonly companyId?: unknown; readonly actorId?: unknown };
  if (typeof candidate.companyId !== "string" || candidate.companyId.trim().length === 0) {
    throw PricingPostgresError.invalidScope("company scope needs a non-empty companyId");
  }
  if (
    candidate.actorId !== undefined &&
    (typeof candidate.actorId !== "string" || candidate.actorId.length === 0)
  ) {
    throw PricingPostgresError.invalidScope("company scope actorId must be a non-empty string");
  }
  return Object.freeze({
    companyId: candidate.companyId.trim(),
    ...(typeof candidate.actorId === "string" ? { actorId: candidate.actorId } : {}),
  });
}
