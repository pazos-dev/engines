import { randomUUID } from "node:crypto";

import type { Clock, IdGenerator } from "@pazos-dev/treasury-core";
import { Pool } from "pg";
import type { PoolConfig } from "pg";

import { PgSession, PgUnitOfWork } from "./pg/index.js";

export interface TreasuryDbOptions {
  readonly clock?: Clock | undefined;
  readonly idGenerator?: IdGenerator | undefined;
}

const DEFAULT_CLOCK: Clock = { now: () => new Date() };
const DEFAULT_ID_GENERATOR: IdGenerator = { newId: () => randomUUID() };

/**
 * Fachada del adaptador PostgreSQL de Treasury sobre un pool y una sesion.
 *
 * `connect` abre un pool propio que `close` cierra; `fromSession` comparte una sesion ya creada con
 * el host para unir transacciones anidadas. Cada unidad de trabajo fija `app.company_id` de forma
 * transaccion-local a partir del `CompanyScope`; no hay operaciones de negocio fuera de una UoW.
 */
export class TreasuryDb {
  readonly session: PgSession;
  readonly unitOfWork: PgUnitOfWork;
  readonly #owned: Pool | null;

  private constructor(session: PgSession, owned: Pool | null, options: TreasuryDbOptions) {
    this.session = session;
    this.unitOfWork = new PgUnitOfWork(session, {
      clock: options.clock ?? DEFAULT_CLOCK,
      idGenerator: options.idGenerator ?? DEFAULT_ID_GENERATOR,
    });
    this.#owned = owned;
    Object.freeze(this);
  }

  static connect(config: PoolConfig | string, options: TreasuryDbOptions = {}): TreasuryDb {
    const poolConfig: PoolConfig =
      typeof config === "string" ? { connectionString: config } : config;
    const pool = new Pool(poolConfig);
    return new TreasuryDb(new PgSession(pool), pool, options);
  }

  static fromSession(session: PgSession, options: TreasuryDbOptions = {}): TreasuryDb {
    return new TreasuryDb(session, null, options);
  }

  async close(): Promise<void> {
    const owned = this.#owned;
    if (owned !== null) {
      await owned.end();
    }
  }
}
