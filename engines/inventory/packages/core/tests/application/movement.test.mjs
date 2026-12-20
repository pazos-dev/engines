import assert from "node:assert/strict";
import test from "node:test";

import {
  ApplicationError,
  ArticleId,
  ArticleIdError,
  InsufficientAvailableStockError,
  LotId,
  lotIdentity,
  Movement,
  MovementCommands,
  MovementError,
  MovementQueries,
  Quantity,
  Reservation,
  Stock,
  StockError,
  StockMinimum,
  WarehouseId,
} from "../../dist/index.js";

const occurredAt = new Date("2026-01-15T10:00:00.000Z");

const enteringDto = {
  id: "MOV-1",
  articleId: "ART-1",
  originWarehouseId: null,
  destinationWarehouseId: " WH-1 ",
  quantity: 10,
  occurredAt,
  reason: "purchase",
};

/** Doble del catalogo: una sola consulta dice si el articulo existe y si se sigue por lote. */
function createCatalog(known = ["ART-1"], lotPolicy = "none") {
  const ids = new Set(known);
  return {
    describe: async (id) => ({ exists: ids.has(id.value), lotPolicy }),
  };
}

/**
 * Doble del catalogo de lotes: devuelve los hechos sembrados y `null` para el lote que no conoce.
 *
 * Guarda cada consulta porque lo que hay que medir es cuantas veces se pregunta: una por cada lote
 * distinto del movimiento, y ninguna en el camino idempotente.
 */
function createLotCatalog(lots = []) {
  const known = new Map(lots.map((lot) => [lot.lotId, lot]));
  const asked = [];

  return {
    describe: async (lotId) => {
      asked.push(lotId.value);
      const facts = known.get(lotId.value);

      if (facts === undefined) {
        return null;
      }

      return {
        articleId: facts.articleId,
        warehouseId: facts.warehouseId,
        closedAt: facts.closedAt,
      };
    },
    asked: () => asked,
    count: () => asked.length,
  };
}

/** Los lotes que las pruebas nombran: del articulo, nacidos en WH-1 y abiertos. */
function defaultLots() {
  return ["LOT-1", "LOT-2", "LOT-3"].map((lotId) => ({
    lotId,
    articleId: new ArticleId("ART-1"),
    warehouseId: new WarehouseId("WH-1"),
    closedAt: null,
  }));
}

/**
 * Doble de las existencias y del historial, mas la unidad de trabajo que las contiene. Las escrituras
 * y el `insert` fallan fuera de `run`, y la unidad de trabajo restaura el estado previo si el trabajo
 * falla, como la transaccion del adaptador.
 */
function createLedger(initial = []) {
  const key = (articleId, warehouseId, lotId = null, locationId = null) =>
    JSON.stringify([articleId, warehouseId, lotId, locationId]);
  const transaction = { depth: 0 };
  let stocks = new Map(
    initial.map((stock) => [
      key(
        stock.articleId.value,
        stock.warehouseId.value,
        stock.lotId?.value ?? null,
        stock.locationId?.value ?? null,
      ),
      stock,
    ]),
  );
  let movements = new Map();
  const calls = { insert: 0, insertAllocation: 0, findById: 0 };
  const allocations = [];
  const stockCalls = { findMany: 0, findByArticle: 0, findByPairs: 0, saveMany: 0 };
  let readPairs = [];
  let asked = null;
  let articleAsked = null;
  let referenceAsked = null;

  const stockStore = {
    findMany: async (keys) => {
      assert.ok(transaction.depth > 0, "a stock is only read inside the unit of work");
      stockCalls.findMany += 1;
      return keys.flatMap(({ articleId, warehouseId, lotId, locationId }) => {
        const found = stocks.get(
          key(articleId.value, warehouseId.value, lotId?.value ?? null, locationId?.value ?? null),
        );
        return found === undefined ? [] : [found];
      });
    },
    findByArticle: async (articleId, filter) => {
      stockCalls.findByArticle += 1;
      return [...stocks.values()].filter(
        (stock) =>
          stock.articleId.value === articleId.value &&
          (filter?.warehouseId === undefined ||
            stock.warehouseId.value === filter.warehouseId.value),
      );
    },
    findByPairs: async (pairs) => {
      assert.ok(transaction.depth > 0, "a stock is only read inside the unit of work");
      stockCalls.findByPairs += 1;
      readPairs = pairs;
      return [...stocks.values()].filter((stock) =>
        pairs.some(
          (pair) =>
            stock.articleId.value === pair.articleId.value &&
            stock.warehouseId.value === pair.warehouseId.value,
        ),
      );
    },
    // El registro no pregunta por el almacen entero: el doble lo ofrece porque el puerto lo exige.
    existsInWarehouse: async (warehouseId) =>
      [...stocks.values()].some((stock) => stock.warehouseId.value === warehouseId.value),
    // En memoria no hay otra conexion que frenar, pero el bloqueo es parte del registro y va adentro
    // de la transaccion como la lectura y la escritura que protege.
    lockByPairs: async () => {
      assert.ok(transaction.depth > 0, "a stock is only locked inside the unit of work");
    },
    saveMany: async (batch) => {
      assert.ok(transaction.depth > 0, "a stock is only written inside the unit of work");
      stockCalls.saveMany += 1;
      for (const stock of batch) {
        stocks.set(
          key(
            stock.articleId.value,
            stock.warehouseId.value,
            stock.lotId?.value ?? null,
            stock.locationId?.value ?? null,
          ),
          stock,
        );
      }
    },
    get: (articleId, warehouseId, lotId = null, locationId = null) =>
      stocks.get(key(articleId, warehouseId, lotId, locationId)) ?? null,
    size: () => stocks.size,
    calls: () => stockCalls,
    pairsAsked: () => readPairs,
    snapshot: () => new Map(stocks),
    restore: (snapshot) => {
      stocks = new Map(snapshot);
    },
  };

  const movementStore = {
    insert: async (movement) => {
      assert.ok(transaction.depth > 0, "a movement is only written inside the unit of work");
      calls.insert += 1;
      const existing = movements.get(movement.id.value);
      if (existing !== undefined) {
        return { status: "alreadyRecorded", movement: existing };
      }
      movements.set(movement.id.value, movement);
      return { status: "inserted" };
    },
    // La asignacion resuelta se guarda junto al hecho, como la fila de `movement_lot` del adaptador:
    // despues de esto el historial devuelve el movimiento repartido y no el declarado.
    insertAllocation: async (movement) => {
      assert.ok(transaction.depth > 0, "an allocation is only written inside the unit of work");
      calls.insertAllocation += 1;
      allocations.push(
        movement.allocation.map((entry) => [
          entry.direction,
          entry.lotId?.value ?? null,
          entry.locationId?.value ?? null,
          entry.quantity.value,
        ]),
      );
      movements.set(movement.id.value, movement);
    },
    findById: async (id) => {
      calls.findById += 1;
      return movements.get(id.value) ?? null;
    },
    list: async (query) => {
      asked = query;
      return [...movements.values()].slice(query.offset, query.offset + query.limit);
    },
    findByReference: async (reference) => {
      referenceAsked = reference;
      return [...movements.values()].filter((movement) => movement.reference === reference);
    },
    findByArticle: async (articleId, query) => {
      articleAsked = query;
      return [...movements.values()]
        .filter((movement) => movement.articleId.equals(articleId))
        .slice(query.offset, query.offset + query.limit);
    },
    get: (id) => movements.get(id),
    size: () => movements.size,
    snapshot: () => new Map(movements),
    restore: (snapshot) => {
      movements = new Map(snapshot);
    },
    calls: () => calls,
    allocations: () => allocations,
    asked: () => asked,
    articleAsked: () => articleAsked,
    referenceAsked: () => referenceAsked,
  };

  const unitOfWork = {
    run: async (work) => {
      const snapshots = [stockStore.snapshot(), movementStore.snapshot()];
      transaction.depth += 1;
      try {
        return await work();
      } catch (error) {
        stockStore.restore(snapshots[0]);
        movementStore.restore(snapshots[1]);
        throw error;
      } finally {
        transaction.depth -= 1;
      }
    },
    depth: () => transaction.depth,
  };

  return { stocks: stockStore, movements: movementStore, unitOfWork };
}

/**
 * Doble de los minimos, partido como el puerto. Cuenta las lecturas y guarda la ultima peticion:
 * el registro tiene que preguntar una sola vez por todos los pares que toca.
 */
function createMinimums(initial = []) {
  const pair = (articleId, warehouseId) => JSON.stringify([articleId, warehouseId]);
  const stored = new Map(
    initial.map((item) => [pair(item.articleId.value, item.warehouseId.value), item]),
  );
  let reads = 0;
  let asked = [];

  return {
    findMany: async (keys) => {
      reads += 1;
      asked = keys;
      return keys.flatMap(({ articleId, warehouseId }) => {
        const found = stored.get(pair(articleId.value, warehouseId.value));
        return found === undefined ? [] : [found];
      });
    },
    reads: () => reads,
    asked: () => asked,
  };
}

/**
 * Doble del lector y del escritor de reservas: comparten el guardado, asi lo que consume el
 * movimiento lo ve despues la lectura. Cuenta las lecturas y las escrituras por separado, porque el
 * registro tiene que preguntar una sola vez por todos los pares que toca y escribir una sola vez.
 */
function createReservations(initial = []) {
  const reservations = new Map(initial.map((reservation) => [reservation.id.value, reservation]));
  const calls = { findById: 0, findActiveFor: 0, findByReference: 0 };
  const writes = { insert: 0, updateStatus: 0, consume: 0 };
  let asked = [];

  const reader = {
    findById: async (id) => {
      calls.findById += 1;
      return reservations.get(id.value) ?? null;
    },
    findActiveFor: async (pairs) => {
      calls.findActiveFor += 1;
      asked = pairs;
      return [...reservations.values()].filter(
        (reservation) =>
          ["active", "confirmed"].includes(reservation.status) &&
          pairs.some(
            (pair) =>
              reservation.articleId.value === pair.articleId.value &&
              reservation.warehouseId.value === pair.warehouseId.value,
          ),
      );
    },
    findByReference: async (reference) => {
      calls.findByReference += 1;
      return [...reservations.values()].filter(
        (reservation) => reservation.reference === reference,
      );
    },
  };

  const writer = {
    insert: async (reservation) => {
      writes.insert += 1;
      const stored = reservations.get(reservation.id.value);

      if (stored !== undefined) {
        return { status: "idTaken", reservation: stored };
      }

      reservations.set(reservation.id.value, reservation);
      return { status: "inserted" };
    },
    updateStatus: async (id, status) => {
      writes.updateStatus += 1;
      const stored = reservations.get(id.value);
      const allowedSources = {
        confirmed: ["active"],
        consumed: ["active", "confirmed"],
        released: ["active", "confirmed"],
        expired: ["active"],
      }[status];

      if (
        stored === undefined ||
        allowedSources === undefined ||
        !allowedSources.includes(stored.status)
      ) {
        return false;
      }

      reservations.set(id.value, stored.withStatus(status));
      return true;
    },
    consume: async (id, quantity) => {
      writes.consume += 1;
      const stored = reservations.get(id.value);

      if (
        stored === undefined ||
        !["active", "confirmed"].includes(stored.status) ||
        stored.remainingQuantity.value < quantity
      ) {
        return false;
      }

      reservations.set(id.value, stored.consume(quantity));
      return true;
    },
  };

  return {
    ...reader,
    writer,
    calls: () => calls,
    writes: () => writes,
    asked: () => asked,
    get: (id) => reservations.get(id) ?? null,
    active: () =>
      [...reservations.values()].filter((reservation) =>
        ["active", "confirmed"].includes(reservation.status),
      ),
  };
}

/**
 * Doble del directorio de ubicaciones: guarda los pares almacen + ubicacion que conoce, asi una
 * ubicacion de otro almacen es una que no esta. Registra cada consulta para poder contar viajes.
 */
function createLocations(known = ["WH-1|LOC-1", "WH-1|LOC-2", "WH-2|LOC-3"]) {
  const places = new Set(known);
  const asked = [];

  return {
    existsIn: async (warehouseId, locationId) => {
      asked.push(`${warehouseId.value}|${locationId.value}`);
      return places.has(`${warehouseId.value}|${locationId.value}`);
    },
    asked: () => asked,
  };
}

/**
 * Doble del orden de ingreso del historial: la secuencia es la posicion del sembrado, como el orden
 * de registro real. La identidad que el sembrado no tiene no aparece en la respuesta, y quien ordena
 * la deja despues de las que si aparecen. Cuenta las lecturas porque el reparto tiene que preguntar
 * una sola vez, y el reintento del mismo hecho ninguna.
 *
 * `once` deja el doble sin segunda respuesta: un reintento que volviera a repartir se caeria.
 */
function createArrivals(entries = [], { once = false } = {}) {
  const order = new Map();
  const calls = { firstEntryOrder: 0 };

  for (const entry of entries) {
    const identity = lotIdentity(
      new ArticleId(entry.articleId ?? "ART-1"),
      new WarehouseId(entry.warehouseId ?? "WH-1"),
      entry.lotId === undefined || entry.lotId === null ? null : new LotId(entry.lotId),
    );

    if (!order.has(identity)) {
      order.set(identity, order.size + 1);
    }
  }

  return {
    firstEntryOrder: async (keys) => {
      calls.firstEntryOrder += 1;

      if (once && calls.firstEntryOrder > 1) {
        throw new Error("a replay must not read the arrival order again");
      }

      return new Map(
        keys.flatMap((key) => {
          const identity = lotIdentity(key.articleId, key.warehouseId, key.lotId);
          const seq = order.get(identity);

          return seq === undefined ? [] : [[identity, seq]];
        }),
      );
    },
    calls: () => calls,
    reads: () => calls.firstEntryOrder,
  };
}

/**
 * Doble del sink de avisos: guarda cada emision como llego —una sola llamada por registro—, asi lo
 * que el anfitrion recibe es lo que el caso de uso empujo. `once` deja el doble sin segunda
 * respuesta: un reintento que volviera a emitir se cae en vez de pasar desapercibido.
 */
function createAlerts({ once = false } = {}) {
  const emitted = [];

  return {
    emit: async (alerts) => {
      if (once && emitted.length > 0) {
        throw new Error("a replay must not emit the alerts again");
      }

      emitted.push(alerts);
    },
    emitted: () => emitted,
    flat: () => emitted.flat(),
    calls: () => emitted.length,
  };
}

function minimum(articleId, warehouseId, value) {
  return new StockMinimum({ articleId, warehouseId, minimum: value });
}

/**
 * Reserva del par, activa salvo que se pida otro estado: el aviso mira la cantidad comprometida del
 * par, de cualquier referencia.
 */
function reservationOf(id, quantity, status = "active", pair = {}, reference = `REF-${id}`) {
  const reservation = new Reservation({
    id,
    articleId: pair.articleId ?? "ART-1",
    warehouseId: pair.warehouseId ?? "WH-1",
    lotId: null,
    locationId: null,
    quantity,
    reference,
    expiresAt: null,
  });

  return status === "active" ? reservation : reservation.withStatus(status);
}

function deps(
  initialStocks = [],
  knownArticles = ["ART-1"],
  lotPolicy = "none",
  initialMinimums = [],
  knownLocations = undefined,
  initialReservations = [],
  lots = defaultLots(),
  arrivalEntries = [],
) {
  const ledger = createLedger(initialStocks);
  return {
    ...ledger,
    articles: createCatalog(knownArticles, lotPolicy),
    lots: createLotCatalog(lots),
    arrivals: createArrivals(arrivalEntries),
    minimums: createMinimums(initialMinimums),
    reservations: createReservations(initialReservations),
    locations: createLocations(knownLocations),
    alerts: createAlerts(),
  };
}

function register(d, dto) {
  return MovementCommands.register(
    {
      movements: d.movements,
      stocks: d.stocks,
      articles: d.articles,
      lots: d.lots,
      arrivals: d.arrivals,
      minimums: d.minimums,
      reservations: d.reservations,
      reservationWriter: d.reservations.writer,
      locations: d.locations,
      unitOfWork: d.unitOfWork,
      alerts: d.alerts,
    },
    dto,
  );
}

test("an inbound movement creates the stock at zero and increases it", async () => {
  const d = deps();

  const result = await register(d, enteringDto);

  assert.equal(result.status, "recorded");
  assert.ok(result.movement instanceof Movement);
  assert.equal(result.movement.kind, "inbound");
  assert.equal(result.stocks.length, 1);
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 10);
  assert.equal(d.movements.get("MOV-1").kind, "inbound");
  // El artículo no se sigue por lote y el hecho no declara ninguno: el maestro de lotes no se consulta.
  assert.deepEqual(d.lots.asked(), []);
});

test("an outbound movement decreases the stock of its warehouse", async () => {
  const d = deps([new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })]);

  const result = await register(d, {
    ...enteringDto,
    reason: "sale",
    originWarehouseId: "WH-1",
    destinationWarehouseId: null,
    quantity: 4,
  });

  assert.equal(result.status, "recorded");
  assert.equal(result.movement.kind, "outbound");
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 6);
});

test("a transfer moves the quantity from the origin to the destination", async () => {
  const d = deps([
    new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 }),
    new Stock({ articleId: "ART-1", warehouseId: "WH-2", quantity: 3 }),
  ]);

  const result = await register(d, {
    ...enteringDto,
    reason: "adjustment",
    originWarehouseId: "WH-1",
    destinationWarehouseId: "WH-2",
    quantity: 4,
  });

  assert.equal(result.status, "recorded");
  assert.equal(result.movement.kind, "transfer");
  assert.equal(result.stocks.length, 2);
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 6);
  assert.equal(d.stocks.get("ART-1", "WH-2").quantity.value, 7);
});

test("a transfer reads the stocks once for the effect and once for the alerts, and writes them once", async () => {
  const d = deps([
    new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 }),
    new Stock({ articleId: "ART-1", warehouseId: "WH-2", quantity: 3 }),
  ]);

  await register(d, {
    ...enteringDto,
    reason: "adjustment",
    originWarehouseId: "WH-1",
    destinationWarehouseId: "WH-2",
    quantity: 4,
  });

  // Una lectura para aplicar los efectos y otra para el aviso: la salida puede dejar un par sin
  // stock, asi que el total del par se lee despues de escribir, como con el minimo.
  assert.deepEqual(d.stocks.calls(), {
    findMany: 0,
    findByArticle: 0,
    findByPairs: 2,
    saveMany: 1,
  });
});

test("a movement without enough stock is rejected and stores nothing", async () => {
  const d = deps([new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 3 })]);

  await assert.rejects(
    register(d, {
      ...enteringDto,
      reason: "sale",
      originWarehouseId: "WH-1",
      destinationWarehouseId: null,
      quantity: 5,
    }),
    (error) =>
      error instanceof InsufficientAvailableStockError &&
      error.name === "InsufficientAvailableStockError" &&
      error.available === 3 &&
      error.requested === 5,
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 3);
  assert.equal(d.stocks.calls().saveMany, 0);
});

test("an inbound movement with a lot creates the stock of that lot, not the one without lot", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 4 })],
    undefined,
    "required",
  );

  const result = await register(d, { ...enteringDto, destinationLotId: " LOT-1 " });

  assert.equal(result.status, "recorded");
  assert.equal(result.stocks[0].lotId.value, "LOT-1");
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 4);
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-1").quantity.value, 10);
  assert.equal(d.stocks.size(), 2);
});

test("an article tracked by lot rejects a movement that does not declare one", async () => {
  const d = deps([], undefined, "required");

  await assert.rejects(
    register(d, enteringDto),
    (error) =>
      error instanceof MovementError &&
      error.name === "MovementLotRequiredError" &&
      error.message === "the article requires a lot on every effect of the movement",
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.size(), 0);
});

test("an article tracked by lot accepts the movement that declares it", async () => {
  const d = deps([], undefined, "required");

  const result = await register(d, { ...enteringDto, destinationLotId: "LOT-1" });

  assert.equal(result.status, "recorded");
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-1").quantity.value, 10);
});

test("an article not tracked by lot rejects a movement that declares one", async () => {
  const d = deps([], undefined, "none");

  await assert.rejects(
    register(d, { ...enteringDto, destinationLotId: "LOT-1" }),
    (error) =>
      error instanceof MovementError &&
      error.name === "MovementLotNotAllowedError" &&
      error.message === "the article does not accept lots, so the movement cannot declare one",
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.size(), 0);
});

/**
 * Doble de los lotes con las cuatro respuestas que el registro tiene que saber leer: existe, es de
 * otro articulo, esta cerrado y nacio en otro almacen.
 */
function lotFacts(id, { articleId = "ART-1", warehouseId = "WH-1", closedAt = null } = {}) {
  return {
    lotId: id,
    articleId: new ArticleId(articleId),
    warehouseId: new WarehouseId(warehouseId),
    closedAt,
  };
}

test("a movement that names an unknown lot is rejected without writing anything", async () => {
  const d = deps([], undefined, "required");

  await assert.rejects(
    register(d, { ...enteringDto, destinationLotId: "LOT-9" }),
    (error) =>
      error instanceof MovementError &&
      error.name === "UnknownMovementLotError" &&
      error.message === "the movement lot LOT-9 is not in the lot catalog",
  );

  // Nada escrito: ni el hecho, ni la existencia, ni una sola lectura de existencias.
  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.size(), 0);
  assert.deepEqual(d.stocks.calls(), {
    findMany: 0,
    findByArticle: 0,
    findByPairs: 0,
    saveMany: 0,
  });
  assert.deepEqual(d.lots.asked(), ["LOT-9"]);
});

test("a movement that names the lot of another article is rejected", async () => {
  const d = deps(
    [],
    undefined,
    "required",
    [],
    undefined,
    [],
    [lotFacts("LOT-2", { articleId: "ART-2" })],
  );

  await assert.rejects(
    register(d, { ...enteringDto, destinationLotId: "LOT-2" }),
    (error) =>
      error instanceof MovementError &&
      error.name === "MovementLotArticleMismatchError" &&
      error.message === "the movement lot LOT-2 belongs to article ART-2, not to article ART-1",
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.size(), 0);
});

test("a closed lot rejects any movement that names it, including a transfer", async () => {
  const d = deps(
    [],
    undefined,
    "required",
    [],
    undefined,
    [],
    [lotFacts("LOT-1", { closedAt: new Date("2026-01-10T00:00:00.000Z") })],
  );

  await assert.rejects(
    register(d, {
      ...enteringDto,
      reason: "adjustment",
      originWarehouseId: "WH-1",
      originLotId: "LOT-1",
      destinationWarehouseId: "WH-2",
      destinationLotId: "LOT-1",
      quantity: 4,
    }),
    (error) =>
      error instanceof MovementError &&
      error.name === "MovementLotClosedError" &&
      error.message === "the movement lot LOT-1 is closed and accepts no new movements",
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.size(), 0);
});

test("an inbound movement cannot receive a lot in a warehouse other than its own", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", lotId: "LOT-1", quantity: 10 })],
    undefined,
    "required",
  );

  await assert.rejects(
    register(d, { ...enteringDto, destinationWarehouseId: "WH-2", destinationLotId: "LOT-1" }),
    (error) =>
      error instanceof MovementError &&
      error.name === "MovementLotNotInWarehouseError" &&
      error.message ===
        "the movement lot LOT-1 was born in warehouse WH-1, so it cannot enter warehouse WH-2",
  );

  // La existencia de WH-1 queda como estaba: el rechazo es antes de escribir.
  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.size(), 1);
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-1").quantity.value, 10);
});

test("a transfer between warehouses may name a lot born in one of them", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", lotId: "LOT-1", quantity: 10 })],
    undefined,
    "required",
  );

  const result = await register(d, {
    ...enteringDto,
    reason: "adjustment",
    originWarehouseId: "WH-1",
    originLotId: "LOT-1",
    destinationWarehouseId: "WH-2",
    destinationLotId: "LOT-1",
    quantity: 4,
  });

  assert.equal(result.status, "recorded");
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-1").quantity.value, 6);
  assert.equal(d.stocks.get("ART-1", "WH-2", "LOT-1").quantity.value, 4);
  // El mismo lote en los dos efectos es un solo lote: se pregunta una vez.
  assert.deepEqual(d.lots.asked(), ["LOT-1"]);
});

test("two distinct lots in one movement are described once each", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", lotId: "LOT-1", quantity: 10 })],
    undefined,
    "required",
  );

  const result = await register(d, {
    ...enteringDto,
    reason: "adjustment",
    originWarehouseId: "WH-1",
    originLotId: "LOT-1",
    destinationWarehouseId: "WH-2",
    destinationLotId: "LOT-2",
    quantity: 4,
  });

  assert.equal(result.status, "recorded");
  assert.deepEqual(d.lots.asked(), ["LOT-1", "LOT-2"]);
});

test("a replay resolves by read-back without asking the lot catalog again", async () => {
  // El catalogo responde una sola vez y despues falla: un reintento que revalidara el lote se caeria.
  const asked = [];
  const oneShot = {
    describe: async (lotId) => {
      if (asked.length > 0) {
        throw new Error("a replay must not consult the lot catalog");
      }

      asked.push(lotId.value);

      return {
        articleId: new ArticleId("ART-1"),
        warehouseId: new WarehouseId("WH-1"),
        closedAt: null,
      };
    },
  };
  const d = { ...deps([], undefined, "required"), lots: oneShot };
  const dto = { ...enteringDto, destinationLotId: "LOT-1" };

  const first = await register(d, dto);
  const second = await register(d, dto);

  assert.equal(first.status, "recorded");
  assert.equal(second.status, "alreadyRecorded");
  assert.equal(second.movement.id.value, "MOV-1");
  assert.deepEqual(asked, ["LOT-1"]);
  assert.equal(d.movements.size(), 1);
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-1").quantity.value, 10);
});

/** Existencia de un lote: el reparto trabaja sobre identidades del par, no sobre el total. */
function lotStock(lotId, quantity, { warehouseId = "WH-1", locationId = null } = {}) {
  return new Stock({ articleId: "ART-1", warehouseId, lotId, locationId, quantity });
}

/** La asignacion como valores planos, en el orden en que el movimiento la declara. */
function describeAllocation(movement) {
  return movement.allocation.map((entry) => [
    entry.lotId?.value ?? null,
    entry.locationId?.value ?? null,
    entry.quantity.value,
  ]);
}

test("a movement rehydrated with its allocation keeps the declaration and exposes the split", () => {
  const declared = new Movement({
    ...enteringDto,
    reason: "sale",
    originWarehouseId: "WH-1",
    destinationWarehouseId: null,
    quantity: 20,
  });
  const allocation = [
    { direction: "out", lotId: new LotId("LOT-2"), locationId: null, quantity: new Quantity(15) },
    { direction: "out", lotId: new LotId("LOT-1"), locationId: null, quantity: new Quantity(5) },
  ];

  const rehydrated = declared.withAllocation(allocation);

  // La asignacion entra como dato: no recompone nada ni toca el hecho declarado, que sigue igual.
  assert.notEqual(rehydrated, declared);
  assert.ok(Object.isFrozen(rehydrated));
  assert.deepEqual(declared.allocation, []);
  assert.equal(declared.effects.length, 1);
  assert.equal(declared.effects[0].lotId, null);
  assert.deepEqual(describeAllocation(rehydrated), [
    ["LOT-2", null, 15],
    ["LOT-1", null, 5],
  ]);
  assert.deepEqual(
    rehydrated.effects.map((effect) => [effect.direction, effect.lotId?.value ?? null]),
    [
      ["out", "LOT-2"],
      ["out", "LOT-1"],
    ],
  );
  // Lo que no es asignacion sigue siendo el hecho: su identidad, su clase y su cantidad. La cantidad
  // es la del hecho y no la suma del reparto, que es una vista de ella.
  assert.equal(rehydrated.id.value, declared.id.value);
  assert.equal(rehydrated.kind, "outbound");
  assert.equal(rehydrated.quantity.value, 20);
});

test("an allocation that does not add up to the movement quantity is rejected", () => {
  const declared = new Movement({
    ...enteringDto,
    reason: "sale",
    originWarehouseId: "WH-1",
    destinationWarehouseId: null,
    quantity: 20,
  });

  assert.throws(
    () =>
      declared.withAllocation([
        {
          direction: "out",
          lotId: new LotId("LOT-1"),
          locationId: null,
          quantity: new Quantity(5),
        },
      ]),
    (error) =>
      error instanceof MovementError &&
      error.name === "InvalidMovementQuantityError" &&
      error.message === "the movement allocation does not add up to the movement quantity",
  );
});

test("a lotless outbound of a lot-tracked article takes the oldest lot and skips the empty ones", async () => {
  const d = deps(
    [lotStock("LOT-1", 3), lotStock("LOT-2", 0), lotStock("LOT-3", 10)],
    undefined,
    "required",
    [],
    undefined,
    [],
    defaultLots(),
    [{ lotId: "LOT-2" }, { lotId: "LOT-1" }, { lotId: "LOT-3" }],
  );

  const result = await register(d, saleDto({ quantity: 5 }));

  assert.equal(result.status, "recorded");
  // LOT-2 entro primero, pero esta vacio: el reparto es fisico y salta las identidades sin existencia.
  assert.deepEqual(describeAllocation(result.movement), [
    ["LOT-1", null, 3],
    ["LOT-3", null, 2],
  ]);
  assert.deepEqual(d.movements.allocations(), [
    [
      ["out", "LOT-1", null, 3],
      ["out", "LOT-3", null, 2],
    ],
  ]);
  // Los efectos del hecho registrado son los del reparto: una identidad por lote alcanzado.
  assert.deepEqual(
    result.movement.effects.map((effect) => [effect.direction, effect.lotId?.value ?? null]),
    [
      ["out", "LOT-1"],
      ["out", "LOT-3"],
    ],
  );
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-1").quantity.value, 0);
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-2").quantity.value, 0);
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-3").quantity.value, 8);
  // La identidad vacia no se toca: la escritura lleva las alcanzadas, no las del par.
  assert.equal(result.stocks.length, 2);
  assert.equal(d.arrivals.reads(), 1);
  // El reparto es fisico y no consulta el maestro de lotes: el hecho no nombro ninguno.
  assert.deepEqual(d.lots.asked(), []);
});

test("the split inside a lot follows the location order", async () => {
  const d = deps(
    [lotStock("LOT-1", 10, { locationId: "LOC-2" }), lotStock("LOT-1", 4, { locationId: "LOC-1" })],
    undefined,
    "required",
    [],
    undefined,
    [],
    defaultLots(),
    [{ lotId: "LOT-1" }],
  );

  const result = await register(d, saleDto({ quantity: 6 }));

  assert.deepEqual(describeAllocation(result.movement), [
    ["LOT-1", "LOC-1", 4],
    ["LOT-1", "LOC-2", 2],
  ]);
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-1", "LOC-1").quantity.value, 0);
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-1", "LOC-2").quantity.value, 8);
});

test("a declared location limits the split to the identities of that location", async () => {
  const d = deps(
    [
      lotStock("LOT-1", 4, { locationId: "LOC-1" }),
      lotStock("LOT-2", 10, { locationId: "LOC-1" }),
      lotStock("LOT-3", 100, { locationId: "LOC-2" }),
    ],
    undefined,
    "required",
    [],
    undefined,
    [],
    defaultLots(),
    [{ lotId: "LOT-2" }, { lotId: "LOT-1" }, { lotId: "LOT-3" }],
  );

  const result = await register(d, saleDto({ quantity: 6, originLocationId: "LOC-1" }));

  // LOT-2 es el mas viejo de la ubicacion declarada, asi que el reparto empieza por el; el lote de la
  // otra ubicacion no se toca, aunque su existencia alcance para todo el hecho.
  assert.deepEqual(describeAllocation(result.movement), [["LOT-2", "LOC-1", 6]]);
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-1", "LOC-1").quantity.value, 4);
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-2", "LOC-1").quantity.value, 4);
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-3", "LOC-2").quantity.value, 100);
});

test("a split the declared location cannot cover is rejected with insufficient stock", async () => {
  const d = deps(
    [lotStock("LOT-1", 2, { locationId: "LOC-1" }), lotStock("LOT-2", 50, { locationId: "LOC-2" })],
    undefined,
    "required",
    [],
    undefined,
    [],
    defaultLots(),
    [{ lotId: "LOT-1" }],
  );

  // La disponible del par alcanza (52 contra 6); lo que no alcanza es la ubicacion declarada, que es el
  // mismo rechazo que hoy recibe una salida que nombra un lote sin existencia suficiente.
  await assert.rejects(
    register(d, saleDto({ quantity: 6, originLocationId: "LOC-1" })),
    (error) =>
      error instanceof StockError &&
      error.name === "InsufficientStockError" &&
      error.message === "insufficient stock: available 2, requested 6",
  );

  assert.equal(d.movements.size(), 0);
  assert.deepEqual(d.movements.allocations(), []);
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-1", "LOC-1").quantity.value, 2);
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-2", "LOC-2").quantity.value, 50);
  assert.equal(d.stocks.calls().saveMany, 0);
});

test("an outbound that names its lot is applied as declared and never split", async () => {
  const d = deps(
    [lotStock("LOT-1", 10), lotStock("LOT-2", 10)],
    undefined,
    "required",
    [],
    undefined,
    [],
    defaultLots(),
    [{ lotId: "LOT-1" }, { lotId: "LOT-2" }],
  );

  const result = await register(d, saleDto({ quantity: 4, originLotId: "LOT-2" }));

  // El lote explicito gana: ni reparto, ni fila de reparto, ni una lectura del orden de ingreso.
  assert.deepEqual(result.movement.allocation, []);
  assert.deepEqual(d.movements.allocations(), []);
  assert.equal(d.arrivals.reads(), 0);
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-2").quantity.value, 6);
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-1").quantity.value, 10);
});

test("a transfer splits the origin by fifo and keeps the declared lot of the destination", async () => {
  const d = deps(
    [lotStock("LOT-1", 5), lotStock("LOT-2", 10), lotStock("LOT-2", 3, { warehouseId: "WH-2" })],
    undefined,
    "required",
    [],
    undefined,
    [],
    defaultLots(),
    [{ lotId: "LOT-1" }, { lotId: "LOT-2" }],
  );

  const result = await register(d, {
    ...enteringDto,
    reason: "adjustment",
    originWarehouseId: "WH-1",
    destinationWarehouseId: "WH-2",
    destinationLotId: "LOT-2",
    quantity: 6,
  });

  assert.equal(result.status, "recorded");
  assert.equal(result.movement.kind, "transfer");
  // Solo el origen se reparte: el destino es el lote que el hecho declaro.
  assert.deepEqual(describeAllocation(result.movement), [
    ["LOT-1", null, 5],
    ["LOT-2", null, 1],
  ]);
  assert.deepEqual(
    result.movement.effects.map((effect) => [effect.direction, effect.lotId?.value ?? null]),
    [
      ["out", "LOT-1"],
      ["out", "LOT-2"],
      ["in", "LOT-2"],
    ],
  );
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-1").quantity.value, 0);
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-2").quantity.value, 9);
  assert.equal(d.stocks.get("ART-1", "WH-2", "LOT-2").quantity.value, 9);
});

test("a transfer still requires the lot of its destination", async () => {
  const d = deps([lotStock("LOT-1", 10)], undefined, "required");

  await assert.rejects(
    register(d, {
      ...enteringDto,
      reason: "adjustment",
      originWarehouseId: "WH-1",
      destinationWarehouseId: "WH-2",
      quantity: 4,
    }),
    (error) =>
      error instanceof MovementError &&
      error.name === "MovementLotRequiredError" &&
      error.message === "the article requires a lot on every effect of the movement",
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.arrivals.reads(), 0);
});

test("a replay resolves by read-back without splitting again", async () => {
  const d = deps([lotStock("LOT-1", 10)], undefined, "required", [], undefined, [], defaultLots(), [
    { lotId: "LOT-1" },
  ]);
  // La segunda lectura del orden de ingreso falla: un reintento que volviera a repartir se caeria.
  const once = { ...d, arrivals: createArrivals([{ lotId: "LOT-1" }], { once: true }) };
  const dto = saleDto({ quantity: 4 });

  const first = await register(once, dto);
  const second = await register(once, dto);

  assert.equal(first.status, "recorded");
  assert.equal(second.status, "alreadyRecorded");
  // El read-back trae la asignacion guardada, no una nueva.
  assert.deepEqual(describeAllocation(second.movement), [["LOT-1", null, 4]]);
  assert.equal(once.arrivals.reads(), 1);
  assert.equal(d.movements.calls().insertAllocation, 1);
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-1").quantity.value, 6);
});

test("a split is not attempted when the pair has no available stock", async () => {
  const d = deps([lotStock("LOT-1", 3)], undefined, "required", [], undefined, [], defaultLots(), [
    { lotId: "LOT-1" },
  ]);

  await assert.rejects(
    register(d, saleDto({ quantity: 5 })),
    (error) =>
      error instanceof InsufficientAvailableStockError &&
      error.available === 3 &&
      error.requested === 5,
  );

  // La disponible del par se decide antes de repartir, asi que el orden de ingreso no se pregunta.
  assert.equal(d.arrivals.reads(), 0);
  assert.deepEqual(d.movements.allocations(), []);
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-1").quantity.value, 3);
});

test("an article without lots never asks the arrival order and moves its lotless stock", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [],
    undefined,
    [],
    [],
    [{ lotId: "LOT-1" }],
  );

  const result = await register(d, saleDto({ quantity: 4 }));

  assert.equal(result.status, "recorded");
  assert.deepEqual(result.movement.allocation, []);
  assert.deepEqual(d.movements.allocations(), []);
  assert.equal(d.arrivals.reads(), 0);
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 6);
});

test("the catalog is asked once per registration, with the transaction closed", async () => {
  const d = deps();
  const asked = [];
  const articles = {
    describe: async (id) => {
      assert.equal(d.unitOfWork.depth(), 0, "the catalog is asked with the transaction closed");
      asked.push(id.value);
      return { exists: true, lotPolicy: "none" };
    },
  };

  await register({ ...d, articles }, enteringDto);

  assert.deepEqual(asked, ["ART-1"]);
});

test("an outbound movement with a lot decreases only that lot", async () => {
  const d = deps(
    [
      new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 }),
      new Stock({ articleId: "ART-1", warehouseId: "WH-1", lotId: "LOT-1", quantity: 7 }),
    ],
    undefined,
    "required",
  );

  const result = await register(d, {
    ...enteringDto,
    reason: "sale",
    originWarehouseId: "WH-1",
    originLotId: "LOT-1",
    destinationWarehouseId: null,
    quantity: 4,
  });

  assert.equal(result.status, "recorded");
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-1").quantity.value, 3);
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 10);
});

test("a lot without enough stock is rejected even when another lot has stock", async () => {
  const d = deps(
    [
      new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 100 }),
      new Stock({ articleId: "ART-1", warehouseId: "WH-1", lotId: "LOT-1", quantity: 3 }),
    ],
    undefined,
    "required",
  );

  await assert.rejects(
    register(d, {
      ...enteringDto,
      reason: "sale",
      originWarehouseId: "WH-1",
      originLotId: "LOT-1",
      destinationWarehouseId: null,
      quantity: 5,
    }),
    (error) =>
      error instanceof StockError &&
      error.name === "InsufficientStockError" &&
      error.message === "insufficient stock: available 3, requested 5",
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-1").quantity.value, 3);
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 100);
});

test("a transfer with lots reads for the effect and for the alerts and writes once", async () => {
  const d = deps(
    [
      new Stock({ articleId: "ART-1", warehouseId: "WH-1", lotId: "LOT-1", quantity: 10 }),
      new Stock({ articleId: "ART-1", warehouseId: "WH-1", lotId: "LOT-2", quantity: 20 }),
      new Stock({ articleId: "ART-1", warehouseId: "WH-2", lotId: "LOT-2", quantity: 3 }),
    ],
    undefined,
    "required",
  );

  const result = await register(d, {
    ...enteringDto,
    reason: "adjustment",
    originWarehouseId: "WH-1",
    originLotId: "LOT-1",
    destinationWarehouseId: "WH-2",
    destinationLotId: "LOT-2",
    quantity: 4,
  });

  assert.equal(result.status, "recorded");
  assert.deepEqual(d.stocks.calls(), {
    findMany: 0,
    findByArticle: 0,
    findByPairs: 2,
    saveMany: 1,
  });
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-1").quantity.value, 6);
  assert.equal(d.stocks.get("ART-1", "WH-2", "LOT-2").quantity.value, 7);
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-2").quantity.value, 20);
});

test("a movement of an unknown article is rejected before touching the stock", async () => {
  const d = deps([], []);

  await assert.rejects(
    register(d, enteringDto),
    (error) =>
      error instanceof MovementError &&
      error.name === "UnknownMovementArticleError" &&
      error.message === "the movement article does not exist",
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.size(), 0);
});

test("registering a movement writes it once and never reads the history", async () => {
  const d = deps();

  await register(d, enteringDto);

  assert.deepEqual(d.movements.calls(), { insert: 1, insertAllocation: 0, findById: 0 });
});

test("recording the same movement twice does not apply it twice", async () => {
  const d = deps();

  const first = await register(d, enteringDto);
  const second = await register(d, enteringDto);

  assert.equal(first.status, "recorded");
  assert.equal(second.status, "alreadyRecorded");
  assert.equal(second.movement.id.value, "MOV-1");
  assert.equal(d.movements.size(), 1);
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 10);
});

test("a replay still needs the catalog to know the article", async () => {
  const d = deps();
  await register(d, enteringDto);

  await assert.rejects(
    register({ ...d, articles: createCatalog([]) }, enteringDto),
    (error) => error instanceof MovementError && error.name === "UnknownMovementArticleError",
  );

  assert.equal(d.movements.size(), 1);
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 10);
});

test("two concurrent registrations of the same movement apply it once", async () => {
  const d = deps();
  // La unidad de trabajo serializa los trabajos, como la transaccion del adaptador.
  let tail = Promise.resolve();
  const serialized = {
    ...d,
    unitOfWork: {
      run: (work) => {
        const running = tail.then(() => d.unitOfWork.run(work));
        tail = running.catch(() => {});
        return running;
      },
    },
  };

  const results = await Promise.all([
    register(serialized, enteringDto),
    register(serialized, enteringDto),
  ]);

  assert.deepEqual(results.map((result) => result.status).toSorted(), [
    "alreadyRecorded",
    "recorded",
  ]);
  assert.equal(d.movements.size(), 1);
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 10);
});

test("a movement that fails while saving restores the stocks it already touched", async () => {
  const d = deps([
    new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 }),
    new Stock({ articleId: "ART-1", warehouseId: "WH-2", quantity: 3 }),
  ]);
  const failing = {
    ...d,
    movements: {
      ...d.movements,
      insert: async () => {
        throw new Error("the history refused the movement");
      },
    },
  };

  await assert.rejects(
    register(failing, {
      ...enteringDto,
      reason: "adjustment",
      originWarehouseId: "WH-1",
      destinationWarehouseId: "WH-2",
      quantity: 4,
    }),
    /the history refused the movement/,
  );

  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 10);
  assert.equal(d.stocks.get("ART-1", "WH-2").quantity.value, 3);
  assert.equal(d.movements.size(), 0);
});

test("an invalid movement dto is rejected before any port is asked", async () => {
  const d = {
    ...deps(),
    articles: {
      describe: async () => {
        throw new Error("the catalog must not be asked for an invalid movement");
      },
    },
  };

  await assert.rejects(
    register(d, { ...enteringDto, quantity: 0 }),
    (error) => error instanceof MovementError && error.name === "InvalidMovementQuantityError",
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.size(), 0);
});

test("reading a movement returns it, and an unknown id returns null", async () => {
  const d = deps();
  await register(d, enteringDto);

  const found = await MovementQueries.get(d.movements, "MOV-1");
  const missing = await MovementQueries.get(d.movements, "MOV-9");

  assert.ok(found instanceof Movement);
  assert.equal(found.kind, "inbound");
  assert.equal(missing, null);
});

test("listing movements returns a page and reports whether more remain", async () => {
  const d = deps();
  await register(d, enteringDto);
  await register(d, { ...enteringDto, id: "MOV-2" });
  await register(d, { ...enteringDto, id: "MOV-3" });

  const first = await MovementQueries.list(d.movements, { limit: 2, offset: 0 });

  assert.deepEqual(
    first.items.map((movement) => movement.id.value),
    ["MOV-1", "MOV-2"],
  );
  assert.equal(first.hasMore, true);
  assert.deepEqual(d.movements.asked(), { limit: 3, offset: 0 });

  const second = await MovementQueries.list(d.movements, { limit: 2, offset: 2 });

  assert.deepEqual(
    second.items.map((movement) => movement.id.value),
    ["MOV-3"],
  );
  assert.equal(second.hasMore, false);
});

/** Lector que falla si lo tocan: la entrada se valida antes de pedirle algo al puerto. */
function createForbiddenReader() {
  const refuse = () => {
    throw new Error("the reader must not be asked with invalid input");
  };

  return { findById: refuse, list: refuse, findByReference: refuse, findByArticle: refuse };
}

test("querying movements by reference returns every reason of that reference and nothing else", async () => {
  const d = deps();
  await register(d, { ...enteringDto, id: "MOV-1", reference: " SALE-9 " });
  await register(d, { ...enteringDto, id: "MOV-2", reason: "return", reference: "SALE-9" });
  await register(d, { ...enteringDto, id: "MOV-3", reference: "OTHER-1" });

  const found = await MovementQueries.byReference(d.movements, "  SALE-9  ");

  assert.deepEqual(found.map((movement) => movement.id.value).toSorted(), ["MOV-1", "MOV-2"]);
  // La referencia se recorta antes del puerto: buscar con espacios es buscar la misma.
  assert.equal(d.movements.referenceAsked(), "SALE-9");
});

test("querying movements by an unknown reference returns an empty list", async () => {
  const d = deps();
  await register(d, { ...enteringDto, reference: "SALE-9" });

  const found = await MovementQueries.byReference(d.movements, "NOPE-1");

  assert.deepEqual(found, []);
  assert.equal(d.movements.referenceAsked(), "NOPE-1");
});

test("querying movements by a blank reference fails before the port", async () => {
  await assert.rejects(
    () => MovementQueries.byReference(createForbiddenReader(), "   "),
    (error) =>
      error instanceof MovementError &&
      error.name === "InvalidMovementReferenceError" &&
      error.message === "movement reference must be a non-empty string or null",
  );
});

test("registering a movement with an actor round-trips it and without one stays null", async () => {
  const d = deps();

  const authored = await register(d, { ...enteringDto, id: "MOV-1", actorId: "  USER-7  " });
  const system = await register(d, { ...enteringDto, id: "MOV-2" });

  // El actor viaja recortado como toda identidad opaca, y el hecho del sistema no tiene actor.
  assert.equal(authored.movement.actorId, "USER-7");
  assert.equal(system.movement.actorId, null);
  assert.equal((await MovementQueries.get(d.movements, "MOV-1")).actorId, "USER-7");
  assert.equal((await MovementQueries.get(d.movements, "MOV-2")).actorId, null);
});

test("registering a movement with a blank actor fails before the port", async () => {
  const d = deps();

  await assert.rejects(
    () => register(d, { ...enteringDto, actorId: "   " }),
    (error) =>
      error instanceof MovementError &&
      error.name === "InvalidMovementActorError" &&
      error.message === "movement actor must be a non-empty string or null",
  );
  assert.equal(d.movements.calls().insert, 0);
});

test("querying movements by article returns a page with the limit + 1 probe", async () => {
  const d = deps([], ["ART-1", "ART-2"]);
  await register(d, { ...enteringDto, id: "MOV-1" });
  await register(d, { ...enteringDto, id: "MOV-2" });
  await register(d, { ...enteringDto, id: "MOV-3" });
  await register(d, { ...enteringDto, id: "MOV-4", articleId: "ART-2" });

  const first = await MovementQueries.byArticle(d.movements, " ART-1 ", { limit: 2, offset: 0 });

  assert.deepEqual(
    first.items.map((movement) => movement.id.value),
    ["MOV-1", "MOV-2"],
  );
  assert.equal(first.hasMore, true);
  assert.deepEqual(d.movements.articleAsked(), { limit: 3, offset: 0 });
  assert.ok(first.items.every((movement) => movement.articleId.value === "ART-1"));

  const second = await MovementQueries.byArticle(d.movements, "ART-1", { limit: 2, offset: 2 });

  assert.deepEqual(
    second.items.map((movement) => movement.id.value),
    ["MOV-3"],
  );
  assert.equal(second.hasMore, false);
});

test("querying movements by article with an invalid id fails before the port", async () => {
  await assert.rejects(
    () => MovementQueries.byArticle(createForbiddenReader(), "  ", { limit: 2, offset: 0 }),
    (error) =>
      error instanceof ArticleIdError &&
      error.name === "InvalidArticleIdError" &&
      error.message === "article id must be a non-empty string",
  );
});

test("a transfer between two lots of one warehouse moves only those stocks", async () => {
  const d = deps(
    [
      new Stock({ articleId: "ART-1", warehouseId: "WH-1", lotId: "LOT-1", quantity: 10 }),
      new Stock({ articleId: "ART-1", warehouseId: "WH-1", lotId: "LOT-2", quantity: 3 }),
    ],
    undefined,
    "required",
  );

  const result = await register(d, {
    ...enteringDto,
    reason: "adjustment",
    originWarehouseId: "WH-1",
    originLotId: "LOT-1",
    destinationWarehouseId: "WH-1",
    destinationLotId: "LOT-2",
    quantity: 4,
  });

  assert.equal(result.status, "recorded");
  assert.equal(result.movement.kind, "transfer");
  assert.deepEqual(d.stocks.calls(), {
    findMany: 0,
    findByArticle: 0,
    findByPairs: 2,
    saveMany: 1,
  });
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-1").quantity.value, 6);
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-2").quantity.value, 7);
});

test("a movement that takes the total below the minimum returns the alert", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [minimum("ART-1", "WH-1", 8)],
  );

  const result = await register(d, {
    ...enteringDto,
    reason: "sale",
    originWarehouseId: "WH-1",
    destinationWarehouseId: null,
    quantity: 4,
  });

  assert.equal(result.status, "recorded");
  assert.equal(result.alerts.length, 1);
  const [alert] = result.alerts;
  assert.ok(alert.articleId instanceof ArticleId);
  assert.ok(alert.warehouseId instanceof WarehouseId);
  assert.ok(alert.available instanceof Quantity);
  assert.ok(alert.minimum instanceof Quantity);
  assert.equal(alert.articleId.value, "ART-1");
  assert.equal(alert.warehouseId.value, "WH-1");
  assert.equal(alert.available.value, 6);
  assert.equal(alert.minimum.value, 8);
});

test("a movement that leaves the total exactly at the minimum does not alert", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [minimum("ART-1", "WH-1", 8)],
  );

  const result = await register(d, {
    ...enteringDto,
    reason: "sale",
    originWarehouseId: "WH-1",
    destinationWarehouseId: null,
    quantity: 2,
  });

  assert.equal(result.status, "recorded");
  assert.equal(result.stocks[0].quantity.value, 8);
  assert.deepEqual(result.alerts, []);
});

test("a minimum of null never alerts", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [minimum("ART-1", "WH-1", null)],
  );

  const result = await register(d, {
    ...enteringDto,
    reason: "sale",
    originWarehouseId: "WH-1",
    destinationWarehouseId: null,
    quantity: 9,
  });

  assert.equal(result.status, "recorded");
  assert.equal(result.stocks[0].quantity.value, 1);
  assert.deepEqual(result.alerts, []);
});

test("the alert compares the sum of the lots of the warehouse", async () => {
  const d = deps(
    [
      new Stock({ articleId: "ART-1", warehouseId: "WH-1", lotId: "LOT-1", quantity: 10 }),
      new Stock({ articleId: "ART-1", warehouseId: "WH-1", lotId: "LOT-2", quantity: 10 }),
      new Stock({ articleId: "ART-1", warehouseId: "WH-1", lotId: "LOT-3", quantity: 10 }),
    ],
    undefined,
    "required",
    [minimum("ART-1", "WH-1", 20)],
  );

  const result = await register(d, {
    ...enteringDto,
    reason: "sale",
    originWarehouseId: "WH-1",
    originLotId: "LOT-1",
    destinationWarehouseId: null,
    quantity: 6,
  });

  assert.equal(result.status, "recorded");
  // El lote que salio queda por debajo del minimo, pero la suma del par (4 + 10 + 10) lo alcanza.
  assert.equal(result.stocks[0].quantity.value, 4);
  assert.deepEqual(result.alerts, []);
});

test("a replay carries no alerts and does not ask the minimums again", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [minimum("ART-1", "WH-1", 8)],
  );
  const replayDto = {
    ...enteringDto,
    reason: "sale",
    originWarehouseId: "WH-1",
    destinationWarehouseId: null,
    quantity: 4,
  };

  const first = await register(d, replayDto);
  const second = await register(d, replayDto);

  assert.equal(first.alerts.length, 1);
  assert.equal(second.status, "alreadyRecorded");
  assert.equal("alerts" in second, false);
  assert.equal(d.minimums.reads(), 1);
});

test("an alert fires when the physical total is above the minimum but the available is below it", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [minimum("ART-1", "WH-1", 10)],
    undefined,
    [reservationOf("RES-1", 9)],
  );

  const result = await register(d, { ...enteringDto, quantity: 2 });

  assert.equal(result.status, "recorded");
  // La fisica queda en 12, por encima del minimo: el aviso sale de lo disponible, no del total.
  assert.equal(result.stocks[0].quantity.value, 12);
  assert.equal(result.alerts.length, 1);
  assert.equal(result.alerts[0].available.value, 3);
  assert.equal(result.alerts[0].minimum.value, 10);
});

test("no alert when the available is at or above the minimum", async () => {
  for (const reserved of [2, 1]) {
    const d = deps(
      [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
      undefined,
      "none",
      [minimum("ART-1", "WH-1", 10)],
      undefined,
      [reservationOf("RES-1", reserved)],
    );

    const result = await register(d, { ...enteringDto, quantity: 2 });

    assert.equal(result.status, "recorded");
    // 12 fisicos menos lo reservado: justo en el minimo (10) y por encima (11) no avisan.
    assert.equal(result.stocks[0].quantity.value, 12);
    assert.deepEqual(result.alerts, []);
  }
});

test("the reservations are asked once per registration, also for the alert", async () => {
  const d = deps(
    [
      new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 }),
      new Stock({ articleId: "ART-1", warehouseId: "WH-2", quantity: 3 }),
    ],
    undefined,
    "none",
    [minimum("ART-1", "WH-1", 8), minimum("ART-1", "WH-2", 20)],
    undefined,
    [reservationOf("RES-1", 4, "active", { warehouseId: "WH-2" })],
  );

  const result = await register(d, {
    ...enteringDto,
    reason: "adjustment",
    originWarehouseId: "WH-1",
    destinationWarehouseId: "WH-2",
    quantity: 4,
  });

  assert.equal(result.status, "recorded");
  // Una sola lectura para las dos cosas: la disponible de la salida y el aviso del minimo.
  assert.deepEqual(d.reservations.calls(), { findById: 0, findActiveFor: 1, findByReference: 0 });
  assert.deepEqual(
    d.reservations
      .asked()
      .map((pair) => `${pair.articleId.value}|${pair.warehouseId.value}`)
      .toSorted(),
    ["ART-1|WH-1", "ART-1|WH-2"],
  );
  // WH-1 queda en 6 fisicos y WH-2 en 7 con 4 reservados: 3 disponibles contra un minimo de 20.
  assert.deepEqual(
    result.alerts.map((alert) => `${alert.warehouseId.value}|${alert.available.value}`),
    ["WH-1|6", "WH-2|3"],
  );
});

test("a registration with a minimum and a consumed reservation alerts with the derived available", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [minimum("ART-1", "WH-1", 5)],
    undefined,
    [reservationOf("RES-A", 4), reservationOf("RES-B", 3)],
  );

  // La salida consume RES-A: despues de escribir quedan 6 fisicos y solo RES-B comprometida.
  const result = await register(d, saleDto({ reference: "REF-RES-A" }));

  assert.equal(result.status, "recorded");
  assert.equal(d.reservations.get("RES-A").status, "consumed");
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 6);
  // La consumida deja de contar y las demas siguen: 6 menos 3, el mismo nivel que daba la segunda
  // lectura, sin pedirla.
  assert.deepEqual(
    result.alerts.map((alert) => `${alert.warehouseId.value}|${alert.available.value}`),
    ["WH-1|3"],
  );
  assert.deepEqual(d.reservations.calls(), { findById: 0, findActiveFor: 1, findByReference: 0 });
  assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 0, consume: 1 });
});

test("a movement whose pairs have no minimum does not read again for the alert", async () => {
  const d = deps();

  await register(d, enteringDto);

  // El registro lee los pares una vez para las existencias; una entrada no consulta reservas, y el
  // aviso sin minimo no lee nada.
  assert.equal(d.minimums.reads(), 1);
  assert.equal(d.stocks.calls().findByPairs, 1);
  assert.equal(d.reservations.calls().findActiveFor, 0);
});

test("the minimums are asked once per registration with every affected pair", async () => {
  const d = deps(
    [
      new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 }),
      new Stock({ articleId: "ART-1", warehouseId: "WH-2", quantity: 3 }),
    ],
    undefined,
    "none",
    [minimum("ART-1", "WH-1", 8)],
  );

  await register(d, {
    ...enteringDto,
    reason: "adjustment",
    originWarehouseId: "WH-1",
    destinationWarehouseId: "WH-2",
    quantity: 4,
  });

  assert.equal(d.minimums.reads(), 1);
  assert.deepEqual(
    d.minimums
      .asked()
      .map((pair) => `${pair.articleId.value}|${pair.warehouseId.value}`)
      .toSorted(),
    ["ART-1|WH-1", "ART-1|WH-2"],
  );
});

test("a movement that touches two pairs reads the stock of both in one call", async () => {
  const d = deps(
    [
      new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 }),
      new Stock({ articleId: "ART-1", warehouseId: "WH-2", quantity: 3 }),
    ],
    undefined,
    "none",
    [minimum("ART-1", "WH-1", 8), minimum("ART-1", "WH-2", 20)],
  );

  const result = await register(d, {
    ...enteringDto,
    reason: "adjustment",
    originWarehouseId: "WH-1",
    destinationWarehouseId: "WH-2",
    quantity: 4,
  });

  assert.equal(result.status, "recorded");
  // Los dos pares se leen juntos —una vez para el efecto y otra para el aviso—: antes eran dos
  // `findByArticle`, uno por par con minimo.
  assert.deepEqual(d.stocks.calls(), {
    findMany: 0,
    findByArticle: 0,
    findByPairs: 2,
    saveMany: 1,
  });
  assert.deepEqual(
    d.stocks
      .pairsAsked()
      .map((pair) => `${pair.articleId.value}|${pair.warehouseId.value}`)
      .toSorted(),
    ["ART-1|WH-1", "ART-1|WH-2"],
  );
  // Los dos totales salen de esa lectura: 6 de WH-1 y 7 de WH-2, los dos por debajo de su minimo.
  assert.deepEqual(
    result.alerts.map((alert) => `${alert.warehouseId.value}|${alert.available.value}`),
    ["WH-1|6", "WH-2|7"],
  );
});

test("a transfer between two lots of one warehouse asks that pair once and alerts once", async () => {
  const d = deps(
    [
      new Stock({ articleId: "ART-1", warehouseId: "WH-1", lotId: "LOT-1", quantity: 10 }),
      new Stock({ articleId: "ART-1", warehouseId: "WH-1", lotId: "LOT-2", quantity: 3 }),
    ],
    undefined,
    "required",
    [minimum("ART-1", "WH-1", 20)],
  );

  const result = await register(d, {
    ...enteringDto,
    reason: "adjustment",
    originWarehouseId: "WH-1",
    originLotId: "LOT-1",
    destinationWarehouseId: "WH-1",
    destinationLotId: "LOT-2",
    quantity: 4,
  });

  assert.equal(result.status, "recorded");
  assert.equal(d.minimums.asked().length, 1);
  assert.equal(result.alerts.length, 1);
  assert.equal(result.alerts[0].available.value, 13);
  assert.equal(result.alerts[0].minimum.value, 20);
});

test("an inbound movement with a location creates the stock of that location, not the one without location", async () => {
  const d = deps([new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 4 })]);

  const result = await register(d, { ...enteringDto, destinationLocationId: " LOC-1 " });

  assert.equal(result.status, "recorded");
  assert.equal(result.stocks[0].locationId.value, "LOC-1");
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 4);
  assert.equal(d.stocks.get("ART-1", "WH-1", null, "LOC-1").quantity.value, 10);
  assert.equal(d.stocks.size(), 2);
});

test("an outbound movement with a location decreases only that location", async () => {
  const d = deps([
    new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 }),
    new Stock({ articleId: "ART-1", warehouseId: "WH-1", locationId: "LOC-1", quantity: 7 }),
  ]);

  const result = await register(d, {
    ...enteringDto,
    reason: "sale",
    originWarehouseId: "WH-1",
    originLocationId: "LOC-1",
    destinationWarehouseId: null,
    quantity: 4,
  });

  assert.equal(result.status, "recorded");
  assert.equal(d.stocks.get("ART-1", "WH-1", null, "LOC-1").quantity.value, 3);
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 10);
});

test("a location without enough stock is rejected even when another location has stock", async () => {
  const d = deps([
    new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 100 }),
    new Stock({ articleId: "ART-1", warehouseId: "WH-1", locationId: "LOC-1", quantity: 3 }),
  ]);

  await assert.rejects(
    register(d, {
      ...enteringDto,
      reason: "sale",
      originWarehouseId: "WH-1",
      originLocationId: "LOC-1",
      destinationWarehouseId: null,
      quantity: 5,
    }),
    (error) =>
      error instanceof StockError &&
      error.name === "InsufficientStockError" &&
      error.message === "insufficient stock: available 3, requested 5",
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.get("ART-1", "WH-1", null, "LOC-1").quantity.value, 3);
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 100);
});

test("a transfer between two locations of one warehouse reads for the effect and for the alerts", async () => {
  const d = deps([
    new Stock({ articleId: "ART-1", warehouseId: "WH-1", locationId: "LOC-1", quantity: 10 }),
    new Stock({ articleId: "ART-1", warehouseId: "WH-1", locationId: "LOC-2", quantity: 3 }),
  ]);

  const result = await register(d, {
    ...enteringDto,
    reason: "adjustment",
    originWarehouseId: "WH-1",
    originLocationId: "LOC-1",
    destinationWarehouseId: "WH-1",
    destinationLocationId: "LOC-2",
    quantity: 4,
  });

  assert.equal(result.status, "recorded");
  assert.equal(result.movement.kind, "transfer");
  assert.deepEqual(d.stocks.calls(), {
    findMany: 0,
    findByArticle: 0,
    findByPairs: 2,
    saveMany: 1,
  });
  assert.equal(d.stocks.get("ART-1", "WH-1", null, "LOC-1").quantity.value, 6);
  assert.equal(d.stocks.get("ART-1", "WH-1", null, "LOC-2").quantity.value, 7);
});

test("a location of another warehouse is rejected before the transaction", async () => {
  const d = deps([], undefined, "none", [], ["WH-1|LOC-1"]);

  await assert.rejects(
    register(d, { ...enteringDto, destinationWarehouseId: "WH-2", destinationLocationId: "LOC-1" }),
    (error) =>
      error instanceof MovementError &&
      error.name === "MovementLocationNotInWarehouseError" &&
      error.message === "the movement location LOC-1 does not belong to warehouse WH-2",
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.size(), 0);
  assert.equal(d.unitOfWork.depth(), 0);
});

test("an unknown location is rejected before the transaction and never touches the stock", async () => {
  const d = deps([], undefined, "none", [], []);
  const refuse = () => {
    throw new Error("the stock must not be touched for an unknown location");
  };
  const untouched = {
    ...d,
    stocks: {
      ...d.stocks,
      findMany: refuse,
      findByArticle: refuse,
      findByPairs: refuse,
      saveMany: refuse,
    },
  };

  await assert.rejects(
    register(untouched, { ...enteringDto, destinationLocationId: "LOC-9" }),
    (error) =>
      error instanceof MovementError &&
      error.name === "MovementLocationNotInWarehouseError" &&
      error.message === "the movement location LOC-9 does not belong to warehouse WH-1",
  );

  assert.equal(d.movements.size(), 0);
  assert.deepEqual(d.stocks.calls(), {
    findMany: 0,
    findByArticle: 0,
    findByPairs: 0,
    saveMany: 0,
  });
  assert.equal(d.stocks.size(), 0);
});

test("the location directory is asked once per declared location, with the transaction closed", async () => {
  const d = deps([
    new Stock({ articleId: "ART-1", warehouseId: "WH-1", locationId: "LOC-1", quantity: 20 }),
  ]);
  const asked = [];
  const locations = {
    existsIn: async (warehouseId, locationId) => {
      assert.equal(
        d.unitOfWork.depth(),
        0,
        "the location directory is asked with the transaction closed",
      );
      asked.push(`${warehouseId.value}|${locationId.value}`);
      return true;
    },
  };

  await register(
    { ...d, locations },
    {
      ...enteringDto,
      reason: "adjustment",
      originWarehouseId: "WH-1",
      originLocationId: "LOC-1",
      destinationWarehouseId: "WH-2",
      destinationLocationId: "LOC-2",
    },
  );

  assert.deepEqual(asked, ["WH-1|LOC-1", "WH-2|LOC-2"]);
});

test("a movement without a location never asks the location directory", async () => {
  const d = deps();

  await register(d, enteringDto);

  assert.deepEqual(d.locations.asked(), []);
});

/** Salida del par con la referencia que nombra una reserva activa: el hecho que la consume. */
function saleDto(overrides = {}) {
  return {
    ...enteringDto,
    reason: "sale",
    originWarehouseId: "WH-1",
    destinationWarehouseId: null,
    quantity: 4,
    ...overrides,
  };
}

test("an outbound movement with the reference of an active reservation consumes it", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [],
    undefined,
    [reservationOf("RES-1", 4)],
  );
  const consuming = {
    ...d,
    reservations: {
      ...d.reservations,
      writer: {
        ...d.reservations.writer,
        consume: async (id, quantity) => {
          // El hecho y el estado de la reserva son una sola cosa: el consumo ocurre adentro.
          assert.ok(
            d.unitOfWork.depth() > 0,
            "the reservation is consumed inside the unit of work",
          );
          return d.reservations.writer.consume(id, quantity);
        },
      },
    },
  };

  const result = await register(consuming, saleDto({ reference: "REF-RES-1" }));

  assert.equal(result.status, "recorded");
  assert.equal(result.movement.reference, "REF-RES-1");
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 6);
  assert.equal(d.reservations.get("RES-1").status, "consumed");
  assert.deepEqual(d.reservations.active(), []);
  // Dos lecturas de existencias —la del efecto y la del aviso—, una de reservas, una escritura de
  // existencias y una de estado.
  assert.deepEqual(d.stocks.calls(), {
    findMany: 0,
    findByArticle: 0,
    findByPairs: 2,
    saveMany: 1,
  });
  assert.deepEqual(d.reservations.calls(), { findById: 0, findActiveFor: 1, findByReference: 0 });
  assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 0, consume: 1 });
});

test("a sale with its own reservation succeeds even when another order reserved part of the pair", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [],
    undefined,
    [reservationOf("RES-A", 3), reservationOf("RES-B", 4)],
  );

  // La fisica menos las dos reservas (3) no alcanza para 4; sin la propia, quedan 7 disponibles.
  const result = await register(d, saleDto({ reference: "REF-RES-B" }));

  assert.equal(result.status, "recorded");
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 6);
  assert.equal(d.reservations.get("RES-B").status, "consumed");
  assert.deepEqual(
    d.reservations.active().map((reservation) => reservation.id.value),
    ["RES-A"],
  );
});

test("an outbound movement without a reservation fails when another order leaves the available short", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [],
    undefined,
    [reservationOf("RES-A", 8)],
  );

  await assert.rejects(
    register(d, saleDto({ quantity: 5 })),
    (error) =>
      error instanceof InsufficientAvailableStockError &&
      error.name === "InsufficientAvailableStockError" &&
      error.available === 2 &&
      error.requested === 5 &&
      error.pair.articleId.value === "ART-1" &&
      error.pair.warehouseId.value === "WH-1",
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 10);
  assert.equal(d.stocks.calls().saveMany, 0);
  assert.equal(d.reservations.get("RES-A").status, "active");
  assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 0, consume: 0 });
});

test("an outbound movement whose reservation does not cover its quantity fails and keeps it active", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [],
    undefined,
    [reservationOf("RES-1", 3)],
  );

  await assert.rejects(
    register(d, saleDto({ quantity: 5, reference: "REF-RES-1" })),
    (error) =>
      error instanceof InsufficientAvailableStockError &&
      error.name === "InsufficientAvailableStockError" &&
      error.available === 3 &&
      error.requested === 5,
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 10);
  assert.equal(d.stocks.calls().saveMany, 0);
  assert.equal(d.reservations.get("RES-1").status, "active");
  assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 0, consume: 0 });
});

test("an inbound movement never consumes anything and never fails for availability", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [],
    undefined,
    [reservationOf("RES-1", 10)],
  );

  const result = await register(d, { ...enteringDto, quantity: 5, reference: "REF-RES-1" });

  assert.equal(result.status, "recorded");
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 15);
  assert.equal(d.reservations.get("RES-1").status, "active");
  assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 0, consume: 0 });
  // Una entrada no compite con ninguna reserva: ni siquiera las consulta.
  assert.equal(d.reservations.calls().findActiveFor, 0);
});

test("a transfer checks only the origin and succeeds when the destination holds reservations", async () => {
  const d = deps(
    [
      new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 }),
      new Stock({ articleId: "ART-1", warehouseId: "WH-2", quantity: 3 }),
    ],
    undefined,
    "none",
    [],
    undefined,
    [reservationOf("RES-D", 30, "active", { warehouseId: "WH-2" })],
  );

  const result = await register(d, {
    ...enteringDto,
    reason: "adjustment",
    originWarehouseId: "WH-1",
    destinationWarehouseId: "WH-2",
    quantity: 4,
    reference: "REF-RES-D",
  });

  assert.equal(result.status, "recorded");
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 6);
  assert.equal(d.stocks.get("ART-1", "WH-2").quantity.value, 7);
  // La reserva del destino no se consume: el unico lado que sale es el origen.
  assert.equal(d.reservations.get("RES-D").status, "active");
  assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 0, consume: 0 });
});

test("a replay does not consume and does not read the reservations", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [],
    undefined,
    [reservationOf("RES-1", 4)],
  );
  const dto = saleDto({ reference: "REF-RES-1" });

  const first = await register(d, dto);
  const second = await register(d, dto);

  assert.equal(first.status, "recorded");
  assert.equal(second.status, "alreadyRecorded");
  assert.equal(d.reservations.get("RES-1").status, "consumed");
  assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 0, consume: 1 });
  assert.equal(d.reservations.calls().findActiveFor, 1);
  // El reintento no suma ninguna lectura: las dos son del primer registro.
  assert.equal(d.stocks.calls().findByPairs, 2);
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 6);
});

test("a partial consumption keeps the reservation open with its remaining quantity", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [],
    undefined,
    [reservationOf("RES-1", 5)],
  );

  const result = await register(d, saleDto({ reference: "REF-RES-1", quantity: 2 }));

  assert.equal(result.status, "recorded");
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 8);
  const reservation = d.reservations.get("RES-1");

  assert.equal(reservation.status, "active");
  assert.equal(reservation.quantity.value, 5);
  assert.equal(reservation.remainingQuantity.value, 3);
  assert.deepEqual(
    d.reservations.active().map((one) => one.id.value),
    ["RES-1"],
  );
  assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 0, consume: 1 });
});

test("consuming the remaining units of a confirmed reservation closes it at zero", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [],
    undefined,
    [reservationOf("RES-1", 5, "confirmed")],
  );

  const first = await register(d, saleDto({ id: "MOV-1", reference: "REF-RES-1", quantity: 2 }));

  assert.equal(first.status, "recorded");
  assert.equal(d.reservations.get("RES-1").status, "confirmed");
  assert.equal(d.reservations.get("RES-1").remainingQuantity.value, 3);

  const second = await register(d, saleDto({ id: "MOV-2", reference: "REF-RES-1", quantity: 3 }));

  assert.equal(second.status, "recorded");
  const reservation = d.reservations.get("RES-1");

  assert.equal(reservation.status, "consumed");
  assert.equal(reservation.remainingQuantity.value, 0);
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 5);
  assert.deepEqual(d.reservations.active(), []);
  assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 0, consume: 2 });
});

test("an outbound movement that exceeds the remaining quantity fails with that remaining", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [],
    undefined,
    [reservationOf("RES-1", 5).consume(2)],
  );

  await assert.rejects(
    register(d, saleDto({ reference: "REF-RES-1", quantity: 4 })),
    (error) =>
      error instanceof InsufficientAvailableStockError &&
      error.name === "InsufficientAvailableStockError" &&
      error.available === 3 &&
      error.requested === 4,
  );

  const reservation = d.reservations.get("RES-1");

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 10);
  assert.equal(d.stocks.calls().saveMany, 0);
  assert.equal(reservation.status, "active");
  assert.equal(reservation.remainingQuantity.value, 3);
  assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 0, consume: 0 });
});

test("a replay of a partial consumption does not reduce the remaining twice", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [],
    undefined,
    [reservationOf("RES-1", 5)],
  );
  const dto = saleDto({ reference: "REF-RES-1", quantity: 2 });

  const first = await register(d, dto);
  const second = await register(d, dto);

  assert.equal(first.status, "recorded");
  assert.equal(second.status, "alreadyRecorded");
  const reservation = d.reservations.get("RES-1");

  assert.equal(reservation.status, "active");
  assert.equal(reservation.remainingQuantity.value, 3);
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 8);
  assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 0, consume: 1 });
  assert.equal(d.reservations.calls().findActiveFor, 1);
});

test("a failed conditional consumption rejects the movement and leaves it unwritten", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [],
    undefined,
    [reservationOf("RES-1", 5)],
  );
  const writes = d.reservations.writes();
  const failing = {
    ...d,
    reservations: {
      ...d.reservations,
      writer: {
        ...d.reservations.writer,
        consume: async () => {
          writes.consume += 1;
          return false;
        },
      },
    },
  };

  await assert.rejects(
    register(failing, saleDto({ reference: "REF-RES-1", quantity: 2 })),
    (error) =>
      error.name === "ReservationConsumptionConflictError" &&
      error.message ===
        "the reservation RES-1 could not consume 2 units: another transition changed it" &&
      error.reservationId.value === "RES-1" &&
      error.requested === 2,
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 10);
  assert.equal(d.stocks.calls().saveMany, 0);
  assert.equal(d.reservations.get("RES-1").status, "active");
  assert.equal(d.reservations.get("RES-1").remainingQuantity.value, 5);
});

test("an explicit reservation id consumes exactly that reservation among several matches", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [],
    undefined,
    [
      reservationOf("RES-1", 3, "active", {}, "SALE-9"),
      reservationOf("RES-2", 4, "active", {}, "SALE-9"),
    ],
  );

  const result = await register(
    d,
    saleDto({ reference: "SALE-9", quantity: 2, reservationId: "  RES-2  " }),
  );

  assert.equal(result.status, "recorded");
  assert.equal(result.movement.reservationId.value, "RES-2");
  assert.equal(d.reservations.get("RES-1").status, "active");
  assert.equal(d.reservations.get("RES-1").remainingQuantity.value, 3);
  assert.equal(d.reservations.get("RES-2").status, "active");
  assert.equal(d.reservations.get("RES-2").remainingQuantity.value, 2);
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 8);
  assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 0, consume: 1 });
});

test("a reference matching several open reservations without an id is ambiguous and writes nothing", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [],
    undefined,
    [
      reservationOf("RES-1", 3, "active", {}, "SALE-9"),
      reservationOf("RES-2", 4, "active", {}, "SALE-9"),
    ],
  );

  await assert.rejects(
    register(d, saleDto({ reference: "SALE-9", quantity: 2 })),
    (error) =>
      error instanceof ApplicationError &&
      error.name === "ReservationSelectionAmbiguousError" &&
      error.message ===
        "2 open reservations match reference SALE-9 for article ART-1 in the warehouse WH-1: pass reservationId to choose one" &&
      error.reference === "SALE-9" &&
      error.pair.articleId.value === "ART-1" &&
      error.pair.warehouseId.value === "WH-1" &&
      error.candidates === 2,
  );

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 10);
  assert.equal(d.stocks.calls().saveMany, 0);
  assert.equal(d.reservations.get("RES-1").status, "active");
  assert.equal(d.reservations.get("RES-1").remainingQuantity.value, 3);
  assert.equal(d.reservations.get("RES-2").status, "active");
  assert.equal(d.reservations.get("RES-2").remainingQuantity.value, 4);
  assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 0, consume: 0 });
});

test("an explicit reservation id that is unknown, closed or from another reference or pair writes nothing", async () => {
  const cases = [
    {
      name: "unknown id",
      reservations: [reservationOf("RES-1", 3, "active", {}, "SALE-9")],
      dto: saleDto({ reference: "SALE-9", quantity: 2, reservationId: "RES-404" }),
    },
    {
      name: "closed reservation",
      reservations: [reservationOf("RES-1", 3, "released", {}, "SALE-9")],
      dto: saleDto({ reference: "SALE-9", quantity: 2, reservationId: "RES-1" }),
    },
    {
      name: "foreign reference",
      reservations: [reservationOf("RES-1", 3, "active", {}, "OTHER-9")],
      dto: saleDto({ reference: "SALE-9", quantity: 2, reservationId: "RES-1" }),
    },
    {
      name: "foreign pair",
      reservations: [reservationOf("RES-1", 3, "active", { warehouseId: "WH-2" }, "SALE-9")],
      dto: saleDto({ reference: "SALE-9", quantity: 2, reservationId: "RES-1" }),
    },
  ];

  for (const { name, reservations, dto } of cases) {
    const d = deps(
      [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
      undefined,
      "none",
      [],
      undefined,
      reservations,
    );

    await assert.rejects(
      register(d, dto),
      (error) =>
        error instanceof ApplicationError &&
        error.name === "ReservationTargetNotOpenError" &&
        error.reservationId.value === dto.reservationId &&
        error.message ===
          `the reservation ${dto.reservationId} is not an open target for this movement`,
      name,
    );
    assert.equal(d.movements.size(), 0, name);
    assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 10, name);
    assert.equal(d.stocks.calls().saveMany, 0, name);
    assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 0, consume: 0 }, name);
  }
});

test("a movement without a reference or outbound side rejects an explicit reservation id and writes nothing", async () => {
  const reservations = [reservationOf("RES-1", 4, "active", {}, "SALE-9")];
  const inbound = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [],
    undefined,
    reservations,
  );
  const noReference = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [],
    undefined,
    reservations,
  );

  await assert.rejects(
    register(inbound, { ...enteringDto, reference: "SALE-9", reservationId: "RES-1" }),
    (error) =>
      error instanceof ApplicationError &&
      error.name === "ReservationTargetNotOpenError" &&
      error.reservationId.value === "RES-1" &&
      error.message === "the reservation RES-1 is not an open target for this movement",
  );
  await assert.rejects(
    register(noReference, saleDto({ quantity: 2, reservationId: "RES-1" })),
    (error) =>
      error instanceof ApplicationError &&
      error.name === "ReservationTargetNotOpenError" &&
      error.reservationId.value === "RES-1" &&
      error.message === "the reservation RES-1 is not an open target for this movement",
  );

  for (const d of [inbound, noReference]) {
    assert.equal(d.movements.size(), 0);
    assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 10);
    assert.equal(d.stocks.calls().saveMany, 0);
    assert.equal(d.reservations.get("RES-1").status, "active");
    assert.equal(d.reservations.get("RES-1").remainingQuantity.value, 4);
    assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 0, consume: 0 });
  }
});

test("a replay of a movement with an explicit reservation id returns alreadyRecorded", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [],
    undefined,
    [
      reservationOf("RES-1", 3, "active", {}, "SALE-9"),
      reservationOf("RES-2", 4, "active", {}, "SALE-9"),
    ],
  );
  const dto = saleDto({ reference: "SALE-9", quantity: 2, reservationId: "RES-2" });

  const first = await register(d, dto);
  const second = await register(d, dto);

  assert.equal(first.status, "recorded");
  assert.equal(second.status, "alreadyRecorded");
  assert.equal(second.movement.reservationId.value, "RES-2");
  assert.equal(d.reservations.get("RES-2").remainingQuantity.value, 2);
  assert.equal(d.reservations.get("RES-1").remainingQuantity.value, 3);
  assert.deepEqual(d.reservations.writes(), { insert: 0, updateStatus: 0, consume: 1 });
  assert.equal(d.reservations.calls().findActiveFor, 1);
});

test("a partial consumption alerts with the reserved remaining after the movement", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [minimum("ART-1", "WH-1", 8)],
    undefined,
    [reservationOf("RES-1", 5).consume(2)],
  );

  const result = await register(d, saleDto({ reference: "REF-RES-1", quantity: 2 }));

  assert.equal(result.status, "recorded");
  // Fisica 8, reservado restante 3 - 2 = 1, disponible 7: por debajo del minimo 8.
  assert.deepEqual(
    result.alerts.map((alert) => [alert.kind, alert.available.value]),
    [["belowMinimum", 7]],
  );
});

test("a transfer whose fifo allocation reaches the destination identity nets to zero", async () => {
  // El reparto del origen alcanza el lote y la ubicacion que el destino declara: las dos aplicaciones
  // tocan la misma identidad y la de entrada parte de la fila que dejo la de salida, no de la foto
  // original. Sin la composicion, la fila de entrada pisa a la de salida y la existencia se infla.
  const d = deps(
    [
      new Stock({
        articleId: "ART-1",
        warehouseId: "WH-1",
        lotId: "LOT-1",
        locationId: "LOC-1",
        quantity: 10,
      }),
    ],
    undefined,
    "required",
  );

  const result = await register(d, {
    ...enteringDto,
    reason: "adjustment",
    originWarehouseId: "WH-1",
    destinationWarehouseId: "WH-1",
    destinationLotId: "LOT-1",
    destinationLocationId: "LOC-1",
    quantity: 5,
  });

  assert.equal(result.status, "recorded");
  assert.equal(d.stocks.get("ART-1", "WH-1", "LOT-1", "LOC-1").quantity.value, 10);
  assert.deepEqual(d.lots.asked(), ["LOT-1"]);
});

test("the sink receives the below-minimum alert and the response still carries it", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [minimum("ART-1", "WH-1", 8)],
  );

  const result = await register(d, saleDto());

  assert.equal(result.status, "recorded");
  // Un solo empuje por registro, con la lista completa de lo que el hecho dejo.
  assert.equal(d.alerts.calls(), 1);
  const [pushed] = d.alerts.emitted()[0];
  assert.equal(pushed.kind, "belowMinimum");
  assert.equal(pushed.articleId.value, "ART-1");
  assert.equal(pushed.warehouseId.value, "WH-1");
  assert.equal(pushed.available.value, 6);
  assert.equal(pushed.minimum.value, 8);
  // S4: el sink es un empuje adicional, no un reemplazo. La respuesta dice lo mismo.
  assert.deepEqual(
    result.alerts.map((alert) => [alert.kind, alert.available.value, alert.minimum.value]),
    [["belowMinimum", 6, 8]],
  );
});

test("a pair left without stock alerts as out of stock even without a minimum", async () => {
  const d = deps([new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 4 })]);

  const result = await register(d, saleDto());

  assert.equal(result.status, "recorded");
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 0);
  // Sin minimo declarado no hay umbral, y el cero igual es un hecho.
  assert.deepEqual(
    d.alerts.flat().map((alert) => [alert.kind, alert.available.value, alert.minimum]),
    [["outOfStock", 0, null]],
  );
  assert.deepEqual(
    result.alerts.map((alert) => [alert.kind, alert.minimum]),
    [["outOfStock", null]],
  );
});

test("a pair left without stock and below its minimum alerts once, as out of stock", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 4 })],
    undefined,
    "none",
    [minimum("ART-1", "WH-1", 8)],
  );

  const result = await register(d, saleDto());

  assert.equal(result.status, "recorded");
  // El cero es el hecho mas fuerte: dos avisos del mismo par dirian lo mismo dos veces.
  assert.deepEqual(
    result.alerts.map((alert) => [alert.kind, alert.available.value, alert.minimum.value]),
    [["outOfStock", 0, 8]],
  );
  assert.equal(d.alerts.flat().length, 1);
});

test("an outbound movement without minimums still asks the stock once for the alert", async () => {
  const d = deps([new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })]);

  await register(d, saleDto());

  // La salida puede dejar el par en cero, asi que el aviso necesita el total del par despues de
  // escribir: una lectura de existencias mas, con la que ya hizo el registro.
  assert.deepEqual(d.stocks.calls(), {
    findMany: 0,
    findByArticle: 0,
    findByPairs: 2,
    saveMany: 1,
  });
});

test("an inbound movement never emits out of stock", async () => {
  // El par queda en disponible cero —la fisica no alcanza a las reservas— pero una entrada suma
  // existencia: no puede dejarlo sin stock, y sin minimos ni siquiera lee las reservas.
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [],
    undefined,
    [reservationOf("RES-1", 15)],
  );

  const result = await register(d, enteringDto);

  assert.equal(result.status, "recorded");
  assert.deepEqual(result.alerts, []);
  assert.equal(d.alerts.calls(), 0);
  assert.equal(d.reservations.calls().findActiveFor, 0);
});

test("the sink is called inside the unit of work", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [minimum("ART-1", "WH-1", 8)],
  );
  let calls = 0;
  const alerts = {
    emit: async () => {
      calls += 1;
      assert.equal(d.unitOfWork.depth(), 1, "the sink is pushed inside the transaction");
    },
  };

  await register({ ...d, alerts }, saleDto());

  assert.equal(calls, 1);
  assert.equal(d.movements.size(), 1);
});

test("a sink that fails rolls the movement back", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [minimum("ART-1", "WH-1", 8)],
  );
  const alerts = {
    emit: async () => {
      throw new Error("the alert sink is down");
    },
  };

  // El aviso y el hecho commitean juntos: un sink que falla revierte el registro entero y nada queda
  // a medias —el aviso no se pierde ni el hecho queda sin su aviso.
  await assert.rejects(register({ ...d, alerts }, saleDto()), /the alert sink is down/);

  assert.equal(d.movements.size(), 0);
  assert.equal(d.stocks.get("ART-1", "WH-1").quantity.value, 10);
});

test("an inbound that over-reserves below its minimum alerts belowMinimum, never outOfStock", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 10 })],
    undefined,
    "none",
    [minimum("ART-1", "WH-1", 8)],
    undefined,
    [reservationOf("RES-1", 20)],
  );

  const result = await register(d, enteringDto);

  // La entrada recibio y no puede dejar el par sin stock: su aviso es el umbral —con la disponible
  // en cero, porque las reservas activas ya comprometieron toda la fisica— y jamas el cero.
  assert.equal(result.status, "recorded");
  assert.equal(result.alerts.length, 1);
  assert.equal(result.alerts[0].kind, "belowMinimum");
  assert.equal(result.alerts[0].available.value, 0);
  assert.equal(result.alerts[0].minimum.value, 8);
});

test("a replay does not emit the alerts again", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 4 })],
    undefined,
    "none",
    [minimum("ART-1", "WH-1", 8)],
  );
  const alerts = createAlerts({ once: true });

  const first = await register({ ...d, alerts }, saleDto());
  const second = await register({ ...d, alerts }, saleDto());

  assert.equal(first.status, "recorded");
  assert.equal(second.status, "alreadyRecorded");
  // El read-back sale antes del camino de avisos: el sink se empuja una sola vez.
  assert.equal(alerts.calls(), 1);
  assert.equal(alerts.flat().length, 1);
});

test("a rejected movement emits nothing", async () => {
  const d = deps(
    [new Stock({ articleId: "ART-1", warehouseId: "WH-1", quantity: 3 })],
    undefined,
    "none",
    [minimum("ART-1", "WH-1", 8)],
  );

  await assert.rejects(register(d, saleDto({ quantity: 5 })), InsufficientAvailableStockError);

  assert.equal(d.alerts.calls(), 0);
  assert.equal(d.stocks.calls().saveMany, 0);
});
