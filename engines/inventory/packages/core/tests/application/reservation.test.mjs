import assert from "node:assert/strict";
import test from "node:test";

import {
  ApplicationError,
  ArticleId,
  ArticleIdError,
  InsufficientAvailableStockError,
  Reservation,
  ReservationCommands,
  ReservationError,
  ReservationQueries,
  Stock,
  WarehouseId,
  WarehouseError,
} from "../../dist/index.js";

const article = "ART-1";
const first = "WH-1";

function stockOf(lotId, quantity) {
  return new Stock({ articleId: article, warehouseId: first, lotId, locationId: null, quantity });
}

function reservationDto(id, reference, quantity = 1) {
  return {
    id,
    articleId: article,
    warehouseId: first,
    lotId: null,
    locationId: null,
    quantity,
    reference,
    expiresAt: null,
  };
}

function reservationOf(id, reference, quantity = 1, status = "active") {
  const reservation = new Reservation(reservationDto(id, reference, quantity));

  return status === "active" ? reservation : reservation.withStatus(status);
}

/** Reserva con vencimiento, para los casos del barrido: el instante lo aporta el caso. */
function expiringReservationOf(id, reference, expiresAt, status = "active") {
  const reservation = new Reservation({
    ...reservationDto(id, reference),
    expiresAt,
  });

  return status === "active" ? reservation : reservation.withStatus(status);
}

/** Doble del lector de existencias: solo responde por pares y cuenta cada lectura. */
function createStockReader(initial = []) {
  const stocks = [...initial];
  const calls = { findByPairs: 0 };

  return {
    reader: {
      findByPairs: async (pairs) => {
        calls.findByPairs += 1;
        return stocks.filter((stock) =>
          pairs.some(
            (pair) =>
              stock.articleId.value === pair.articleId.value &&
              stock.warehouseId.value === pair.warehouseId.value,
          ),
        );
      },
      existsInWarehouse: async (warehouseId) =>
        stocks.some((stock) => stock.warehouseId.value === warehouseId.value),
    },
    calls,
  };
}

/**
 * Doble del maestro de lotes: devuelve los hechos sembrados y `null` para el lote que no conoce.
 *
 * Guarda cada consulta porque lo que hay que medir es cuantas veces se pregunta: una reserva sin lote
 * no consulta el maestro, y un reintento resuelto por read-back tampoco vuelve a preguntar.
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

/**
 * Doble de la unidad de trabajo: corre el trabajo y lleva la profundidad a la vista.
 *
 * Lo que mide el alta es que todo corra adentro y no que exista una transaccion: la profundidad es la
 * unica forma de verlo desde el puerto, porque el adaptador real no la expone.
 */
function createUnitOfWork() {
  const calls = { run: 0 };
  let depth = 0;

  return {
    unitOfWork: {
      run: async (work) => {
        calls.run += 1;
        depth += 1;

        try {
          return await work();
        } finally {
          depth -= 1;
        }
      },
    },
    depth: () => depth,
    calls,
  };
}

/**
 * La unidad de trabajo de los casos que no miden la profundidad: el alta la abre igual, y aca solo
 * tiene que correr el trabajo y devolver lo que devuelve.
 */
const unitOfWork = { run: async (work) => work() };

/** Los hechos que el maestro de lotes devuelve: de que articulo es, donde nacio y si esta cerrado. */
function lotFacts(id, { articleId: owner = article, warehouseId = first, closedAt = null } = {}) {
  return {
    lotId: id,
    articleId: new ArticleId(owner),
    warehouseId: new WarehouseId(warehouseId),
    closedAt,
  };
}

/**
 * Doble en memoria del lector y del escritor de reservas: comparten el mapa, asi lo que guarda un
 * comando lo lee la consulta. La reserva es inmutable, asi que cambiarle el estado es guardar la
 * instancia nueva que devuelve `withStatus`.
 */
function createReservationStore(initial = []) {
  const reservations = new Map(initial.map((reservation) => [reservation.id.value, reservation]));
  const calls = {
    findById: 0,
    findActiveFor: 0,
    findByReference: 0,
    insert: 0,
    updateStatus: 0,
    expireDue: 0,
  };

  const reader = {
    findById: async (id) => {
      calls.findById += 1;
      return reservations.get(id.value) ?? null;
    },
    findActiveFor: async (pairs) => {
      calls.findActiveFor += 1;
      return [...reservations.values()].filter(
        (reservation) =>
          reservation.status === "active" &&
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
    // Las vencidas que el barrido marca: activas y con la fecha ya cumplida. No entra en `calls`
    // para no mover las cuentas de los casos que ya comparan el objeto entero.
    findSweepable: async (now) =>
      [...reservations.values()].filter(
        (reservation) => reservation.status === "active" && reservation.isExpiredAt(now),
      ),
  };

  const writer = {
    insert: async (reservation) => {
      calls.insert += 1;
      const stored = reservations.get(reservation.id.value);
      if (stored !== undefined) {
        return { status: "idTaken", reservation: stored };
      }

      reservations.set(reservation.id.value, reservation);
      return { status: "inserted" };
    },
    updateStatus: async (id, status) => {
      calls.updateStatus += 1;
      const stored = reservations.get(id.value);
      if (stored === undefined) {
        return false;
      }

      reservations.set(id.value, stored.withStatus(status));
      return true;
    },
    expireDue: async (now) => {
      calls.expireDue += 1;
      const swept = [];

      // La condicion vive aca y no en una lectura previa: una reserva que otra transicion movio en
      // el medio queda intocada, que es lo que el barrido le debe a su estado terminal.
      for (const [id, stored] of reservations) {
        if (
          stored.status === "active" &&
          stored.expiresAt !== null &&
          stored.expiresAt.getTime() <= now.getTime()
        ) {
          reservations.set(id, stored.withStatus("expired"));
          swept.push(stored.id);
        }
      }

      return swept;
    },
  };

  return {
    reader,
    writer,
    calls,
    size: () => reservations.size,
  };
}

/** Puertos que fallan si los tocan: la identidad se valida antes de pedirle algo al adaptador. */
function createForbiddenPorts() {
  const refuse = () => {
    throw new Error("the port must not be asked with an invalid identity");
  };

  return {
    unitOfWork: { run: refuse },
    stocks: { findByPairs: refuse },
    lots: { describe: refuse },
    reader: { findById: refuse, findActiveFor: refuse, findByReference: refuse },
    writer: { insert: refuse, updateStatus: refuse },
  };
}

test("reserving inserts the reservation and returns it", async () => {
  const stocks = createStockReader([stockOf(null, 5)]);
  const store = createReservationStore();

  const reserved = await ReservationCommands.reserve(
    unitOfWork,
    stocks.reader,
    createLotCatalog(),
    store.reader,
    store.writer,
    {
      ...reservationDto(" RSV-1 ", "  SALE-9  ", 3),
    },
  );

  assert.ok(reserved instanceof Reservation);
  assert.equal(reserved.id.value, "RSV-1");
  assert.equal(reserved.status, "active");
  assert.equal(reserved.reference, "SALE-9");
  assert.deepEqual(stocks.calls, { findByPairs: 1 });
  // El alta consulta el id antes de medir la disponible: es lo que hace idempotente al reintento.
  assert.deepEqual(store.calls, {
    findById: 1,
    findActiveFor: 1,
    findByReference: 0,
    insert: 1,
    updateStatus: 0,
    expireDue: 0,
  });

  const found = await ReservationQueries.get(store.reader, "RSV-1");

  assert.ok(found instanceof Reservation);
  assert.equal(found.quantity.value, 3);
});

test("reserving counts every active reservation of the pair, whatever its reference", async () => {
  const stocks = createStockReader([stockOf("LOT-1", 5), stockOf("LOT-2", 7)]);
  const store = createReservationStore([
    reservationOf("RSV-A", "SALE-1", 3),
    reservationOf("RSV-B", "SALE-2", 4),
    reservationOf("RSV-C", "SALE-3", 50, "released"),
    reservationOf("RSV-D", "SALE-4", 50, "consumed"),
  ]);

  // La existencia fisica es la suma de los lotes del par: 12. Las dos reservas activas suman 7, y
  // las liberadas y consumidas no cuentan, asi que la disponible es 5.
  await assert.rejects(
    () =>
      ReservationCommands.reserve(
        unitOfWork,
        stocks.reader,
        createLotCatalog(),
        store.reader,
        store.writer,
        {
          ...reservationDto("RSV-NEW", "SALE-9", 6),
        },
      ),
    (error) =>
      error instanceof InsufficientAvailableStockError &&
      error instanceof ApplicationError &&
      error instanceof ReservationError === false &&
      error.name === "InsufficientAvailableStockError" &&
      error.available === 5 &&
      error.requested === 6 &&
      error.pair.articleId.value === article &&
      error.pair.warehouseId.value === first,
  );
  assert.equal(store.size(), 4);
  assert.equal(store.calls.insert, 0);
});

test("reserving exactly the available quantity is allowed", async () => {
  const stocks = createStockReader([stockOf("LOT-1", 5), stockOf("LOT-2", 7)]);
  const store = createReservationStore([reservationOf("RSV-A", "SALE-1", 3)]);

  const reserved = await ReservationCommands.reserve(
    unitOfWork,
    stocks.reader,
    createLotCatalog(),
    store.reader,
    store.writer,
    {
      ...reservationDto("RSV-NEW", "SALE-9", 9),
    },
  );

  assert.equal(reserved.quantity.value, 9);
  assert.equal(store.size(), 2);
});

test("reserving a pair with no stock answers nothing available", async () => {
  const stocks = createStockReader();
  const store = createReservationStore();

  await assert.rejects(
    () =>
      ReservationCommands.reserve(
        unitOfWork,
        stocks.reader,
        createLotCatalog(),
        store.reader,
        store.writer,
        {
          ...reservationDto("RSV-NEW", "SALE-9", 1),
        },
      ),
    (error) => error instanceof InsufficientAvailableStockError && error.available === 0,
  );
  assert.equal(store.calls.insert, 0);
});

test("a reservation that names an unknown lot is rejected without writing anything", async () => {
  const stocks = createStockReader([stockOf(null, 5)]);
  const store = createReservationStore();
  const lots = createLotCatalog();

  await assert.rejects(
    () =>
      ReservationCommands.reserve(unitOfWork, stocks.reader, lots, store.reader, store.writer, {
        ...reservationDto("RSV-NEW", "SALE-9", 1),
        lotId: "LOT-9",
      }),
    (error) =>
      error instanceof ReservationError &&
      error.name === "UnknownReservationLotError" &&
      error.message === "the reservation lot LOT-9 is not in the lot catalog",
  );

  // Nada escrito y ninguna lectura de existencias: el lote se valida antes de medir la disponible.
  assert.equal(store.size(), 0);
  assert.deepEqual(stocks.calls, { findByPairs: 0 });
  assert.deepEqual(lots.asked(), ["LOT-9"]);
});

test("a reservation that names the lot of another article is rejected", async () => {
  const stocks = createStockReader([stockOf(null, 5)]);
  const store = createReservationStore();
  const lots = createLotCatalog([lotFacts("LOT-2", { articleId: "ART-2" })]);

  await assert.rejects(
    () =>
      ReservationCommands.reserve(unitOfWork, stocks.reader, lots, store.reader, store.writer, {
        ...reservationDto("RSV-NEW", "SALE-9", 1),
        lotId: "LOT-2",
      }),
    (error) =>
      error instanceof ReservationError &&
      error.name === "ReservationLotArticleMismatchError" &&
      error.message === "the reservation lot LOT-2 belongs to article ART-2, not to article ART-1",
  );

  assert.equal(store.size(), 0);
  assert.deepEqual(stocks.calls, { findByPairs: 0 });
});

test("a closed lot rejects any reservation that names it", async () => {
  const stocks = createStockReader([stockOf("LOT-1", 10)]);
  const store = createReservationStore();
  const lots = createLotCatalog([
    lotFacts("LOT-1", { closedAt: new Date("2026-01-10T00:00:00.000Z") }),
  ]);

  await assert.rejects(
    () =>
      ReservationCommands.reserve(unitOfWork, stocks.reader, lots, store.reader, store.writer, {
        ...reservationDto("RSV-NEW", "SALE-9", 1),
        lotId: "LOT-1",
      }),
    (error) =>
      error instanceof ReservationError &&
      error.name === "ReservationLotClosedError" &&
      error.message === "the reservation lot LOT-1 is closed and accepts no new reservations",
  );

  assert.equal(store.size(), 0);
  assert.deepEqual(stocks.calls, { findByPairs: 0 });
});

test("a reservation accepts a lot born in another warehouse", async () => {
  const stocks = createStockReader([stockOf("LOT-1", 10)]);
  const store = createReservationStore();
  // La reserva es del par articulo + almacen: el lote pudo llegar por traslado, asi que su almacen
  // de nacimiento no dice nada sobre este alta.
  const lots = createLotCatalog([lotFacts("LOT-1", { warehouseId: "WH-2" })]);

  const reserved = await ReservationCommands.reserve(
    unitOfWork,
    stocks.reader,
    lots,
    store.reader,
    store.writer,
    { ...reservationDto("RSV-NEW", "SALE-9", 1), lotId: "LOT-1" },
  );

  assert.equal(reserved.lotId.value, "LOT-1");
  assert.equal(reserved.warehouseId.value, first);
  assert.deepEqual(lots.asked(), ["LOT-1"]);
});

/** El catalogo responde una sola vez y despues falla: un reintento que revalidara el lote se caeria. */
function createOneShotLotCatalog() {
  const asked = [];

  return {
    describe: async (lotId) => {
      if (asked.length > 0) {
        throw new Error("a replay must not consult the lot catalog");
      }

      asked.push(lotId.value);

      return {
        articleId: new ArticleId(article),
        warehouseId: new WarehouseId(first),
        closedAt: null,
      };
    },
    asked: () => asked,
  };
}

test("the lot is described inside the unit of work", async () => {
  const stocks = createStockReader([stockOf("LOT-1", 10)]);
  const store = createReservationStore();
  const transaction = createUnitOfWork();
  const describedAt = [];
  const insertedAt = [];
  // El maestro responde adentro de la transaccion: un lote puede cerrarse entre la validacion y la
  // escritura, y el alta entera tiene que ser el mismo instante.
  const lots = {
    describe: async () => {
      describedAt.push(transaction.depth());

      return {
        articleId: new ArticleId(article),
        warehouseId: new WarehouseId(first),
        closedAt: null,
      };
    },
  };
  const writer = {
    insert: async (reservation) => {
      insertedAt.push(transaction.depth());

      return store.writer.insert(reservation);
    },
  };

  const reserved = await ReservationCommands.reserve(
    transaction.unitOfWork,
    stocks.reader,
    lots,
    store.reader,
    writer,
    { ...reservationDto("RSV-1", "SALE-9", 1), lotId: "LOT-1" },
  );

  assert.equal(reserved.lotId.value, "LOT-1");
  assert.deepEqual(describedAt, [1], "the lot is described inside the unit of work");
  assert.deepEqual(insertedAt, [1], "the reservation is written inside the unit of work");
  // La unidad de trabajo se abre una sola vez y queda cerrada: el alta no anida transacciones.
  assert.equal(transaction.calls.run, 1);
  assert.equal(transaction.depth(), 0);
});

test("repeating a reservation with a lot resolves by read-back without asking the catalog again", async () => {
  const stocks = createStockReader([stockOf("LOT-1", 2)]);
  const store = createReservationStore();
  const lots = createOneShotLotCatalog();
  const dto = { ...reservationDto("RSV-1", "SALE-9", 2), lotId: "LOT-1" };

  const saved = await ReservationCommands.reserve(
    unitOfWork,
    stocks.reader,
    lots,
    store.reader,
    store.writer,
    dto,
  );
  const repeated = await ReservationCommands.reserve(
    unitOfWork,
    stocks.reader,
    lots,
    store.reader,
    store.writer,
    dto,
  );

  assert.equal(saved.lotId.value, "LOT-1");
  assert.equal(repeated.id.value, saved.id.value);
  assert.deepEqual(lots.asked(), ["LOT-1"]);
  assert.equal(store.size(), 1);
  assert.equal(store.calls.insert, 1);
});

test("a reservation without a lot never asks the lot catalog", async () => {
  const stocks = createStockReader([stockOf(null, 5)]);
  const store = createReservationStore();
  const lots = createLotCatalog();

  const reserved = await ReservationCommands.reserve(
    unitOfWork,
    stocks.reader,
    lots,
    store.reader,
    store.writer,
    reservationDto("RSV-1", "SALE-9", 5),
  );

  assert.equal(reserved.lotId, null);
  assert.deepEqual(lots.asked(), []);
});

test("reserving an invalid identity fails before any port is asked", async () => {
  const ports = createForbiddenPorts();

  await assert.rejects(
    () =>
      ReservationCommands.reserve(
        ports.unitOfWork,
        ports.stocks,
        ports.lots,
        ports.reader,
        ports.writer,
        {
          ...reservationDto("RSV-NEW", "SALE-9", 1),
          articleId: "   ",
        },
      ),
    (error) => error instanceof ArticleIdError && error.name === "InvalidArticleIdError",
  );
  await assert.rejects(
    () =>
      ReservationCommands.reserve(
        ports.unitOfWork,
        ports.stocks,
        ports.lots,
        ports.reader,
        ports.writer,
        {
          ...reservationDto("RSV-NEW", "SALE-9", 1),
          warehouseId: "",
        },
      ),
    (error) => error instanceof WarehouseError && error.name === "InvalidWarehouseIdError",
  );
  await assert.rejects(
    () =>
      ReservationCommands.reserve(
        ports.unitOfWork,
        ports.stocks,
        ports.lots,
        ports.reader,
        ports.writer,
        {
          ...reservationDto("  ", "SALE-9", 1),
        },
      ),
    (error) => error instanceof ReservationError && error.name === "InvalidReservationIdError",
  );
  await assert.rejects(
    () =>
      ReservationCommands.reserve(
        ports.unitOfWork,
        ports.stocks,
        ports.lots,
        ports.reader,
        ports.writer,
        {
          ...reservationDto("RSV-NEW", "SALE-9", 0),
        },
      ),
    (error) =>
      error instanceof ReservationError && error.name === "InvalidReservationQuantityError",
  );
});

test("releasing an active reservation moves it to released", async () => {
  const store = createReservationStore([reservationOf("RSV-1", "SALE-9", 3)]);

  const released = await ReservationCommands.release(store.reader, store.writer, "RSV-1");

  assert.equal(released, true);
  const found = await ReservationQueries.get(store.reader, "RSV-1");

  assert.ok(found instanceof Reservation);
  assert.equal(found.status, "released");
  assert.deepEqual(store.calls, {
    findById: 2,
    findActiveFor: 0,
    findByReference: 0,
    insert: 0,
    updateStatus: 1,
    expireDue: 0,
  });
});

test("consuming an active reservation moves it to consumed", async () => {
  const store = createReservationStore([reservationOf("RSV-1", "SALE-9", 3)]);

  const consumed = await ReservationCommands.consume(store.reader, store.writer, "RSV-1");

  assert.equal(consumed, true);
  const found = await ReservationQueries.get(store.reader, "RSV-1");

  assert.equal(found.status, "consumed");
});

test("moving a reservation away from a status it already left fails without writing", async () => {
  const store = createReservationStore([reservationOf("RSV-1", "SALE-9", 3, "released")]);

  // Repetir el estado pedido es exito; consumir una liberada es una transicion invalida.
  assert.equal(await ReservationCommands.release(store.reader, store.writer, "RSV-1"), true);
  await assert.rejects(
    () => ReservationCommands.consume(store.reader, store.writer, "RSV-1"),
    (error) =>
      error instanceof ReservationError && error.name === "InvalidReservationTransitionError",
  );
  assert.equal(store.calls.updateStatus, 0);
  assert.equal((await ReservationQueries.get(store.reader, "RSV-1")).status, "released");
});

test("releasing or consuming an unknown reservation answers false", async () => {
  const store = createReservationStore();

  assert.equal(await ReservationCommands.release(store.reader, store.writer, "RSV-404"), false);
  assert.equal(await ReservationCommands.consume(store.reader, store.writer, "RSV-404"), false);
  assert.equal(store.calls.updateStatus, 0);
});

test("listing by reference returns every reservation of that reference", async () => {
  const store = createReservationStore([
    reservationOf("RSV-1", "SALE-9", 1),
    reservationOf("RSV-2", "SALE-9", 2, "released"),
    reservationOf("RSV-3", "SALE-9", 3, "consumed"),
    reservationOf("RSV-4", "SALE-8", 4),
  ]);

  const found = await ReservationQueries.listByReference(store.reader, "  SALE-9  ");

  assert.deepEqual(found.map((reservation) => reservation.id.value).toSorted(), [
    "RSV-1",
    "RSV-2",
    "RSV-3",
  ]);
  assert.deepEqual(store.calls, {
    findById: 0,
    findActiveFor: 0,
    findByReference: 1,
    insert: 0,
    updateStatus: 0,
    expireDue: 0,
  });
});

test("listing by a blank reference fails before the port is asked", async () => {
  const store = createReservationStore();

  await assert.rejects(
    () => ReservationQueries.listByReference(store.reader, "   "),
    (error) =>
      error instanceof ReservationError && error.name === "InvalidReservationReferenceError",
  );
  assert.equal(store.calls.findByReference, 0);
});

test("repeating a reservation answers the stored one even when the available no longer covers it", async () => {
  const stocks = createStockReader([stockOf(null, 5)]);
  const store = createReservationStore([]);
  const dto = {
    id: "RSV-1",
    articleId: "ART-1",
    warehouseId: "WH-1",
    quantity: 5,
    reference: "SALE-9",
  };

  const prior = await ReservationCommands.reserve(
    unitOfWork,
    stocks.reader,
    createLotCatalog(),
    store.reader,
    store.writer,
    dto,
  );
  // El reintento llega cuando la primera reserva ya comprometio toda la existencia.
  const second = await ReservationCommands.reserve(
    unitOfWork,
    stocks.reader,
    createLotCatalog(),
    store.reader,
    store.writer,
    dto,
  );

  assert.equal(second.id.value, prior.id.value);
  assert.equal(second.status, "active");
  assert.deepEqual(store.calls, {
    findById: 2,
    findActiveFor: 1,
    findByReference: 0,
    insert: 1,
    updateStatus: 0,
    expireDue: 0,
  });
});

test("consuming or releasing twice answers true both times", async () => {
  const store = createReservationStore([reservationOf("RSV-1", "SALE-9", 3)]);

  assert.equal(await ReservationCommands.consume(store.reader, store.writer, "RSV-1"), true);
  assert.equal(await ReservationCommands.consume(store.reader, store.writer, "RSV-1"), true);
  await assert.rejects(
    () => ReservationCommands.release(store.reader, store.writer, "RSV-1"),
    (error) =>
      error instanceof ReservationError && error.name === "InvalidReservationTransitionError",
  );
  assert.equal((await ReservationQueries.get(store.reader, "RSV-1")).status, "consumed");
  // El segundo consume no vuelve a escribir: ya estaba en el estado pedido.
  assert.equal(store.calls.updateStatus, 1);
});

const NOW = new Date("2026-03-01T12:00:00.000Z");

test("the sweep expires the due reservations and leaves the rest alone", async () => {
  const store = createReservationStore([
    expiringReservationOf("RSV-DUE", "SALE-1", new Date("2026-03-01T11:59:59.000Z")),
    expiringReservationOf("RSV-NOT-YET", "SALE-2", new Date("2026-03-01T12:00:01.000Z")),
    expiringReservationOf(
      "RSV-CONSUMED",
      "SALE-3",
      new Date("2026-03-01T10:00:00.000Z"),
      "consumed",
    ),
    reservationOf("RSV-NO-EXPIRY", "SALE-4"),
  ]);

  const swept = await ReservationCommands.sweepExpired(store.writer, NOW);

  assert.equal(swept.length, 1);
  assert.equal(swept[0].value, "RSV-DUE");
  assert.equal((await ReservationQueries.get(store.reader, "RSV-DUE")).status, "expired");
  assert.equal((await ReservationQueries.get(store.reader, "RSV-NOT-YET")).status, "active");
  assert.equal((await ReservationQueries.get(store.reader, "RSV-CONSUMED")).status, "consumed");
  assert.equal((await ReservationQueries.get(store.reader, "RSV-NO-EXPIRY")).status, "active");
  // El barrido es una sola escritura condicional: no hay lectura previa que contar.
  assert.equal(store.calls.expireDue, 1);
});

test("the sweep at the exact expiry expires the reservation: the expiry is the limit", async () => {
  const store = createReservationStore([expiringReservationOf("RSV-DUE", "SALE-1", NOW)]);

  assert.equal((await ReservationCommands.sweepExpired(store.writer, NOW)).length, 1);
  assert.equal((await ReservationQueries.get(store.reader, "RSV-DUE")).status, "expired");
});

test("sweeping twice answers nothing the second time", async () => {
  const store = createReservationStore([
    expiringReservationOf("RSV-DUE", "SALE-1", new Date("2026-02-01T00:00:00.000Z")),
  ]);

  const firstSweep = await ReservationCommands.sweepExpired(store.writer, NOW);
  const second = await ReservationCommands.sweepExpired(store.writer, NOW);

  assert.equal(firstSweep.length, 1);
  assert.deepEqual(second, []);
  assert.equal((await ReservationQueries.get(store.reader, "RSV-DUE")).status, "expired");
});
