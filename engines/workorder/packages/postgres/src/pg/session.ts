import { AsyncLocalStorage } from "node:async_hooks";

import { CompanyScope } from "@pazos-dev/workorder-core";
import type { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";

import { WorkOrderPostgresError } from "../errors.js";

interface OpenTransaction {
  readonly client: PoolClient;
  readonly scope: CompanyScope;
}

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
 * a la exterior; cambiarla por dentro falla con `CompanyScopeMismatchError`. `readTransaction` abre
 * `REPEATABLE READ READ ONLY` para que las consultas compuestas vean una foto estable y no escriban.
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

  get scope(): CompanyScope | null {
    return this.#context.getStore()?.scope ?? null;
  }

  requireScope(): CompanyScope {
    const open = this.#context.getStore();
    if (open === undefined) {
      throw WorkOrderPostgresError.scopeRequired();
    }
    return open.scope;
  }

  async query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>> {
    const open = this.#context.getStore();
    if (open === undefined) {
      throw WorkOrderPostgresError.scopeRequired();
    }
    return values === undefined ? open.client.query<R>(text) : open.client.query<R>(text, values);
  }

  async transaction<T>(scope: CompanyScope, work: () => Promise<T>): Promise<T> {
    return this.#execute(scope, "begin", work);
  }

  async readTransaction<T>(scope: CompanyScope, work: () => Promise<T>): Promise<T> {
    return this.#execute(scope, "begin isolation level repeatable read read only", work);
  }

  async #execute<T>(scope: CompanyScope, begin: string, work: () => Promise<T>): Promise<T> {
    const resolved = CompanyScope.from(scope);
    const open = this.#context.getStore();

    if (open !== undefined) {
      if (open.scope.companyId !== resolved.companyId) {
        throw WorkOrderPostgresError.scopeMismatch();
      }
      return work();
    }

    const client = await this.#pool.connect();
    let releaseError: Error | undefined;

    try {
      await client.query(begin);
      await client.query("select set_config('app.company_id', $1, true)", [resolved.companyId]);
      const value = await this.#context.run({ client, scope: resolved }, work);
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
