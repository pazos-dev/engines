import { AsyncLocalStorage } from "node:async_hooks";
import { PolicyApplicationError } from "@pazos-dev/warranty-core/internal";
import type { CompanyScope } from "@pazos-dev/warranty-core/internal";
import type { Pool, PoolClient } from "pg";

import { WarrantyPostgresError } from "./errors.js";

type TransactionMode = "write" | "readOnlySnapshot";

interface OpenTransaction {
  readonly client: PoolClient;
  readonly scope: CompanyScope;
  readonly mode: TransactionMode;
  closed: boolean;
}

const READ_SNAPSHOT_BEGIN = "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;";

/**
 * Canal de acceso a PostgreSQL del adaptador.
 *
 * Cada transaccion toma un cliente del pool, fija `app.company_id` con `set_config(..., true)` de
 * forma transaccion-local y lo libera al terminar (commit o rollback), asi la conexion reutilizada
 * no conserva el ambito de la empresa anterior. Una transaccion anidada con la misma empresa se une
 * a la exterior del mismo modo; cambiar ambito o cruzar lectura instantanea y escritura falla con
 * un error tipado.
 */
export class PgSession {
  readonly #pool: Pool;
  readonly #scope: CompanyScope;
  readonly #open = new AsyncLocalStorage<OpenTransaction>();

  constructor(pool: Pool, scope: CompanyScope) {
    this.#pool = pool;
    this.#scope = scope;
  }

  async transaction<T>(scope: CompanyScope, work: () => Promise<T>): Promise<T> {
    const open = this.#open.getStore();

    if (open !== undefined) {
      if (open.closed) {
        throw PolicyApplicationError.invalidCommand("unit of work transaction is closed");
      }
      if (!open.scope.equals(scope)) {
        throw PolicyApplicationError.scopeMismatch();
      }
      if (open.mode === "readOnlySnapshot") {
        throw WarrantyPostgresError.writeInReadSnapshot();
      }
      return work();
    }

    return this.#runTransaction(scope, "write", "begin", work);
  }

  async readSnapshot<T>(work: () => Promise<T>): Promise<T> {
    const open = this.#open.getStore();

    if (open !== undefined) {
      if (open.closed) {
        throw PolicyApplicationError.invalidCommand("unit of work transaction is closed");
      }
      if (!open.scope.equals(this.#scope)) {
        throw PolicyApplicationError.scopeMismatch();
      }
      if (open.mode === "readOnlySnapshot") {
        return work();
      }
      throw WarrantyPostgresError.readSnapshotConflict();
    }

    return this.#runTransaction(this.#scope, "readOnlySnapshot", READ_SNAPSHOT_BEGIN, work);
  }

  async withCompany<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const open = this.#open.getStore();
    if (open !== undefined) {
      if (open.closed) {
        throw PolicyApplicationError.invalidCommand("unit of work transaction is closed");
      }
      if (!open.scope.equals(this.#scope)) {
        throw PolicyApplicationError.scopeMismatch();
      }
      return work(open.client);
    }

    return this.#runTransaction(this.#scope, "write", "begin", async () => {
      const opened = this.#open.getStore();
      if (opened === undefined || opened.closed) {
        throw PolicyApplicationError.invalidCommand("unit of work requires an open transaction");
      }
      return work(opened.client);
    });
  }

  async #runTransaction<T>(
    scope: CompanyScope,
    mode: TransactionMode,
    beginSql: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const client = await this.#pool.connect();
    const transaction: OpenTransaction = { client, scope, mode, closed: false };
    let discarded = false;
    try {
      await client.query(beginSql);
      await client.query("select set_config('app.company_id', $1, true)", [scope.companyId]);
      const result = await this.#open.run(transaction, work);
      transaction.closed = true;
      await client.query("commit");
      return result;
    } catch (error) {
      transaction.closed = true;
      try {
        await client.query("rollback");
      } catch (rollbackError) {
        // Si el rollback no se puede confirmar, la conexion se descarta en vez de volver al pool
        // compartido con una transaccion en estado desconocido.
        discarded = true;
        client.release(rollbackError instanceof Error ? rollbackError : true);
      }
      throw error;
    } finally {
      transaction.closed = true;
      if (!discarded) {
        client.release();
      }
    }
  }
}
