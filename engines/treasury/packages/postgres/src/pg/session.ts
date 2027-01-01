import { AsyncLocalStorage } from "node:async_hooks";

import { CompanyScope, CompanyScopeError } from "@pazos-dev/treasury-core";
import type { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";

import { TreasuryPostgresError } from "../errors.js";

type TransactionMode = "write" | "read";

interface OpenTransaction {
  readonly client: PoolClient;
  readonly scope: CompanyScope;
  readonly mode: TransactionMode;
  // Las tareas que sobreviven a la transaccion conservan este contexto aunque el cliente ya haya
  // vuelto al pool.
  closed: boolean;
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
 * no conserva el ambito de la empresa anterior. Una transaccion anidada con la misma empresa
 * y el mismo modo se une a la exterior; cambiar de empresa por dentro falla con
 * `CompanyScopeMismatchError` y cruzar lectura y escritura con `TransactionModeConflictError`.
 * `readTransaction` abre `REPEATABLE READ READ ONLY` para que las consultas compuestas vean una foto
 * estable y no escriban. Usar el contexto despues de cerrada la transaccion falla con
 * `TransactionClosedError`.
 */
export class PgSession {
  readonly #pool: Pool;
  readonly #context: AsyncLocalStorage<OpenTransaction>;

  constructor(pool: Pool) {
    this.#pool = pool;
    this.#context = contextOf(pool);
  }

  get inTransaction(): boolean {
    return this.scope !== null;
  }

  get scope(): CompanyScope | null {
    const open = this.#context.getStore();
    return open === undefined || open.closed ? null : open.scope;
  }

  requireScope(): CompanyScope {
    return this.#requireOpen().scope;
  }

  async query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>> {
    const open = this.#requireOpen();
    return values === undefined ? open.client.query<R>(text) : open.client.query<R>(text, values);
  }

  async transaction<T>(scope: CompanyScope, work: () => Promise<T>): Promise<T> {
    return this.#execute(scope, "write", "begin", work);
  }

  async readTransaction<T>(scope: CompanyScope, work: () => Promise<T>): Promise<T> {
    return this.#execute(scope, "read", "begin isolation level repeatable read read only", work);
  }

  #requireOpen(): OpenTransaction {
    const open = this.#context.getStore();
    if (open === undefined) {
      throw CompanyScopeError.required();
    }
    if (open.closed) {
      throw TreasuryPostgresError.transactionClosed();
    }
    return open;
  }

  async #execute<T>(
    scope: CompanyScope,
    mode: TransactionMode,
    begin: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const resolved = CompanyScope.from(scope);
    const open = this.#context.getStore();

    if (open !== undefined) {
      if (open.closed) {
        throw TreasuryPostgresError.transactionClosed();
      }
      if (open.scope.companyId !== resolved.companyId) {
        throw CompanyScopeError.mismatch(open.scope.companyId, resolved.companyId);
      }
      if (open.mode !== mode) {
        throw TreasuryPostgresError.transactionModeConflict(open.mode, mode);
      }
      return work();
    }

    const client = await this.#pool.connect();
    const transaction: OpenTransaction = { client, scope: resolved, mode, closed: false };
    let releaseError: Error | undefined;

    try {
      await client.query(begin);
      await client.query("select set_config('app.company_id', $1, true)", [resolved.companyId]);
      const value = await this.#context.run(transaction, work);
      transaction.closed = true;
      await client.query("commit");
      return value;
    } catch (error) {
      transaction.closed = true;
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
