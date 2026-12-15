import { AsyncLocalStorage } from "node:async_hooks";
import type { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";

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

/**
 * El canal de acceso a PostgreSQL del adaptador.
 *
 * Los puertos del core no reciben un handle de transaccion: piden una operacion y esperan que sea
 * atomica. El cliente de la transaccion en curso viaja por `AsyncLocalStorage`, asi que un repositorio
 * se une a la transaccion que abrio la unidad de trabajo sin cambiar ninguna firma del puerto.
 *
 * Fuera de una transaccion cada sentencia corre en una conexion del pool y es su propia transaccion
 * implicita. Eso alcanza para una lectura suelta y **no** alcanza para dos escrituras que el core
 * documento como atomicas: `Register` (usuario + credencial), `Login` (revocar la anterior + insertar
 * la nueva) y `AcceptInvitation` (usuario, desafio, invitacion y membresia) se componen con
 * `transaction` o con `PgCompanyUnitOfWork.run`, que es lo que las vuelve todo o nada.
 */
export class PgDatabase {
  readonly #pool: Pool;
  readonly #current: AsyncLocalStorage<PoolClient>;

  constructor(pool: Pool) {
    this.#pool = pool;
    this.#current = contextOf(pool);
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

    return client === undefined ? this.#pool.query<R>(text, values) : client.query<R>(text, values);
  }

  /**
   * Abre una transaccion, corre el trabajo y commitea; cualquier error hace `rollback` y se propaga.
   *
   * Una transaccion anidada se une a la de afuera: los repositorios no reciben un handle, asi que dos
   * transacciones en la misma pila serian dos bases distintas para el mismo trabajo. La de afuera es la
   * que decide si lo escrito alguna vez existe, y ese es justamente el punto del adaptador.
   *
   * El `rollback` del `catch` no tapa el error original y el `finally` devuelve la conexion al pool
   * aunque el `commit` falle: sin eso, unos cuantos errores dejan el pool sin conexiones.
   */
  async transaction<T>(work: () => Promise<T>): Promise<T> {
    if (this.inTransaction) {
      return work();
    }

    const client = await this.#pool.connect();

    try {
      await client.query("begin");
      const value = await this.#current.run(client, work);
      await client.query("commit");

      return value;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}
