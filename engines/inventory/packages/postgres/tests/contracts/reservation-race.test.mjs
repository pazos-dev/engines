import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  ArticleId,
  CompanyId,
  InsufficientAvailableStockError,
  MovementCommands,
  Reservation,
  ReservationCommands,
  ReservationId,
  Stock,
  WarehouseId,
} from "@pazos-dev/inventory-core";

import { InventoryDb, PgSession } from "../../dist/index.js";
import { TEST_APPLICATION_ROLE, createPool, resetDatabase } from "../support/database.mjs";
import { silentAlerts } from "../support/alerts.mjs";
import { seedWarehouse } from "../support/seed.mjs";

const pool = createPool();
const COMPANY = new CompanyId("reservation-race-contract");

after(async () => {
  await pool.end();
});

const occurredAt = new Date("2026-01-15T10:00:00.000Z");
const pair = { articleId: new ArticleId("ART-1"), warehouseId: new WarehouseId("WH-1") };
const lots = { company: COMPANY, describe: async () => null };

function engine() {
  return InventoryDb.fromSession(new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE));
}

function reservationDto(id, reference, quantity = 1) {
  return {
    id,
    articleId: "ART-1",
    warehouseId: "WH-1",
    lotId: null,
    locationId: null,
    quantity,
    reference,
    expiresAt: null,
  };
}

/** Guarda la unica unidad fisica del par para que dos reservas se disputen la ultima. */
async function seedOneUnit(storage) {
  await resetDatabase(pool);
  await seedWarehouse(pool, COMPANY, "WH-1", "Central");
  await storage.stocks.repository.saveMany([
    new Stock({
      articleId: "ART-1",
      warehouseId: "WH-1",
      lotId: null,
      locationId: null,
      quantity: 1,
      version: 1,
    }),
  ]);
}

/** Reserva sobre las dependencias reales del adaptador; cada llamada usa su propia sesion. */
function reserve(database, id, reference) {
  const deps = database.reservationDependencies(lots);

  return ReservationCommands.reserve(
    deps.unitOfWork,
    deps.stocks,
    deps.lots,
    deps.reservations,
    deps.writer,
    reservationDto(id, reference),
  );
}

test("two concurrent reservations of the last unit let exactly one succeed", async () => {
  await seedOneUnit(engine());
  const one = engine();
  const other = engine();

  const outcomes = await Promise.allSettled([
    reserve(one, "RSV-A", "SALE-1"),
    reserve(other, "RSV-B", "SALE-1"),
  ]);
  const fulfilled = outcomes.filter((outcome) => outcome.status === "fulfilled");
  const rejected = outcomes.filter((outcome) => outcome.status === "rejected");

  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.ok(rejected[0].reason instanceof InsufficientAvailableStockError);
  assert.equal(rejected[0].reason.available, 0);
  assert.equal(rejected[0].reason.requested, 1);

  const stored = await one.reservations.reader.findByReference("SALE-1");

  // La base guarda solo la reserva ganadora: la perdedora no dejo fila ni consumio la unidad dos veces.
  assert.equal(stored.length, 1);
  assert.equal(stored[0].id.value, fulfilled[0].value.id.value);
  assert.equal(stored[0].status, "active");
  assert.equal(stored[0].quantity.value, 1);
  assert.equal(stored[0].remainingQuantity.value, 1);
});

test("two concurrent reservations of the same id on the last unit both answer the stored one", async () => {
  await seedOneUnit(engine());
  const one = engine();
  const other = engine();

  const [first, second] = await Promise.all([
    reserve(one, "RSV-SAME", "SALE-1"),
    reserve(other, "RSV-SAME", "SALE-1"),
  ]);

  assert.deepEqual([first.id.value, second.id.value], ["RSV-SAME", "RSV-SAME"]);
  assert.deepEqual([first.status, second.status], ["active", "active"]);

  const stored = await one.reservations.reader.findByReference("SALE-1");
  assert.equal(stored.length, 1);
  assert.equal(stored[0].id.value, "RSV-SAME");
  assert.equal(stored[0].remainingQuantity.value, 1);
});

test("repeating a movement with a reservation consumes it only once", async () => {
  await resetDatabase(pool);
  await seedWarehouse(pool, COMPANY, "WH-1", "Central");
  const database = engine();

  await database.stocks.repository.saveMany([
    new Stock({
      articleId: "ART-1",
      warehouseId: "WH-1",
      lotId: null,
      locationId: null,
      quantity: 10,
      version: 1,
    }),
  ]);
  await database.reservations.writer.insert(new Reservation(reservationDto("RSV-1", "REF-1", 3)));

  const deps = database.movementDependencies(
    { company: COMPANY, describe: async () => ({ exists: true, lotPolicy: "none" }) },
    { company: COMPANY, describe: async () => null },
    silentAlerts(),
  );
  const movement = {
    id: "MOV-1",
    articleId: "ART-1",
    reason: "sale",
    originWarehouseId: "WH-1",
    destinationWarehouseId: null,
    quantity: 2,
    occurredAt,
    reference: "REF-1",
  };

  const first = await MovementCommands.register(deps, movement);
  const second = await MovementCommands.register(deps, movement);

  assert.equal(first.status, "recorded");
  assert.equal(second.status, "alreadyRecorded");

  const reservation = await database.reservations.reader.findById(new ReservationId("RSV-1"));
  const stored = await database.stocks.reader.findByPairs([pair]);

  assert.ok(reservation !== null);
  assert.equal(reservation.status, "active");
  assert.equal(reservation.remainingQuantity.value, 1);
  assert.equal(stored[0]?.quantity.value, 8);
});
