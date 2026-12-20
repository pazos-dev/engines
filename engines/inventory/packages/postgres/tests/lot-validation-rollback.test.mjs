import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  ArticleId,
  CompanyId,
  MovementCommands,
  MovementError,
  MovementId,
  Stock,
  WarehouseId,
} from "@pazos-dev/inventory-core";

import { InventoryDb } from "../dist/index.js";
import { TEST_APPLICATION_ROLE, createPool, resetDatabase } from "./support/database.mjs";
import { seedLocation, seedWarehouse } from "./support/seed.mjs";
import { silentAlerts } from "./support/alerts.mjs";

const pool = createPool();
const COMPANY = new CompanyId("lot-validation-rollback");

after(async () => {
  await pool.end();
});

const occurredAt = new Date("2026-01-15T10:00:00.000Z");
const pair = { articleId: new ArticleId("ART-1"), warehouseId: new WarehouseId("WH-1") };

// El lote que el maestro conoce y la existencia que ya estaba; el hecho de estas pruebas declara otro,
// LOT-9, y las dos pruebas solo cambian lo que el maestro responde por el.
const SEEDED_LOT = "LOT-1";
const DECLARED_LOT = "LOT-9";
const MOVEMENT_ID = "MOV-LOT";

// Catalogo de otro modulo: el articulo existe y se sigue por lote, que es lo que el movimiento declara.
const articles = {
  company: COMPANY,
  describe: async () => ({ exists: true, lotPolicy: "required" }),
};

const knownLot = {
  articleId: new ArticleId("ART-1"),
  warehouseId: new WarehouseId("WH-1"),
  closedAt: null,
};

/** El maestro de lotes: `facts` en `null` es el lote que no existe. */
function lotCatalog(facts) {
  return { company: COMPANY, describe: async () => facts };
}

// Sin minimos no hay aviso: el registro no vuelve a leer existencias por el minimo.
const minimums = { findMany: async () => [] };

// Ninguna reserva activa: la entrada no compite con lo comprometido.
const reservations = {
  findById: async () => null,
  findActiveFor: async () => [],
  findByReference: async () => [],
};

// El registro solo consume una reserva de su referencia; este hecho no tiene y la escritura no llega.
const reservationWriter = {
  insert: async () => ({ status: "inserted" }),
  updateStatus: async () => false,
  consume: async () => false,
};

// La ubicacion existe en el almacen del efecto: la siembra del fixture la creo.
const locations = {
  existsIn: async (warehouseId, locationId) =>
    `${warehouseId.value}|${locationId.value}` === "WH-1|LOC-1",
};

/**
 * El motor real sobre la base de la suite con los cuatro puertos ajenos al inventario, y el unico
 * agregado: el escritor del historial anota que el insert volvio `inserted`.
 *
 * La anotacion no reemplaza al adaptador —delega en el mismo— y existe porque el rechazo que se mide
 * llega despues del insert: sin la anotacion, "nada quedo escrito" tambien seria cierto de un caso que
 * nunca llego a insertar.
 */
function chain(lots) {
  const engine = InventoryDb.fromPool(pool, COMPANY.value, {
    applicationRole: TEST_APPLICATION_ROLE,
  });
  const insertions = [];
  const movements = {
    insert: async (movement) => {
      const insertion = await engine.movements.writer.insert(movement);

      insertions.push(insertion.status);
      return insertion;
    },
  };

  return {
    engine,
    insertions,
    dependencies: {
      ...engine.movementDependencies(articles, lots, silentAlerts()),
      minimums,
      reservations,
      reservationWriter,
      locations,
      movements,
    },
  };
}

/** La existencia que ya estaba antes del hecho: la fila del lote que el maestro si conoce. */
const SEEDED_ROW = {
  articleId: "ART-1",
  warehouseId: "WH-1",
  lotId: SEEDED_LOT,
  locationId: "LOC-1",
  quantity: 7,
  version: 1,
};

/** La existencia que el hecho encontraria si escribiera. */
async function seedStock(engine) {
  await engine.stocks.repository.saveMany([new Stock(SEEDED_ROW)]);
}

/** La existencia del par como valores planos y en orden estable: es la foto que se compara. */
async function stockRows(engine) {
  const stocks = await engine.stocks.reader.findByPairs([pair]);

  return stocks
    .map((stock) => ({
      articleId: stock.articleId.value,
      warehouseId: stock.warehouseId.value,
      lotId: stock.lotId?.value ?? null,
      locationId: stock.locationId?.value ?? null,
      quantity: stock.quantity.value,
      version: stock.version,
    }))
    .toSorted((left, right) => (left.lotId ?? "").localeCompare(right.lotId ?? ""));
}

/** Una entrada que declara `LOT-9`: el unico lote del hecho y el que el maestro responde. */
function purchase() {
  return {
    id: MOVEMENT_ID,
    articleId: "ART-1",
    reason: "purchase",
    originWarehouseId: null,
    destinationWarehouseId: "WH-1",
    destinationLotId: DECLARED_LOT,
    destinationLocationId: "LOC-1",
    quantity: 5,
    occurredAt,
  };
}

async function seed() {
  await resetDatabase(pool);
  await seedWarehouse(pool, COMPANY, "WH-1", "Central");
  await seedLocation(pool, COMPANY, {
    id: "LOC-1",
    warehouseId: "WH-1",
    segments: ["A", "1"],
    code: "LOC-1",
  });
}

// La cadena completa contra la base: el hecho se inserta en la transaccion y el rechazo del lote llega
// despues. Es lo que el falso UoW no puede mostrar —que lo insertado no sobreviva a la excepcion.
test("a movement whose lot the catalog does not know leaves no movement and no stock behind", async () => {
  await seed();

  const { engine, insertions, dependencies } = chain(lotCatalog(null));
  await seedStock(engine);
  const before = await stockRows(engine);

  // La foto de partida no es vacia: si la siembra no hubiera escrito, "nada cambio" no diria nada.
  assert.deepEqual(before, [SEEDED_ROW]);

  await assert.rejects(
    MovementCommands.register(dependencies, purchase()),
    (error) =>
      error instanceof MovementError &&
      error.name === "UnknownMovementLotError" &&
      error.message === "the movement lot LOT-9 is not in the lot catalog",
  );

  // El insert corrio y volvio `inserted`: el rechazo llego despues, y por eso lo que sigue mide la
  // transaccion que se deshizo y no un camino que nunca escribio.
  assert.deepEqual(insertions, ["inserted"]);

  assert.equal(await engine.movements.reader.findById(new MovementId(MOVEMENT_ID)), null);
  // La existencia tampoco cambio: ni la fila sembrada ni una nueva bajo el lote rechazado.
  assert.deepEqual(await stockRows(engine), before);
});

// El control: el mismo hecho, la misma siembra y el mismo motor, con un maestro que si conoce el lote.
// Sin esto, la prueba de arriba pasaria igual con un arnes que no escribe nunca.
test("the same movement with a lot the catalog knows persists and moves the stock", async () => {
  await seed();

  const { engine, insertions, dependencies } = chain(lotCatalog(knownLot));
  await seedStock(engine);
  const before = await stockRows(engine);

  assert.deepEqual(before, [SEEDED_ROW]);

  const result = await MovementCommands.register(dependencies, purchase());

  assert.equal(result.status, "recorded");
  assert.equal(result.movement.id.value, MOVEMENT_ID);
  assert.deepEqual(insertions, ["inserted"]);

  const recorded = await engine.movements.reader.findById(new MovementId(MOVEMENT_ID));

  assert.equal(recorded?.id.value, MOVEMENT_ID);

  const stored = await stockRows(engine);

  // La fila sembrada sigue intacta y la del lote declarado es la que el hecho creo con su cantidad.
  assert.equal(stored.length, before.length + 1);
  assert.deepEqual(stored[0], SEEDED_ROW);
  assert.deepEqual(
    stored.map((row) => [row.lotId, row.quantity, row.version]),
    [
      [SEEDED_LOT, SEEDED_ROW.quantity, SEEDED_ROW.version],
      [DECLARED_LOT, 5, 1],
    ],
  );
});
