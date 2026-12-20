import type { PricingCompanyScope } from "@pazos-dev/pricing-core";
import type { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";

import { PricingPostgresError } from "./errors.js";

export interface PricingQueryable {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<T>>;
}

export interface CompanyExecutor {
  readonly scope: PricingCompanyScope;
  withCompany<T>(work: (client: PricingQueryable) => Promise<T>): Promise<T>;
  transaction<T>(work: (client: PricingQueryable) => Promise<T>): Promise<T>;
}

export function createExecutor(
  source: Pool | PoolClient,
  scope: PricingCompanyScope,
  sharedTransaction: boolean,
): CompanyExecutor {
  return sharedTransaction
    ? new SharedTransactionExecutor(source as PoolClient, scope)
    : new PoolExecutor(source as Pool, scope);
}

class PoolExecutor implements CompanyExecutor {
  readonly scope: PricingCompanyScope;
  readonly #pool: Pool;

  constructor(pool: Pool, scope: PricingCompanyScope) {
    this.#pool = pool;
    this.scope = scope;
  }

  withCompany<T>(work: (client: PricingQueryable) => Promise<T>): Promise<T> {
    return this.#transaction(work);
  }

  transaction<T>(work: (client: PricingQueryable) => Promise<T>): Promise<T> {
    return this.#transaction(work);
  }

  async #transaction<T>(work: (client: PricingQueryable) => Promise<T>): Promise<T> {
    const client = await this.#pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('app.company_id', $1, true)", [this.scope.companyId]);
      const result = await work(client as PricingQueryable);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}

class SharedTransactionExecutor implements CompanyExecutor {
  readonly scope: PricingCompanyScope;
  readonly #client: PoolClient;

  constructor(client: PoolClient, scope: PricingCompanyScope) {
    this.#client = client;
    this.scope = scope;
  }

  async withCompany<T>(work: (client: PricingQueryable) => Promise<T>): Promise<T> {
    await this.#assertContext();
    return work(this.#client as PricingQueryable);
  }

  async transaction<T>(work: (client: PricingQueryable) => Promise<T>): Promise<T> {
    await this.#assertContext();
    const client = this.#client as PricingQueryable;
    await client.query("savepoint pricing_unit_of_work");
    try {
      const result = await work(client);
      await client.query("release savepoint pricing_unit_of_work");
      return result;
    } catch (error) {
      await client.query("rollback to savepoint pricing_unit_of_work").catch(() => undefined);
      await client.query("release savepoint pricing_unit_of_work").catch(() => undefined);
      throw error;
    }
  }

  async #assertContext(): Promise<void> {
    const { rows } = await this.#client.query<{ company: string | null }>(
      "select current_setting('app.company_id', true) as company",
    );
    if (rows[0]?.company !== this.scope.companyId) {
      throw PricingPostgresError.invalidScope(
        "shared transaction company context does not match the adapter scope",
      );
    }
  }
}
