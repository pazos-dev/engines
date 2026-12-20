import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import {
  ArticleId,
  CompanyId,
  MovementCommands,
  ReservationCommands,
  ReservationId,
  Stock,
  WarehouseId,
} from "@pazos-dev/inventory-core";

import { InventoryDb, PgSession } from "../dist/index.js";
import { TEST_APPLICATION_ROLE, createPool, resetDatabase } from "./support/database.mjs";
import { silentAlerts } from "./support/alerts.mjs";
import { seedWarehouse } from "./support/seed.mjs";

const pool = createPool();
const COMPANY = new CompanyId("shared-transaction-billing");
const REFERENCE = "INV-1001";
const OCCURRED_AT = new Date("2026-01-15T10:00:00.000Z");
const PAIR = { articleId: new ArticleId("ART-1"), warehouseId: new WarehouseId("WH-1") };

// Catalogos y sink funcionales: el flujo de facturacion los aporta como puertos de otros modulos.
const articles = {
  company: COMPANY,
  describe: async () => ({ exists: true, lotPolicy: "none" }),
};
const lots = { company: COMPANY, describe: async () => null };
const alerts = silentAlerts();

before(async () => {
  await resetDatabase(pool);
  // Tabla del llamador para la marca de emision: el flujo simula a Billing escribiendo en la misma
  // unidad de trabajo sin tocar el esquema del motor.
  await pool.query(
    "create table if not exists billing_emission (" +
      "company_id text not null, invoice_id text not null, primary key (company_id, invoice_id))",
  );
});

after(async () => {
  await pool.query("drop table if exists billing_emission");
  await pool.end();
});

async function seedScenario() {
  await resetDatabase(pool);
  await pool.query("delete from billing_emission");
  await seedWarehouse(pool, COMPANY, "WH-1", "Central");
  const database = InventoryDb.fromSession(new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE));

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
}

function reservationDto(id, quantity) {
  return {
    id,
    articleId: "ART-1",
    warehouseId: "WH-1",
    lotId: null,
    locationId: null,
    quantity,
    reference: REFERENCE,
    expiresAt: null,
  };
}

function saleDto(id, quantity) {
  return {
    id,
    articleId: "ART-1",
    reason: "sale",
    originWarehouseId: "WH-1",
    destinationWarehouseId: null,
    quantity,
    occurredAt: OCCURRED_AT,
    reference: REFERENCE,
  };
}

/** Dos fachadas sobre la misma sesion, como Billing e Inventory en la misma unidad de trabajo. */
function facades(session) {
  return {
    billing: InventoryDb.fromSession(session),
    reservation: InventoryDb.fromSession(session).reservationDependencies(lots),
    movement: InventoryDb.fromSession(session).movementDependencies(articles, lots, alerts),
  };
}

function reserve(deps, id, quantity) {
  return ReservationCommands.reserve(
    deps.unitOfWork,
    deps.stocks,
    deps.lots,
    deps.reservations,
    deps.writer,
    reservationDto(id, quantity),
  );
}

function writeEmissionMarker(billing, invoiceId) {
  return billing.session.query(
    "insert into billing_emission (company_id, invoice_id) values ($1, $2) " +
      "on conflict (company_id, invoice_id) do nothing",
    [COMPANY.value, invoiceId],
  );
}

/**
 * La confirmacion del flujo de emision. Una reserva ya consumida es una emision ya confirmada:
 * `ReservationCommands.confirm` rechaza el estado terminal por diseno (Q1), asi que el reintento
 * del anfitrion la da por confirmada en vez de intentar moverla otra vez.
 */
async function confirmEmission(deps, id) {
  const stored = await deps.reservations.findById(new ReservationId(id));

  if (stored !== null && stored.status === "consumed") {
    return true;
  }

  return ReservationCommands.confirm(deps.unitOfWork, deps.reservations, deps.writer, id);
}

test("billing emission and stock consumption commit in one shared transaction", async () => {
  await seedScenario();
  const session = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);
  const { billing, reservation, movement } = facades(session);

  const registration = await billing.session.transaction(undefined, async () => {
    const reserved = await reserve(reservation, "RSV-1", 4);
    assert.equal(reserved.status, "active");
    assert.equal(
      await ReservationCommands.confirm(
        reservation.unitOfWork,
        reservation.reservations,
        reservation.writer,
        "RSV-1",
      ),
      true,
    );
    await writeEmissionMarker(billing, REFERENCE);

    return MovementCommands.register(movement, saleDto("MOV-1", 4));
  });

  assert.equal(registration.status, "recorded");

  const readBack = InventoryDb.fromSession(session);
  const storedReservation = await readBack.reservations.reader.findById(new ReservationId("RSV-1"));

  assert.ok(storedReservation !== null);
  assert.equal(storedReservation.status, "consumed");
  assert.equal(storedReservation.remainingQuantity.value, 0);
  assert.equal((await readBack.stocks.reader.findByPairs([PAIR]))[0]?.quantity.value, 6);

  const movements = await readBack.movements.reader.findByReference(REFERENCE);
  assert.equal(movements.length, 1);
  assert.equal(movements[0]?.id.value, "MOV-1");

  const { rows } = await pool.query(
    "select invoice_id from billing_emission where company_id = $1",
    [COMPANY.value],
  );
  assert.deepEqual(rows, [{ invoice_id: REFERENCE }]);
});

test("a failed emission rolls back the reservation, marker, movement and stock together", async () => {
  await seedScenario();
  const session = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);
  const { billing, reservation, movement } = facades(session);

  await assert.rejects(
    () =>
      billing.session.transaction(undefined, async () => {
        await reserve(reservation, "RSV-1", 4);
        await ReservationCommands.confirm(
          reservation.unitOfWork,
          reservation.reservations,
          reservation.writer,
          "RSV-1",
        );
        await writeEmissionMarker(billing, REFERENCE);
        await MovementCommands.register(movement, saleDto("MOV-1", 4));
        throw new Error("the emission failed");
      }),
    /the emission failed/,
  );

  const readBack = InventoryDb.fromSession(session);
  assert.equal(await readBack.reservations.reader.findById(new ReservationId("RSV-1")), null);
  assert.deepEqual(await readBack.reservations.reader.findByReference(REFERENCE), []);
  assert.deepEqual(await readBack.movements.reader.findByReference(REFERENCE), []);
  assert.equal((await readBack.stocks.reader.findByPairs([PAIR]))[0]?.quantity.value, 10);

  const { rows } = await pool.query("select invoice_id from billing_emission");
  assert.deepEqual(rows, []);
});

test("replaying a committed billing flow reads back the reservation and records no second movement", async () => {
  await seedScenario();
  const session = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);
  const { billing, reservation, movement } = facades(session);

  const first = await billing.session.transaction(undefined, async () => {
    await reserve(reservation, "RSV-1", 4);
    await ReservationCommands.confirm(
      reservation.unitOfWork,
      reservation.reservations,
      reservation.writer,
      "RSV-1",
    );
    await writeEmissionMarker(billing, REFERENCE);
    return MovementCommands.register(movement, saleDto("MOV-1", 4));
  });
  assert.equal(first.status, "recorded");

  const retried = await billing.session.transaction(undefined, async () => {
    const reserved = await reserve(reservation, "RSV-1", 4);
    const confirmed = await confirmEmission(reservation, "RSV-1");
    await writeEmissionMarker(billing, REFERENCE);
    const registration = await MovementCommands.register(movement, saleDto("MOV-1", 4));

    return { reserved, confirmed, registration };
  });

  assert.equal(retried.reserved.id.value, "RSV-1");
  assert.equal(retried.reserved.status, "consumed");
  assert.equal(retried.reserved.remainingQuantity.value, 0);
  assert.equal(retried.confirmed, true);
  assert.equal(retried.registration.status, "alreadyRecorded");
  assert.equal(retried.registration.movement.id.value, "MOV-1");

  const readBack = InventoryDb.fromSession(session);
  const storedReservation = await readBack.reservations.reader.findById(new ReservationId("RSV-1"));
  assert.equal(storedReservation?.status, "consumed");
  assert.equal(storedReservation?.remainingQuantity.value, 0);
  assert.equal((await readBack.movements.reader.findByReference(REFERENCE)).length, 1);
  assert.equal((await readBack.stocks.reader.findByPairs([PAIR]))[0]?.quantity.value, 6);

  const { rows } = await pool.query("select invoice_id from billing_emission");
  assert.deepEqual(rows, [{ invoice_id: REFERENCE }]);
});

test("a partial delivery in a shared transaction leaves the confirmed reservation open", async () => {
  await seedScenario();
  const session = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);
  const { billing, reservation, movement } = facades(session);

  const registration = await billing.session.transaction(undefined, async () => {
    await reserve(reservation, "RSV-PARTIAL", 5);
    await ReservationCommands.confirm(
      reservation.unitOfWork,
      reservation.reservations,
      reservation.writer,
      "RSV-PARTIAL",
    );
    await writeEmissionMarker(billing, REFERENCE);
    return MovementCommands.register(movement, saleDto("MOV-PARTIAL", 2));
  });

  assert.equal(registration.status, "recorded");

  const readBack = InventoryDb.fromSession(session);
  const stored = await readBack.reservations.reader.findById(new ReservationId("RSV-PARTIAL"));
  assert.ok(stored !== null);
  assert.equal(stored.status, "confirmed");
  assert.equal(stored.quantity.value, 5);
  assert.equal(stored.remainingQuantity.value, 3);
  assert.equal((await readBack.stocks.reader.findByPairs([PAIR]))[0]?.quantity.value, 8);
});
