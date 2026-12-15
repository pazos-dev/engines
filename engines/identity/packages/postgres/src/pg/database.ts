import { AsyncLocalStorage } from "node:async_hooks";
import type { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";

import {
  classifyDatabaseError,
  DatabaseConfigurationError,
  TransientDatabaseError,
} from "./errors.js";

/**
 * El contexto de transaccion es **del pool**, no del objeto que lo envuelve.
 *
 * Dos `PgDatabase` sobre el mismo pool son el mismo canal, y un repositorio construido con otra
 * instancia tiene que ver la transaccion que abrio la unidad de trabajo. Si el contexto viviera en cada
 * objeto, armar el adaptador con dos instancias dejaria las escrituras en autocommit y la atomicidad
 * desapareceria sin que nada falle: asi se rompe D16 sin tocar una linea de SQL.
 */
const CONTEXTS = new WeakMap<Pool, AsyncLocalStorage<PoolClient>>();

function contextOf(pool: Pool): AsyncLocalStorage<PoolClient> {
  const known = CONTEXTS.get(pool);

  if (known !== undefined) {
    return known;
  }

  const created = new AsyncLocalStorage<PoolClient>();
  CONTEXTS.set(pool, created);

  return created;
}

const MAX_RETRY_ATTEMPTS = 10;
const DEFAULT_RETRY_BASE_DELAY_MS = 25;
const DEFAULT_RETRY_MAX_DELAY_MS = 250;

/** Opciones del canal de PostgreSQL; el pool y su ciclo de vida siguen siendo del host (S13). */
export interface PgDatabaseOptions {
  /** `statement_timeout` en milisegundos; ausente deja el valor del servidor o del pool. */
  readonly statementTimeoutMs?: number | undefined;
  /** `lock_timeout` en milisegundos; ausente deja el valor del servidor o del pool. */
  readonly lockTimeoutMs?: number | undefined;
}

/**
 * Reintento acotado de errores transitorios (S13/A13).
 *
 * Solo se aplica cuando el llamador lo pide explicitamente en `transaction` y la operacion es
 * idempotente: la transaccion completa se vuelve a ejecutar despues de que PostgreSQL la deshizo, asi
 * que un closure con efectos externos no puede usarlo sin pensarlo.
 */
export interface PgRetryOptions {
  readonly maxAttempts: number;
  readonly baseDelayMs?: number | undefined;
  readonly maxDelayMs?: number | undefined;
}

export interface PgTransactionOptions {
  readonly retryTransient?: PgRetryOptions | undefined;
}

interface ResolvedRetry {
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
}

function validateTimeout(name: string, value: number | undefined): void {
  if (value !== undefined && (!Number.isInteger(value) || value <= 0)) {
    throw new DatabaseConfigurationError(`${name} must be a positive integer in milliseconds`);
  }
}

function resolveRetry(options: PgRetryOptions | undefined): ResolvedRetry | undefined {
  if (options === undefined) {
    return undefined;
  }

  if (
    !Number.isInteger(options.maxAttempts) ||
    options.maxAttempts < 1 ||
    options.maxAttempts > MAX_RETRY_ATTEMPTS
  ) {
    throw new DatabaseConfigurationError(
      `retryTransient.maxAttempts must be an integer between 1 and ${MAX_RETRY_ATTEMPTS}`,
    );
  }

  const baseDelayMs = options.baseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
  const maxDelayMs = options.maxDelayMs ?? Math.max(baseDelayMs, DEFAULT_RETRY_MAX_DELAY_MS);

  if (!Number.isFinite(baseDelayMs) || baseDelayMs < 0) {
    throw new DatabaseConfigurationError(
      "retryTransient.baseDelayMs must be a non-negative number",
    );
  }

  if (!Number.isFinite(maxDelayMs) || maxDelayMs < baseDelayMs) {
    throw new DatabaseConfigurationError(
      "retryTransient.maxDelayMs must be a finite number not smaller than baseDelayMs",
    );
  }

  return { maxAttempts: options.maxAttempts, baseDelayMs, maxDelayMs };
}

function wait(milliseconds: number): Promise<void> {
  if (milliseconds <= 0) {
    return Promise.resolve();
  }

  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/**
 * El canal de acceso a PostgreSQL del adaptador.
 *
 * Los puertos del core no reciben un handle de transaccion: piden una operacion y esperan que sea
 * atomica. El cliente de la transaccion en curso viaja por `AsyncLocalStorage`, asi que un repositorio
 * se une a la transaccion que abrio la unidad de trabajo sin cambiar ninguna firma del puerto.
 * El pool y su configuracion son del host; este objeto no crea pools ni conexiones por caso de uso
 * (S13).
 *
 * Fuera de una transaccion cada sentencia corre en una conexion del pool y es su propia transaccion
 * implicita. Eso alcanza para una lectura suelta y **no** alcanza para dos escrituras que el core
 * documento como atomicas: `Register` (usuario + credencial), `Login` (revocar la anterior + insertar
 * la nueva) y `AcceptInvitation` (usuario, desafio, invitacion y membresia) se componen con
 * `transaction` o con `PgCompanyUnitOfWork.run`, que es lo que las vuelve todo o nada.
 *
 * `statementTimeoutMs` y `lockTimeoutMs` se aplican como configuracion local de cada transaccion (y
 * de cada lectura suelta envuelta para la ocasion): asi no quedan pegados en la conexion que despues
 * vuelve al pool del host. Los errores de timeout y los transitorios (`40001`, `40P01`) salen
 * clasificados con nombre; el resto conserva su SQLSTATE original.
 */
export class PgDatabase {
  readonly #pool: Pool;
  readonly #current: AsyncLocalStorage<PoolClient>;
  readonly #statementTimeoutMs: number | undefined;
  readonly #lockTimeoutMs: number | undefined;
  readonly #hasTimeouts: boolean;

  constructor(pool: Pool, options: PgDatabaseOptions = {}) {
    validateTimeout("statementTimeoutMs", options.statementTimeoutMs);
    validateTimeout("lockTimeoutMs", options.lockTimeoutMs);

    this.#pool = pool;
    this.#current = contextOf(pool);
    this.#statementTimeoutMs = options.statementTimeoutMs;
    this.#lockTimeoutMs = options.lockTimeoutMs;
    this.#hasTimeouts =
      options.statementTimeoutMs !== undefined || options.lockTimeoutMs !== undefined;
  }

  /** Si hay una transaccion abierta en esta pila. */
  get inTransaction(): boolean {
    return this.#current.getStore() !== undefined;
  }

  /**
   * Corre una sentencia en la conexion de la transaccion en curso, o en una del pool si no hay una.
   *
   * Los valores van siempre por parametro: el adaptador no interpola un solo valor en el texto de la
   * sentencia.
   */
  async query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values: unknown[] = [],
  ): Promise<QueryResult<R>> {
    const client = this.#current.getStore();

    if (client !== undefined) {
      try {
        return await client.query<R>(text, values);
      } catch (error) {
        throw classifyDatabaseError(error);
      }
    }

    if (!this.#hasTimeouts) {
      try {
        return await this.#pool.query<R>(text, values);
      } catch (error) {
        throw classifyDatabaseError(error);
      }
    }

    return this.#queryStandalone<R>(text, values);
  }

  /**
   * Abre una transaccion, corre el trabajo y commitea; cualquier error hace `rollback` y se propaga.
   *
   * **Transacciones anidadas (A13):** una llamada a `transaction` adentro de otra se une a la de
   * afuera, sin savepoint. No abre una segunda conexion ni commitea por su cuenta: lo que escribe
   * queda pendiente hasta el commit de la transaccion exterior, y si el error se propaga el rollback
   * exterior deshace todo. Como no hay savepoint, un error atrapado por el trabajo exterior no
   * deshace lo que la llamada interna ya escribio; la politica es explicita y no finge aislamiento
   * que PostgreSQL no puede dar sin `SAVEPOINT`. Las opciones de reintento solo se aplican en la
   * transaccion exterior.
   *
   * El `rollback` del `catch` no tapa el error original y el `finally` devuelve la conexion al pool
   * aunque el `commit` o el `rollback` fallen: si el servidor dejo la conexion rota se libera con el
   * error para que el pool la descarte. El reintento de errores transitorios es opcional y acotado
   * (`retryTransient.maxAttempts`): solo se aplica a `TransientDatabaseError` y nunca a un error no
   * transitorio.
   */
  async transaction<T>(work: () => Promise<T>, options: PgTransactionOptions = {}): Promise<T> {
    if (this.inTransaction) {
      return work();
    }

    const retry = resolveRetry(options.retryTransient);
    const maxAttempts = retry?.maxAttempts ?? 1;
    let attempt = 1;

    for (;;) {
      try {
        return await this.#transactionOnce(work);
      } catch (error) {
        if (
          retry === undefined ||
          !(error instanceof TransientDatabaseError) ||
          attempt >= maxAttempts
        ) {
          throw error;
        }

        await wait(Math.min(retry.baseDelayMs * 2 ** (attempt - 1), retry.maxDelayMs));
        attempt += 1;
      }
    }
  }

  async #transactionOnce<T>(work: () => Promise<T>): Promise<T> {
    const client = await this.#pool.connect();
    let releaseError: Error | undefined;

    try {
      await client.query("begin");
      await this.#applyTimeouts(client);
      const value = await this.#current.run(client, work);
      await client.query("commit");

      return value;
    } catch (error) {
      const classified = classifyDatabaseError(error);
      const rollback = await client
        .query("rollback")
        .catch((rollbackError: unknown) => rollbackError);

      if (rollback instanceof Error) {
        releaseError = rollback;
      }

      throw classified;
    } finally {
      client.release(releaseError);
    }
  }

  async #queryStandalone<R extends QueryResultRow>(
    text: string,
    values: unknown[],
  ): Promise<QueryResult<R>> {
    const client = await this.#pool.connect();
    let releaseError: Error | undefined;

    try {
      await client.query("begin");
      await this.#applyTimeouts(client);
      const result = await client.query<R>(text, values);
      await client.query("commit");

      return result;
    } catch (error) {
      const classified = classifyDatabaseError(error);
      const rollback = await client
        .query("rollback")
        .catch((rollbackError: unknown) => rollbackError);

      if (rollback instanceof Error) {
        releaseError = rollback;
      }

      throw classified;
    } finally {
      client.release(releaseError);
    }
  }

  async #applyTimeouts(client: PoolClient): Promise<void> {
    const settings: readonly (readonly [string, string])[] = [
      ...(this.#statementTimeoutMs === undefined
        ? []
        : [["statement_timeout", String(this.#statementTimeoutMs)] as const]),
      ...(this.#lockTimeoutMs === undefined
        ? []
        : [["lock_timeout", String(this.#lockTimeoutMs)] as const]),
    ];

    for (const [name, value] of settings) {
      await client.query("select set_config($1, $2, true)", [name, value]);
    }
  }
}
