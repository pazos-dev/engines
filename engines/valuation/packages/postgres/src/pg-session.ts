import { AsyncLocalStorage } from "node:async_hooks";
import { CompanyScope } from "@pazos-dev/valuation-core";
import type { Pool, PoolClient } from "pg";

import { ValuationPostgresError } from "./errors.js";

type TransactionMode = "write" | "readOnlySnapshot";

interface OpenTransaction {
  readonly client: PoolClient;
  readonly scope: CompanyScope;
  readonly mode: TransactionMode;
}

const READ_ONLY_SNAPSHOT_BEGIN = "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY";

// El contexto transaccional es del pool: dos sesiones sobre el mismo pool comparten la transaccion
// abierta y nunca ven clientes ajenos porque el AsyncLocalStorage separa cada pila asincrona.
const CONTEXTS = new WeakMap<Pool, AsyncLocalStorage<OpenTransaction>>();

function contextOf(pool: Pool): AsyncLocalStorage<OpenTransaction> {
  const known = CONTEXTS.get(pool);
  if (known !== undefined) {
    return known;
  }
  const created = new AsyncLocalStorage<OpenTransaction>();
  CONTEXTS.set(pool, created);
  return created;
}

/**
 * Canal de acceso a PostgreSQL del adaptador.
 *
 * Cada transaccion toma un cliente del pool, fija `app.company_id` con `set_config(..., true)` de
 * forma transaccion-local y lo libera al terminar (commit o rollback), asi la conexion reutilizada
 * no conserva el ambito de la empresa anterior. Una transaccion anidada con la misma empresa se une
 * a la exterior del mismo modo; cambiar de empresa o cruzar lectura instantanea y escritura falla
 * con error tipado.
 */
export class PgSession {
  readonly #pool: Pool;
  readonly #context: AsyncLocalStorage<OpenTransaction>;

  constructor(pool: Pool) {
    this.#pool = pool;
    this.#context = contextOf(pool);
  }

  get inTransaction(): boolean {
    return this.#context.getStore() !== undefined;
  }

  async transaction<T>(scope: CompanyScope, work: (client: PoolClient) => Promise<T>): Promise<T> {
    const resolved = CompanyScope.from(scope);
    const open = this.#context.getStore();

    if (open !== undefined) {
      if (open.scope.companyId !== resolved.companyId) {
        throw ValuationPostgresError.invalidScope(
          "cannot change the company scope inside an active transaction",
        );
      }
      if (open.mode === "readOnlySnapshot") {
        throw ValuationPostgresError.transactionModeConflict(
          "cannot run a write unit of work inside a read-only snapshot transaction",
        );
      }
      return work(open.client);
    }

    return this.#runTransaction(resolved, "write", "begin", work);
  }

  async readOnlyTransaction<T>(
    scope: CompanyScope,
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const resolved = CompanyScope.from(scope);
    const open = this.#context.getStore();

    if (open !== undefined) {
      if (open.scope.companyId !== resolved.companyId) {
        throw ValuationPostgresError.invalidScope(
          "cannot change the company scope inside an active transaction",
        );
      }
      if (open.mode === "write") {
        throw ValuationPostgresError.transactionModeConflict(
          "cannot open a read-only snapshot inside a write transaction",
        );
      }
      return work(open.client);
    }

    return this.#runTransaction(resolved, "readOnlySnapshot", READ_ONLY_SNAPSHOT_BEGIN, work);
  }

  async #runTransaction<T>(
    scope: CompanyScope,
    mode: TransactionMode,
    beginSql: string,
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.#pool.connect();
    let releaseError: Error | undefined;

    try {
      await client.query(beginSql);
      await client.query("select set_config('app.company_id', $1, true)", [scope.companyId]);
      const value = await this.#context.run({ client, scope, mode }, () => work(client));
      await client.query("commit");
      return value;
    } catch (error) {
      const rollback = await client
        .query("rollback")
        .catch((rollbackError: unknown) => rollbackError);
      if (rollback instanceof Error) {
        releaseError = rollback;
      }
      throw error;
    } finally {
      client.release(releaseError);
    }
  }
}
