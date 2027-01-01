import { randomUUID } from "node:crypto";

import { CompanyScope } from "@pazos-dev/workorder-core";
import type { StoredOutboxMessage } from "@pazos-dev/workorder-core";
import { Pool } from "pg";
import type { PoolConfig } from "pg";

import type { TransactionOptions } from "./orders/index.js";
import { selectOutboxMessages } from "./outbox/index.js";
import { PgSession, PgUnitOfWork } from "./pg/index.js";

export type WorkOrderDbOptions = Pick<TransactionOptions, "clock"> &
  Partial<Pick<TransactionOptions, "idGenerator">>;

/**
 * Fachada del adaptador sobre un pool y una sesion. `connect` abre un pool propio que `close`
 * cierra; `fromSession` comparte la sesion del host. El reloj es obligatorio: el motor no tiene uno
 * propio (S30).
 */
export class WorkOrderDb {
  readonly session: PgSession;
  readonly unitOfWork: PgUnitOfWork;
  readonly #owned: Pool | null;

  private constructor(session: PgSession, owned: Pool | null, options: WorkOrderDbOptions) {
    this.session = session;
    this.unitOfWork = new PgUnitOfWork(session, {
      clock: options.clock,
      idGenerator: options.idGenerator ?? { newId: () => randomUUID() },
    });
    this.#owned = owned;
    Object.freeze(this);
  }

  static connect(config: PoolConfig | string, options: WorkOrderDbOptions): WorkOrderDb {
    const pool = new Pool(typeof config === "string" ? { connectionString: config } : config);
    return new WorkOrderDb(new PgSession(pool), pool, options);
  }

  static fromSession(session: PgSession, options: WorkOrderDbOptions): WorkOrderDb {
    return new WorkOrderDb(session, null, options);
  }

  /** Los mensajes confirmados de la empresa, como en el adaptador en memoria. */
  listOutboxMessages(scope: CompanyScope): Promise<readonly StoredOutboxMessage[]> {
    const resolved = CompanyScope.from(scope);
    return this.session.readTransaction(resolved, () => selectOutboxMessages(this.session));
  }

  async close(): Promise<void> {
    await this.#owned?.end();
  }
}
