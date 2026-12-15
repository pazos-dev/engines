import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

import { Client, Pool } from "pg";

export const ADMIN_DATABASE_URL =
  process.env.IDENTITY_BENCH_DATABASE_URL ??
  process.env.IDENTITY_TEST_DATABASE_URL ??
  "postgres://postgres@127.0.0.1:5432/postgres";

function urlFor(name) {
  const url = new URL(ADMIN_DATABASE_URL);
  url.pathname = `/${name}`;
  return url.toString();
}

/**
 * Crea una base descartable en el servidor configurado, corre `work` contra ella y la borra con
 * `WITH (FORCE)` al terminar, haya pasado lo que haya pasado. No se reutiliza ninguna base entre
 * corridas: `identity_bench_<pid>_<hex>` es siempre nueva.
 */
export async function withDisposableDatabase(work) {
  const name = `identity_bench_${process.pid}_${randomBytes(4).toString("hex")}`;
  const admin = new Client({ connectionString: ADMIN_DATABASE_URL });
  await admin.connect();

  try {
    await admin.query(`CREATE DATABASE ${name}`);
    return await work({ name, url: urlFor(name) });
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {});
    await admin.end().catch(() => {});
  }
}

export function createPool(url, max) {
  return new Pool({ connectionString: url, max });
}

/** Cuenta consultas por llamada con AsyncLocalStorage, sin depender de que la concurrencia sea 1. */
export function instrumentPool(pool) {
  const contexts = new AsyncLocalStorage();
  let outsideQueries = 0;

  pool.on("connect", (client) => {
    const original = client.query.bind(client);

    client.query = (...args) => {
      const store = contexts.getStore();

      if (store === undefined) {
        outsideQueries += 1;
      } else {
        store.queries += 1;
      }

      return original(...args);
    };
  });

  return {
    async measure(work) {
      const store = { queries: 0 };
      const value = await contexts.run(store, work);
      return { value, queries: store.queries };
    },
    outsideQueries: () => outsideQueries,
    resetOutside: () => {
      outsideQueries = 0;
    },
  };
}

export async function databaseSize(queryable) {
  const { rows } = await queryable.query(
    "select pg_database_size(current_database())::bigint as bytes",
  );

  return Number(rows[0].bytes);
}

export async function postgresSettings(queryable) {
  const version = await queryable.query("select version() as version");
  const fsync = await queryable.query("show fsync");
  const synchronousCommit = await queryable.query("show synchronous_commit");

  return {
    version: version.rows[0].version.split(" on ")[0],
    fsync: fsync.rows[0].fsync,
    synchronousCommit: synchronousCommit.rows[0].synchronous_commit,
  };
}

/** Muestrea cada 50 ms cuantas conexiones esperan lock en esta base. */
export async function startLockMonitor(url, databaseName) {
  const client = new Client({ connectionString: url });
  await client.connect();

  const state = { samples: 0, samplesWithWait: 0, maxLocksWaiting: 0, maxSessionsWaiting: 0 };
  let busy = false;

  const timer = setInterval(async () => {
    if (busy) {
      return;
    }

    busy = true;

    try {
      const { rows } = await client.query(
        `select
           (select count(*)::int from pg_locks l
              join pg_database d on d.oid = l.database
             where not l.granted and d.datname = $1) as locks_waiting,
           (select count(*)::int from pg_stat_activity a
             where a.datname = $1 and a.wait_event_type = 'Lock') as sessions_waiting`,
        [databaseName],
      );
      const row = rows[0];
      const locksWaiting = Number(row.locks_waiting);
      const sessionsWaiting = Number(row.sessions_waiting);

      state.samples += 1;

      if (locksWaiting > 0 || sessionsWaiting > 0) {
        state.samplesWithWait += 1;
      }

      state.maxLocksWaiting = Math.max(state.maxLocksWaiting, locksWaiting);
      state.maxSessionsWaiting = Math.max(state.maxSessionsWaiting, sessionsWaiting);
    } catch {
      // El monitor no puede tumbar la corrida; una muestra perdida no cambia el resultado medido.
    } finally {
      busy = false;
    }
  }, 50);

  return {
    state,
    async stop() {
      clearInterval(timer);
      await client.end().catch(() => {});
    },
  };
}
