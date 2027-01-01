import { AsyncLocalStorage } from "node:async_hooks";

import { CompanyScope } from "@pazos-dev/workorder-core";
import type { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";

import { WorkOrderPostgresError } from "../errors.js";

type TransactionMode = "write" | "readOnlySnapshot";

interface OpenTransaction {
  readonly client: PoolClient;
  readonly scope: CompanyScope;
  readonly mode: TransactionMode;
  /** El contexto sobrevive en callbacks pendientes: cerrada, no vuelve a tocar su cliente. */
  closed: boolean;
}

const BEGIN: Readonly<Record<TransactionMode, string>> = {
  write: "begin",
  readOnlySnapshot: "begin isolation level repeatable read read only",
};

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
 * a la exterior; cambiar de empresa falla con `CompanyScopeMismatchError` y escribir dentro de una
 * lectura con `TransactionModeMismatchError`. `readTransaction` abre `REPEATABLE READ READ ONLY`
 * para que las consultas compuestas vean una foto estable y no escriban; dentro de una escritura usa
 * la transaccion abierta y ve lo que todavia no se confirmo. Terminada la transaccion, lo que quedo
 * pendiente en su contexto falla con `CompanyScopeRequiredError`.
 */
export class PgSession {
  readonly #pool: Pool;
  readonly #context: AsyncLocalStorage<OpenTransaction>;

  constructor(pool: Pool) {
    this.#pool = pool;
    this.#context = contextOf(pool);
  }

  get inTransaction(): boolean {
    return this.#open() !== undefined;
  }

  get scope(): CompanyScope | null {
    return this.#open()?.scope ?? null;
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
    return this.#execute(scope, "write", work);
  }

  async readTransaction<T>(scope: CompanyScope, work: () => Promise<T>): Promise<T> {
    return this.#execute(scope, "readOnlySnapshot", work);
  }

  #open(): OpenTransaction | undefined {
    const open = this.#context.getStore();
    return open?.closed === false ? open : undefined;
  }

  #requireOpen(): OpenTransaction {
    const open = this.#open();
    if (open === undefined) {
      throw WorkOrderPostgresError.scopeRequired();
    }
    return open;
  }

  async #execute<T>(
    scope: CompanyScope,
    mode: TransactionMode,
    work: () => Promise<T>,
  ): Promise<T> {
    const resolved = CompanyScope.from(scope);

    // Anidada: dentro de un contexto ya cerrado no se une ni abre otra.
    if (this.#context.getStore() !== undefined) {
      const open = this.#requireOpen();
      if (open.scope.companyId !== resolved.companyId) {
        throw WorkOrderPostgresError.scopeMismatch();
      }
      // Una lectura se une a la escritura; escribir dentro de una lectura no.
      if (mode === "write" && open.mode !== mode) {
        throw WorkOrderPostgresError.modeMismatch();
      }
      return work();
    }

    const client = await this.#pool.connect();
    const transaction: OpenTransaction = { client, scope: resolved, mode, closed: false };
    let releaseError: Error | boolean | undefined;

    try {
      await client.query(BEGIN[mode]);
      await client.query("select set_config('app.company_id', $1, true)", [resolved.companyId]);
      const value = await this.#context.run(transaction, work);
      transaction.closed = true;
      await client.query("commit");
      return value;
    } catch (error) {
      transaction.closed = true;
      try {
        await client.query("rollback");
      } catch (rollbackError) {
        // Sin rollback confirmado la conexion se descarta en vez de volver al pool.
        releaseError = rollbackError instanceof Error ? rollbackError : true;
      }
      throw error;
    } finally {
      client.release(releaseError);
    }
  }
}
