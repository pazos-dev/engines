import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import { ArticleId, CompanyId, MovementCommands, WarehouseId } from "@pazos-dev/inventory-core";

import { InventoryDb } from "../dist/index.js";
import { TEST_APPLICATION_ROLE, createPool, resetDatabase } from "./support/database.mjs";
import { seedWarehouse } from "./support/seed.mjs";
import { silentAlerts } from "./support/alerts.mjs";

// El patron de coordinacion del maestro de lotes, pineado contra una base real.
//
// El lote es del anfitrion y la validacion corre adentro de la transaccion del motor, asi que la
// unica forma de que un cierre no se cuele entre la validacion y la escritura es que el maestro lea su
// fila con `for update` por la misma sesion del motor: el cierre espera a que esa transaccion termine.
// Esta prueba arma el maestro como lo arma un anfitrion y mide la espera desde otra conexion, que es lo
// que un doble en memoria no puede mostrar.

const pool = createPool();
const COMPANY = new CompanyId("lot-closing-coordination");

const LOT = "LOT-1";
const MOVEMENT_ID = "MOV-CLOSE";

/** El codigo con el que Postgres rechaza una espera de bloqueo que se paso del `lock_timeout`. */
const LOCK_NOT_AVAILABLE = "55P03";

/** La espera del cierre, corta a proposito: lo que se mide es el rechazo, no cuanto tarda el cierre. */
const LOCK_TIMEOUT = "300ms";

const occurredAt = new Date("2026-01-15T10:00:00.000Z");

// Catalogo de otro modulo: el articulo existe y se sigue por lote, que es lo que el hecho declara.
const articles = {
  company: COMPANY,
  describe: async () => ({ exists: true, lotPolicy: "required" }),
};

before(async () => {
  // El maestro es de otro modulo y no esta en `schema.sql`: la prueba se lo arma, con la forma minima
  // que el puerto necesita —de que articulo es, donde nacio y si esta cerrado—.
  await pool.query("drop table if exists lot_maestro");
  await pool.query(`create table lot_maestro (
    company_id text not null,
    id text not null,
    article_id text not null,
    warehouse_id text not null,
    closed_at timestamptz,
    primary key (company_id, id)
  )`);
});

after(async () => {
  await pool.query("drop table if exists lot_maestro");
  await pool.end();
});

/** Una promesa que la prueba resuelve cuando quiere: es la compuerta para mirar la transaccion abierta. */
function defer() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

/**
 * El maestro de lotes del anfitrion, armado sobre la sesion del motor y no sobre una conexion propia.
 *
 * Es el patron que pide el puerto: una sola consulta por la misma sesion, con `for update`, asi la
 * lectura se une a la transaccion que el motor ya abrio y el cierre de esa fila espera a que la
 * transaccion termine. Con `lock` en `false` la consulta es la misma sin el bloqueo: es el control.
 */
function lotCatalog(engine, { lock, described, release }) {
  return {
    company: COMPANY,
    describe: async (lotId) => {
      const { rows } = await engine.session.query(
        "select article_id, warehouse_id, closed_at from lot_maestro " +
          `where company_id = $1 and id = $2${lock ? " for update" : ""}`,
        [COMPANY.value, lotId.value],
      );

      const row = rows[0];

      if (row === undefined) {
        return null;
      }

      // La transaccion ya tomo el lock —o ya leyo, en el control— y sigue abierta hasta que la prueba
      // suelte: lo que se mide pasa justo en esa ventana.
      described.resolve();
      await release.promise;

      return {
        articleId: new ArticleId(row.article_id),
        warehouseId: new WarehouseId(row.warehouse_id),
        closedAt: row.closed_at,
      };
    },
  };
}

/** El motor real sobre la base de la suite: el mismo que usa un anfitrion, con la politica apagada. */
function createEngine() {
  return InventoryDb.fromPool(pool, COMPANY.value, { applicationRole: TEST_APPLICATION_ROLE });
}

/**
 * El cierre del lote desde otra conexion, que es otro proceso para Postgres.
 *
 * `lock_timeout` corto y `set local`: si la fila esta bloqueada, el cierre falla con `55P03` en vez de
 * esperar al limite del statement, y la prueba no depende de cuanto tarde el motor.
 */
async function closeLot() {
  const client = await pool.connect();

  try {
    await client.query("begin");
    await client.query(`set local lock_timeout = '${LOCK_TIMEOUT}'`);
    await client.query(
      "update lot_maestro set closed_at = now() where company_id = $1 and id = $2",
      [COMPANY.value, LOT],
    );
    await client.query("commit");

    return { status: "closed" };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);

    return { status: "blocked", code: error.code };
  } finally {
    client.release();
  }
}

/** Una entrada que declara el lote: el hecho que valida contra el maestro y despues escribe. */
function purchase() {
  return {
    id: MOVEMENT_ID,
    articleId: "ART-1",
    reason: "purchase",
    originWarehouseId: null,
    destinationWarehouseId: "WH-1",
    destinationLotId: LOT,
    quantity: 5,
    occurredAt,
  };
}

/** La base de cada caso: el almacen de la clave foranea y una fila del maestro todavia abierta. */
async function seed() {
  await resetDatabase(pool);
  await seedWarehouse(pool, COMPANY, "WH-1", "Central");
  await pool.query("delete from lot_maestro");
  await pool.query(
    "insert into lot_maestro (company_id, id, article_id, warehouse_id, closed_at) " +
      "values ($1, $2, 'ART-1', 'WH-1', null)",
    [COMPANY.value, LOT],
  );
}

test("the close of a lot waits for the movement transaction that locked its row", async () => {
  await seed();

  const engine = createEngine();
  const described = defer();
  const release = defer();
  const lots = lotCatalog(engine, { lock: true, described, release });

  const registration = MovementCommands.register(
    engine.movementDependencies(articles, lots, silentAlerts()),
    purchase(),
  );

  // El registro tomo el lock de la fila y su transaccion sigue abierta: el cierre de otra conexion
  // espera y se pasa del `lock_timeout` en vez de entrar.
  await described.promise;
  const blocked = await closeLot();

  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.code, LOCK_NOT_AVAILABLE);

  // Soltada la compuerta, el registro termina y commitea: recien ahi la fila queda libre.
  release.resolve();
  const result = await registration;

  assert.equal(result.status, "recorded");
  assert.equal(result.movement.id.value, MOVEMENT_ID);

  const closed = await closeLot();

  assert.equal(closed.status, "closed");

  const { rows } = await pool.query(
    "select closed_at from lot_maestro where company_id = $1 and id = $2",
    [COMPANY.value, LOT],
  );

  assert.ok(rows[0].closed_at instanceof Date);
});

// El control: la misma cadena, la misma ventana y el mismo cierre, con el maestro leyendo sin
// `for update`. El cierre entra mientras el registro esta en vuelo —es la carrera que el bloqueo
// cierra—, asi que lo que la prueba de arriba mide es el lock y no la transaccion abierta.
test("without the row lock the close goes through while the movement is still open", async () => {
  await seed();

  const engine = createEngine();
  const described = defer();
  const release = defer();
  const lots = lotCatalog(engine, { lock: false, described, release });

  const registration = MovementCommands.register(
    engine.movementDependencies(articles, lots, silentAlerts()),
    purchase(),
  );

  await described.promise;
  const closed = await closeLot();

  assert.equal(closed.status, "closed");

  release.resolve();
  const result = await registration;

  // El hecho entra con el lote ya cerrado: la ventana que el bloqueo de fila existe para cerrar.
  assert.equal(result.status, "recorded");
  assert.equal(result.movement.id.value, MOVEMENT_ID);
});
