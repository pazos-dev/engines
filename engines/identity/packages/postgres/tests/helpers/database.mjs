import { randomBytes } from "node:crypto";
import test from "node:test";
import { Client, Pool } from "pg";

import { createSchema, migrateSchema } from "../../dist/index.js";

// El esquema no se puede probar contra un almacenamiento en memoria: las claves foraneas compuestas de
// D35 y los unicos son garantias del motor, y D35 existe justamente porque el codigo no alcanza.
//
// La conexion se toma de `IDENTITY_TEST_DATABASE_URL`; sin esa variable se usa el PostgreSQL local del
// repo. Si el servidor no responde, las pruebas de integracion se saltean con el motivo escrito en el
// log: una prueba de base salteada se ve, una prueba de base que pasa sin base miente.
export const ADMIN_DATABASE_URL =
  process.env.IDENTITY_TEST_DATABASE_URL ?? "postgres://postgres@127.0.0.1:5432/postgres";

let availability;

/** `null` si hay servidor, o el motivo por el que las pruebas de integracion no pueden correr. */
export function databaseAvailability() {
  availability ??= probe();
  return availability;
}

/** Una prueba que necesita PostgreSQL real: se saltea con un mensaje claro si no hay servidor. */
export function integrationTest(name, work) {
  test(name, async (t) => {
    const reason = await databaseAvailability();

    if (reason !== null) {
      if (process.env.IDENTITY_TEST_DATABASE_URL !== undefined) {
        throw new Error(
          "IDENTITY_TEST_DATABASE_URL was set but the database is unreachable: " + reason,
        );
      }

      t.skip(reason);
      return;
    }

    await work(t);
  });
}

async function probe() {
  const admin = new Client({ connectionString: ADMIN_DATABASE_URL, connectionTimeoutMillis: 3000 });

  try {
    await admin.connect();
    return null;
  } catch (error) {
    const reason =
      `sin PostgreSQL en ${ADMIN_DATABASE_URL}: ${error.message}. Las pruebas de integracion del ` +
      "adaptador necesitan un servidor real; defini IDENTITY_TEST_DATABASE_URL apuntando a uno.";

    console.warn(`SALTEADAS: ${reason}`);
    return reason;
  } finally {
    await admin.end().catch(() => {});
  }
}

function databaseName() {
  return `identity_test_${process.pid}_${randomBytes(4).toString("hex")}`;
}

function urlFor(name) {
  const url = new URL(ADMIN_DATABASE_URL);
  url.pathname = `/${name}`;
  return url.toString();
}

/** Cadena de conexion de la base descartable, para una prueba que necesite su propio pool. */
export function connectionStringFor(name) {
  return urlFor(name);
}

/**
 * Corre `work` contra una base descartable y la borra al terminar.
 *
 * Una base por prueba: las trece tablas se crean desde cero, sin trucos de `search_path`, y lo que
 * una prueba deja escrito no puede hacer pasar a la siguiente. El nombre lleva el pid y cuatro bytes
 * al azar para que dos corridas en paralelo no se peleen por la misma base.
 */
export async function withDatabase(work) {
  const name = databaseName();
  const admin = new Client({ connectionString: ADMIN_DATABASE_URL });
  await admin.connect();

  let client;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    client = new Client({ connectionString: urlFor(name) });
    await client.connect();
    return await work(client, name);
  } finally {
    if (client) await client.end().catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {});
    await admin.end().catch(() => {});
  }
}

/** Los codigos de PostgreSQL que las pruebas afirman, para que el fallo nombre la regla y no un texto. */
export const PG_ERROR = {
  UNIQUE_VIOLATION: "23505",
  FOREIGN_KEY_VIOLATION: "23503",
  CHECK_VIOLATION: "23514",
  INVALID_TEXT_REPRESENTATION: "22P02",
  NOT_NULL_VIOLATION: "23502",
  /** `FOR UPDATE NOWAIT` contra una fila que otra transaccion ya tiene bloqueada. */
  LOCK_NOT_AVAILABLE: "55P03",
};

/**
 * Corre `work` contra una base descartable con el esquema ya creado y un pool conectado a ella.
 *
 * Los repositorios necesitan un pool y no un `Client`: la unidad de trabajo abre una transaccion y las
 * pruebas de bloqueo necesitan una segunda conexion que choque con la primera.
 */
export async function withAdapterDatabase(work) {
  return withDatabase(async (client, name) => {
    const pool = new Pool({ connectionString: connectionStringFor(name) });

    try {
      await createSchema(client);
      await migrateSchema(client);
      return await work({ client, pool, name });
    } finally {
      await pool.end().catch(() => {});
    }
  });
}

export async function expectCode(promise, code, label) {
  try {
    await promise;
  } catch (error) {
    if (error.code !== code) {
      throw new Error(
        `${label}: se esperaba el codigo ${code} y llego ${error.code}: ${error.message}`,
        {
          cause: error,
        },
      );
    }

    return;
  }

  throw new Error(`${label}: el motor acepto una escritura que la regla rechaza`);
}
