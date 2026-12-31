import { randomUUID } from "node:crypto";
import { CompanyScope } from "@pazos-dev/valuation-core";
import type {
  Clock,
  CostingTransaction,
  CostingUnitOfWork,
  IdGenerator,
} from "@pazos-dev/valuation-core";
import { Pool } from "pg";
import type { PoolConfig } from "pg";

import { createCostingTransaction } from "./costing-transaction.js";
import { PgSession } from "./pg-session.js";

export interface ValuationDbOptions {
  readonly clock?: Clock;
  readonly idGenerator?: IdGenerator;
}

/**
 * Fachada PostgreSQL del motor de valoracion.
 *
 * `connect` abre un pool propio que `close` cierra; `fromPool` y `fromSession` usan un recurso del
 * host sin cerrarlo. Cada ejecucion de la unidad de trabajo abre una transaccion, fija
 * `app.company_id` de forma transaccion-local y arma repositorios ligados a esa transaccion.
 */
export class PgValuationDb implements CostingUnitOfWork {
  readonly unitOfWork: CostingUnitOfWork;
  readonly #session: PgSession;
  readonly #clock: Clock;
  readonly #idGenerator: IdGenerator;
  #owned: Pool | null;

  private constructor(session: PgSession, owned: Pool | null, options: ValuationDbOptions) {
    this.#session = session;
    this.#owned = owned;
    this.#clock = options.clock ?? { now: () => new Date() };
    this.#idGenerator = options.idGenerator ?? { newId: () => randomUUID() };
    this.unitOfWork = Object.freeze({
      run: <T>(scope: CompanyScope, work: (tx: CostingTransaction) => Promise<T>): Promise<T> =>
        this.run(scope, work),
      runReadOnly: <T>(
        scope: CompanyScope,
        work: (tx: CostingTransaction) => Promise<T>,
      ): Promise<T> => this.runReadOnly(scope, work),
    });
  }

  static connect(config: PoolConfig | string, options: ValuationDbOptions = {}): PgValuationDb {
    const pool = new Pool(typeof config === "string" ? { connectionString: config } : config);
    return new PgValuationDb(new PgSession(pool), pool, options);
  }

  static fromPool(pool: Pool, options: ValuationDbOptions = {}): PgValuationDb {
    return new PgValuationDb(new PgSession(pool), null, options);
  }

  static fromSession(session: PgSession, options: ValuationDbOptions = {}): PgValuationDb {
    return new PgValuationDb(session, null, options);
  }

  async run<T>(scope: CompanyScope, work: (tx: CostingTransaction) => Promise<T>): Promise<T> {
    const authorized = CompanyScope.from(scope);
    return this.#session.transaction(authorized, async (client) => {
      const tx = createCostingTransaction({
        client,
        companyId: authorized.companyId,
        clock: this.#clock,
        idGenerator: this.#idGenerator,
      });
      return work(tx);
    });
  }

  async runReadOnly<T>(
    scope: CompanyScope,
    work: (tx: CostingTransaction) => Promise<T>,
  ): Promise<T> {
    const authorized = CompanyScope.from(scope);
    return this.#session.readOnlyTransaction(authorized, async (client) => {
      const tx = createCostingTransaction({
        client,
        companyId: authorized.companyId,
        clock: this.#clock,
        idGenerator: this.#idGenerator,
        readOnly: true,
      });
      return work(tx);
    });
  }

  async close(): Promise<void> {
    const owned = this.#owned;
    this.#owned = null;
    await owned?.end();
  }
}
