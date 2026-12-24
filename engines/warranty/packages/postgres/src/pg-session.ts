import { AsyncLocalStorage } from "node:async_hooks";
import { PolicyApplicationError } from "@pazos-dev/warranty-core";
import type { CompanyScope } from "@pazos-dev/warranty-core";
import type { Pool, PoolClient } from "pg";

interface OpenTransaction {
  readonly client: PoolClient;
  readonly scope: CompanyScope;
}

/**
 * Canal de acceso a PostgreSQL del adaptador.
 *
 * Cada transaccion toma un cliente del pool, fija `app.company_id` con `set_config(..., true)` de
 * forma transaccion-local y lo libera al terminar (commit o rollback), asi la conexion reutilizada
 * no conserva el ambito de la empresa anterior. Una transaccion anidada con la misma empresa se une
 * a la exterior; cambiarla por dentro falla con `WarrantyCompanyScopeMismatchError`.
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
      if (!open.scope.equals(scope)) {
        throw PolicyApplicationError.scopeMismatch();
      }
      return work();
    }

    const client = await this.#pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('app.company_id', $1, true)", [scope.companyId]);
      const result = await this.#open.run({ client, scope }, work);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async withCompany<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    return this.transaction(this.#scope, async () => {
      const open = this.#open.getStore();
      if (open === undefined) {
        throw PolicyApplicationError.invalidCommand("unit of work requires an open transaction");
      }
      return work(open.client);
    });
  }
}
