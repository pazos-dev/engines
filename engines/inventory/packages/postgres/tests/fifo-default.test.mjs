import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  ArticleId,
  CompanyId,
  MovementCommands,
  MovementError,
  MovementId,
  Reservation,
  StockRebuild,
  WarehouseId,
} from "@pazos-dev/inventory-core";

import { InventoryDb } from "../dist/index.js";
import { TEST_APPLICATION_ROLE, createPool, resetDatabase } from "./support/database.mjs";
import { seedWarehouse } from "./support/seed.mjs";
import { silentAlerts } from "./support/alerts.mjs";

// El reparto por defecto de una salida, contra la base de verdad: la asignacion que el motor resuelve se
// guarda con el hecho, el lector la devuelve y la reconstruccion la aplica sin volver a repartir.

const pool = createPool();
const COMPANY = new CompanyId("fifo-default");
const TRACKED = "ART-1";
const PLAIN = "ART-2";
const occurredAt = new Date("2026-01-15T10:00:00.000Z");

after(async () => {
  await pool.end();
});

// El catalogo de articulos es de otro modulo: dice cuales existen y cual se sigue por lote.
const articles = {
  company: COMPANY,
  describe: async (articleId) => ({
    exists: articleId.value === TRACKED || articleId.value === PLAIN,
    lotPolicy: articleId.value === TRACKED ? "required" : "none",
  }),
};

// El maestro de lotes: los dos lotes del fixture existen, son del articulo y nacieron en WH-1.
const KNOWN_LOTS = new Set(["LOT-1", "LOT-2"]);

const lots = {
  company: COMPANY,
  describe: async (lotId) =>
    KNOWN_LOTS.has(lotId.value)
      ? {
          articleId: new ArticleId(TRACKED),
          warehouseId: new WarehouseId("WH-1"),
          closedAt: null,
        }
      : null,
};

/** El motor real sobre la base de la suite, con los catalogos que aporta el consumidor. */
function engine() {
  const db = InventoryDb.fromPool(pool, COMPANY.value, {
    applicationRole: TEST_APPLICATION_ROLE,
  });

  return { db, dependencies: db.movementDependencies(articles, lots, silentAlerts()) };
}

async function seed() {
  await resetDatabase(pool);
  await seedWarehouse(pool, COMPANY, "WH-1", "Central");
  await seedWarehouse(pool, COMPANY, "WH-2", "Sucursal");
}

/** Entrada que declara su lote: la unica forma de crear existencia de un articulo con lotes. */
function inbound(id, lotId, quantity, warehouseId = "WH-1", articleId = TRACKED) {
  return {
    id,
    articleId,
    reason: "purchase",
    originWarehouseId: null,
    destinationWarehouseId: warehouseId,
    destinationLotId: lotId,
    quantity,
    occurredAt,
  };
}

/** Salida sin lote: el hecho que el motor reparte por primera entrada. */
function lotlessSale(id, quantity, articleId = TRACKED) {
  return {
    id,
    articleId,
    reason: "sale",
    originWarehouseId: "WH-1",
    destinationWarehouseId: null,
    quantity,
    occurredAt,
  };
}

/** La existencia del par como valores planos y en orden estable: es la foto que se compara. */
async function stockRows(db, articleId = TRACKED) {
  const stocks = await db.stocks.reader.findByPairs([
    { articleId: new ArticleId(articleId), warehouseId: new WarehouseId("WH-1") },
    { articleId: new ArticleId(articleId), warehouseId: new WarehouseId("WH-2") },
  ]);

  return stocks
    .map((stock) => [stock.warehouseId.value, stock.lotId?.value ?? null, stock.quantity.value])
    .toSorted();
}

/** Las filas de la asignacion guardada, sin interpretar y en orden estable. */
async function allocationRows() {
  const { rows } = await pool.query(
    "select movement_id, side, lot_id, location_id, quantity from movement_lot " +
      "where company_id = $1 order by movement_id, side, lot_id",
    [COMPANY.value],
  );

  return rows.map((row) => [row.movement_id, row.side, row.lot_id, row.location_id, row.quantity]);
}

/** Los dos lotes del articulo con su primera entrada en orden: LOT-1 entro antes que LOT-2. */
async function withHistory(db) {
  const dependencies = db.movementDependencies(articles, lots, silentAlerts());

  await MovementCommands.register(dependencies, inbound("MOV-IN-1", "LOT-1", 10));
  await MovementCommands.register(dependencies, inbound("MOV-IN-2", "LOT-2", 10));
}

test("a lotless outbound is split by first entry, stored with the movement and read back", async () => {
  await seed();
  const { db, dependencies } = engine();
  await withHistory(db);

  const result = await MovementCommands.register(dependencies, lotlessSale("MOV-SALE", 12));

  assert.equal(result.status, "recorded");
  // Un solo lote no alcanza: la salida toma LOT-1 entero y lo que falta de LOT-2.
  assert.deepEqual(
    result.movement.allocation.map((entry) => [entry.lotId.value, entry.quantity.value]),
    [
      ["LOT-1", 10],
      ["LOT-2", 2],
    ],
  );
  assert.deepEqual(await stockRows(db), [
    ["WH-1", "LOT-1", 0],
    ["WH-1", "LOT-2", 8],
  ]);
  // La asignacion queda guardada con el hecho, lado por lado y sin el almacen: lo dice el movimiento.
  assert.deepEqual(await allocationRows(), [
    ["MOV-SALE", "out", "LOT-1", null, 10],
    ["MOV-SALE", "out", "LOT-2", null, 2],
  ]);

  // El hecho declaro que no nombraba lote: la columna queda en nulo aunque el reparto haya nombrado dos.
  const { rows } = await pool.query(
    "select origin_lot_id from movement where company_id = $1 and id = $2",
    [COMPANY.value, "MOV-SALE"],
  );

  assert.deepEqual(rows, [{ origin_lot_id: null }]);

  // El lector rehidrata la asignacion: el historial devuelve el hecho tal como se aplico.
  const stored = await db.movements.reader.findById(new MovementId("MOV-SALE"));

  assert.equal(stored?.effects.length, 2);
  assert.deepEqual(
    stored?.effects.map((effect) => [effect.direction, effect.lotId?.value ?? null]),
    [
      ["out", "LOT-1"],
      ["out", "LOT-2"],
    ],
  );
  assert.deepEqual(
    stored?.allocation.map((entry) => [
      entry.direction,
      entry.lotId?.value ?? null,
      entry.quantity.value,
    ]),
    [
      ["out", "LOT-1", 10],
      ["out", "LOT-2", 2],
    ],
  );
});

test("an outbound that names its lot writes no allocation rows", async () => {
  await seed();
  const { db, dependencies } = engine();
  await withHistory(db);

  const result = await MovementCommands.register(dependencies, {
    ...lotlessSale("MOV-EXPLICIT", 4),
    originLotId: "LOT-2",
  });

  assert.equal(result.status, "recorded");
  assert.deepEqual(result.movement.allocation, []);
  assert.deepEqual(await allocationRows(), []);
  assert.deepEqual(await stockRows(db), [
    ["WH-1", "LOT-1", 10],
    ["WH-1", "LOT-2", 6],
  ]);
});

test("a replay resolves by read-back and does not split or write again", async () => {
  await seed();
  const { db, dependencies } = engine();
  await withHistory(db);
  const sale = lotlessSale("MOV-REPLAY", 12);

  const first = await MovementCommands.register(dependencies, sale);
  const second = await MovementCommands.register(dependencies, sale);

  assert.equal(first.status, "recorded");
  assert.equal(second.status, "alreadyRecorded");
  // El read-back trae la asignacion guardada y no una nueva, y la existencia se aplico una sola vez.
  assert.equal(second.movement.allocation.length, 2);
  assert.deepEqual(await allocationRows(), [
    ["MOV-REPLAY", "out", "LOT-1", null, 10],
    ["MOV-REPLAY", "out", "LOT-2", null, 2],
  ]);
  assert.deepEqual(await stockRows(db), [
    ["WH-1", "LOT-1", 0],
    ["WH-1", "LOT-2", 8],
  ]);
});

test("rebuilding applies the stored allocation instead of splitting again", async () => {
  await seed();
  const { db, dependencies } = engine();
  await withHistory(db);
  await MovementCommands.register(dependencies, lotlessSale("MOV-SALE", 12));

  const rebuilt = await StockRebuild.run(db.stockRebuildDependencies());

  assert.equal(rebuilt.movements, 3);
  assert.deepEqual(await stockRows(db), [
    ["WH-1", "LOT-1", 0],
    ["WH-1", "LOT-2", 8],
  ]);
  assert.deepEqual(
    rebuilt.stocks
      .map((stock) => [stock.warehouseId.value, stock.lotId?.value ?? null, stock.quantity.value])
      .toSorted(),
    [
      ["WH-1", "LOT-1", 0],
      ["WH-1", "LOT-2", 8],
    ],
  );
});

test("a transfer splits the origin by fifo and requires the lot of the destination", async () => {
  await seed();
  const { db, dependencies } = engine();
  await withHistory(db);

  const result = await MovementCommands.register(dependencies, {
    id: "MOV-TRANSFER",
    articleId: TRACKED,
    reason: "adjustment",
    originWarehouseId: "WH-1",
    destinationWarehouseId: "WH-2",
    destinationLotId: "LOT-2",
    quantity: 6,
    occurredAt,
  });

  assert.equal(result.status, "recorded");
  assert.equal(result.movement.kind, "transfer");
  // Solo el lado que sale se reparte: el destino es el lote que el hecho declaro.
  assert.deepEqual(await allocationRows(), [["MOV-TRANSFER", "out", "LOT-1", null, 6]]);
  assert.deepEqual(await stockRows(db), [
    ["WH-1", "LOT-1", 4],
    ["WH-1", "LOT-2", 10],
    ["WH-2", "LOT-2", 6],
  ]);

  const withoutDestinationLot = {
    id: "MOV-TRANSFER-NO-LOT",
    articleId: TRACKED,
    reason: "adjustment",
    originWarehouseId: "WH-1",
    destinationWarehouseId: "WH-2",
    quantity: 4,
    occurredAt,
  };

  await assert.rejects(
    MovementCommands.register(dependencies, withoutDestinationLot),
    (error) =>
      error instanceof MovementError &&
      error.name === "MovementLotRequiredError" &&
      error.message === "the article requires a lot on every effect of the movement",
  );

  // Nada quedo escrito del rechazo: ni el hecho, ni su asignacion, ni la existencia.
  assert.equal(await db.movements.reader.findById(new MovementId("MOV-TRANSFER-NO-LOT")), null);
  assert.deepEqual(await allocationRows(), [["MOV-TRANSFER", "out", "LOT-1", null, 6]]);
});

test("an article without lots moves its lotless stock and writes no allocation", async () => {
  await seed();
  const { db, dependencies } = engine();

  // El articulo no se sigue por lote: su entrada es sin lote y su salida toca esa misma existencia.
  await MovementCommands.register(dependencies, {
    id: "MOV-PLAIN-IN",
    articleId: PLAIN,
    reason: "purchase",
    originWarehouseId: null,
    destinationWarehouseId: "WH-1",
    quantity: 10,
    occurredAt,
  });
  const result = await MovementCommands.register(
    dependencies,
    lotlessSale("MOV-PLAIN-OUT", 4, PLAIN),
  );

  assert.equal(result.status, "recorded");
  assert.deepEqual(result.movement.allocation, []);
  assert.deepEqual(await allocationRows(), []);
  assert.deepEqual(await stockRows(db, PLAIN), [["WH-1", null, 6]]);
});

test("the split follows the physical stock, not the lot catalog", async () => {
  await seed();
  const { db, dependencies } = engine();
  await MovementCommands.register(dependencies, inbound("MOV-IN-1", "LOT-1", 10));

  // LOT-9 no lo conoce el maestro y no tiene existencia: el reparto no lo inventa ni lo pregunta. Lo que
  // existe es LOT-1, y la salida sale de ahi sin tocar el catalogo de lotes.
  const result = await MovementCommands.register(dependencies, lotlessSale("MOV-SALE", 4));

  assert.equal(result.status, "recorded");
  assert.deepEqual(
    result.movement.allocation.map((entry) => [entry.lotId.value, entry.quantity.value]),
    [["LOT-1", 4]],
  );
  assert.deepEqual(await stockRows(db), [["WH-1", "LOT-1", 6]]);
});

test("a lot the catalog does not know is still rejected when the movement names it", async () => {
  await seed();
  const { dependencies } = engine();
  await MovementCommands.register(dependencies, inbound("MOV-IN-1", "LOT-1", 10));

  // La comprobacion del lote declarado no se pierde: el reparto por defecto no la reemplaza, solo cubre
  // el caso en que el hecho no nombra ninguno.
  await assert.rejects(
    MovementCommands.register(dependencies, {
      ...lotlessSale("MOV-UNKNOWN", 4),
      originLotId: "LOT-UNKNOWN",
    }),
    (error) => error instanceof MovementError && error.name === "UnknownMovementLotError",
  );
});

test("the lotless outbound of a lot-tracked article needs the available of the pair", async () => {
  await seed();
  const { db, dependencies } = engine();
  await withHistory(db);
  // La existencia fisica esta, pero otra orden la comprometio entera: la disponible del par manda.
  await db.reservations.writer.insert(
    new Reservation({
      id: "RES-1",
      articleId: TRACKED,
      warehouseId: "WH-1",
      quantity: 20,
      reference: "ORDER-1",
    }),
  );

  await assert.rejects(
    MovementCommands.register(dependencies, lotlessSale("MOV-SALE", 5)),
    (error) => error.name === "InsufficientAvailableStockError",
  );

  const rows = await allocationRows();

  assert.deepEqual(rows, []);
  assert.deepEqual(await stockRows(db), [
    ["WH-1", "LOT-1", 10],
    ["WH-1", "LOT-2", 10],
  ]);
});
