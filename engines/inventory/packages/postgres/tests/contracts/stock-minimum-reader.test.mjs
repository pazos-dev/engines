import { equal } from "node:assert/strict";
import test, { after } from "node:test";

import { ArticleId, CompanyId, StockMinimum, WarehouseId } from "@pazos-dev/inventory-core";
import { stockMinimumReaderContract } from "@pazos-dev/inventory-core/contracts";

import { PgSession } from "../../dist/index.js";
import { PgStockMinimumReader, PgStockMinimumWriter } from "../../dist/index.js";
import { TEST_APPLICATION_ROLE, createPool, resetDatabase } from "../support/database.mjs";
import { seedWarehouse } from "../support/seed.mjs";

const pool = createPool();
const COMPANY = new CompanyId("stock-minimum-reader-contract");
const session = new PgSession(pool, COMPANY, TEST_APPLICATION_ROLE);
const writer = new PgStockMinimumWriter(session);

after(async () => {
  await pool.end();
});

// `stock_minimum` tiene clave foranea contra `warehouse`: los pares de la suite necesitan sus
// almacenes antes de escribir el minimo.
async function seedParents() {
  await seedWarehouse(pool, COMPANY, "WH-1", "Central");
  await seedWarehouse(pool, COMPANY, "WH-2", "Norte");
}

// Cada caso arranca con la base truncada y los almacenes padre: ninguno ve lo que dejo el anterior.
async function reset() {
  await resetDatabase(pool);
  await seedParents();
}

// El contrato crea su lector al empezar cada caso, despues de vaciar la base.
async function createReader() {
  await reset();
  return new PgStockMinimumReader(session);
}

// El lector no escribe: el sembrado pasa por el escritor del mismo adaptador.
async function seedMinimums(_reader, minimums) {
  for (const minimum of minimums) {
    await writer.save(minimum);
  }
}

/**
 * La existencia y lo comprometido del par, por SQL y no por los puertos: esta suite examina el lector
 * de minimos, y las existencias y las reservas son de otros puertos del adaptador. La reserva va
 * `active` con su referencia y sin vencimiento, que es la unica que compromete.
 */
async function seedLevels(_reader, levels) {
  for (const [index, level] of levels.entries()) {
    await seedWarehouse(pool, COMPANY, level.warehouseId.value);
    await pool.query(
      "insert into stock (company_id, article_id, warehouse_id, lot_id, location_id, quantity, version) " +
        "values ($1, $2, $3, null, null, $4, 1)",
      [COMPANY.value, level.articleId.value, level.warehouseId.value, level.physical],
    );

    if (level.reserved > 0) {
      await pool.query(
        "insert into reservation " +
          "(company_id, id, article_id, warehouse_id, lot_id, location_id, quantity, remaining_quantity, status, reference) " +
          "values ($1, $2, $3, $4, null, null, $5, $5, 'active', $6)",
        [
          COMPANY.value,
          `RES-${index}`,
          level.articleId.value,
          level.warehouseId.value,
          level.reserved,
          `REF-${index}`,
        ],
      );
    }
  }
}

stockMinimumReaderContract({ createReader, seedMinimums, seedLevels });

/**
 * El par con existencia y minimo, mas las reservas del caso: es el mismo escenario que arma el
 * contrato, con una reserva que no esta activa para fijar que solo las activas restan.
 */
async function seedPair(minimum, physical) {
  await seedWarehouse(pool, COMPANY, "WH-1");

  const article = new ArticleId("ART-1");
  const warehouse = new WarehouseId("WH-1");

  await writer.save(
    // El minimo viaja como entidad del dominio: el escritor no acepta otra cosa.
    new StockMinimum({ articleId: article.value, warehouseId: warehouse.value, minimum }),
  );
  await pool.query(
    "insert into stock (company_id, article_id, warehouse_id, lot_id, location_id, quantity, version) " +
      "values ($1, $2, $3, null, null, $4, 1)",
    [COMPANY.value, article.value, warehouse.value, physical],
  );

  return { article, warehouse };
}

async function seedReservation(id, quantity, status, remaining) {
  const closed = status !== "active" && status !== "confirmed";
  const remainingQuantity = closed ? 0 : (remaining ?? quantity);
  await pool.query(
    "insert into reservation " +
      "(company_id, id, article_id, warehouse_id, lot_id, location_id, quantity, remaining_quantity, status, reference) " +
      "values ($1, $2, 'ART-1', 'WH-1', null, null, $3, $4, $5, $6)",
    [COMPANY.value, id, quantity, remainingQuantity, status, `REF-${id}`],
  );
}

test("the below-minimum reading subtracts only the open reservations", async () => {
  await reset();
  const { article, warehouse } = await seedPair(5, 10);
  await seedReservation("RES-1", 7, "active");
  await seedReservation("RES-2", 10, "consumed");

  const found = await new PgStockMinimumReader(session).listBelowAfter(null, 10);

  // 10 fisicos menos 7 activos: 3, por debajo del minimo de 5. La consumida ya no compromete nada.
  equal(found.length, 1);
  equal(found[0].articleId.value, article.value);
  equal(found[0].warehouseId.value, warehouse.value);
  equal(found[0].available.value, 3);
  equal(found[0].minimum.value, 5);
});

test("the below-minimum reading subtracts confirmed reservations by their remaining quantity", async () => {
  await reset();
  await seedPair(5, 10);
  await seedReservation("RES-1", 7, "confirmed", 4);
  await seedReservation("RES-2", 3, "active", 2);

  const found = await new PgStockMinimumReader(session).listBelowAfter(null, 10);

  // 10 fisicos menos 4 confirmados y 2 activos: 4 disponibles, por debajo del minimo de 5.
  equal(found.length, 1);
  equal(found[0].available.value, 4);
});

test("the below-minimum reading drops a pair once its reservation is released", async () => {
  await reset();
  await seedPair(5, 10);
  await seedReservation("RES-1", 7, "active");
  await seedReservation("RES-2", 10, "released");

  const reader = new PgStockMinimumReader(session);
  const before = await reader.listBelowAfter(null, 10);

  await pool.query(
    "update reservation set status = 'released', remaining_quantity = 0 where company_id = $1 and id = 'RES-1'",
    [COMPANY.value],
  );

  const released = await reader.listBelowAfter(null, 10);

  // La disponible sube a 10 y el par deja de estar bajo el minimo: la lectura es el estado de hoy.
  equal(before.length, 1);
  equal(released.length, 0);
});
