import { deepEqual, equal, ok } from "node:assert/strict";
import test from "node:test";

import type { ReservationReader } from "../application/reservation/index.js";
import type { StockPair } from "../application/stock/index.js";
import { Reservation, type ReservationStatus } from "../domain/reservation/index.js";
import { ArticleId } from "../domain/shared/index.js";
import { WarehouseId } from "../domain/warehouse/index.js";

/**
 * `seedReservations` deja escritas las reservas que los casos leen.
 *
 * La suite arma su propio sembrado —activas, liberadas, consumidas y vencidas de dos pares y de dos
 * articulos— y el adaptador decide como lo guarda. Es el mismo gancho que usan las existencias y las
 * ubicaciones.
 */
export interface ReservationReaderContractFactory {
  readonly createReader: () => ReservationReader | Promise<ReservationReader>;
  readonly seedReservations: (
    reader: ReservationReader,
    reservations: readonly Reservation[],
  ) => Promise<void>;
}

const article = "ART-1";
const otherArticle = "ART-2";
const first = "WH-1";
const second = "WH-2";

function reservation(
  id: string,
  reference: string,
  status: ReservationStatus = "active",
  articleId: string = article,
  warehouseId: string = first,
  expiresAt: Date | null = null,
  quantity = 1,
  remainingQuantity?: number,
): Reservation {
  return new Reservation(
    {
      id,
      articleId,
      warehouseId,
      lotId: null,
      locationId: null,
      quantity,
      reference,
      expiresAt,
    },
    status,
    remainingQuantity,
  );
}

function ids(reservations: readonly Reservation[]): readonly string[] {
  return reservations.map((saved) => saved.id.value).toSorted();
}

function pair(warehouseId: string): StockPair {
  return { articleId: new ArticleId(article), warehouseId: new WarehouseId(warehouseId) };
}

export function reservationReaderContract({
  createReader,
  seedReservations,
}: ReservationReaderContractFactory): void {
  test("reservation reader finds a stored reservation by id", async () => {
    const reader = await createReader();
    await seedReservations(reader, [reservation("RSV-1", "SALE-9")]);

    const found = await reader.findById(reservation("RSV-1", "SALE-9").id);

    ok(found !== null);
    equal(found.id.value, "RSV-1");
    equal(found.reference, "SALE-9");
    equal(found.status, "active");
  });

  test("reservation reader answers null for an unknown id", async () => {
    const reader = await createReader();
    await seedReservations(reader, [reservation("RSV-1", "SALE-9")]);

    const found = await reader.findById(reservation("RSV-404", "SALE-9").id);

    equal(found, null);
  });

  test("reservation reader returns only the open reservations of the asked pairs", async () => {
    const reader = await createReader();
    await seedReservations(reader, [
      reservation("RSV-ACTIVE", "SALE-1"),
      reservation("RSV-CONFIRMED", "SALE-2", "confirmed"),
      reservation("RSV-RELEASED", "SALE-3", "released"),
      reservation("RSV-CONSUMED", "SALE-4", "consumed"),
      reservation("RSV-EXPIRED", "SALE-5", "expired"),
      reservation("RSV-OTHER-WAREHOUSE", "SALE-6", "active", article, second),
      reservation("RSV-OTHER-ARTICLE", "SALE-7", "active", otherArticle, first),
    ]);

    const one = await reader.findActiveFor([pair(first)]);
    const both = await reader.findActiveFor([pair(first), pair(second)]);

    // Los estados finales no comprometen existencia: las abiertas del par pedido si, confirmadas incluidas.
    deepEqual(ids(one), ["RSV-ACTIVE", "RSV-CONFIRMED"]);
    deepEqual(ids(both), ["RSV-ACTIVE", "RSV-CONFIRMED", "RSV-OTHER-WAREHOUSE"]);
  });

  test("reservation reader counts the expired ones only when the flag asks for them", async () => {
    const reader = await createReader();
    await seedReservations(reader, [
      reservation("RSV-ACTIVE", "SALE-1"),
      reservation("RSV-CONFIRMED", "SALE-2", "confirmed"),
      reservation("RSV-EXPIRED", "SALE-3", "expired"),
      reservation("RSV-RELEASED", "SALE-4", "released"),
      reservation("RSV-CONSUMED", "SALE-5", "consumed"),
    ]);

    const byDefault = await reader.findActiveFor([pair(first)]);
    const withExpired = await reader.findActiveFor([pair(first)], { includeExpired: true });

    // La vencida sigue apartando mercaderia hasta que alguien la libere: la bandera decide si cuenta.
    deepEqual(ids(byDefault), ["RSV-ACTIVE", "RSV-CONFIRMED"]);
    deepEqual(ids(withExpired), ["RSV-ACTIVE", "RSV-CONFIRMED", "RSV-EXPIRED"]);
  });

  test("reservation reader returns the remaining quantity of a partially consumed reservation", async () => {
    const reader = await createReader();
    await seedReservations(reader, [
      reservation("RSV-PARTIAL", "SALE-9", "confirmed", article, first, null, 5, 2),
    ]);

    const found = await reader.findById(reservation("RSV-PARTIAL", "SALE-9").id);

    ok(found !== null);
    equal(found.status, "confirmed");
    equal(found.quantity.value, 5);
    equal(found.remainingQuantity.value, 2);
  });

  test("reservation reader returns every status of a reference", async () => {
    const reader = await createReader();
    await seedReservations(reader, [
      reservation("RSV-1", "SALE-9"),
      reservation("RSV-2", "SALE-9", "released"),
      reservation("RSV-3", "SALE-9", "consumed"),
      reservation("RSV-4", "SALE-8"),
    ]);

    const found = await reader.findByReference("SALE-9");

    // La referencia agrupa las reservas que salieron del mismo hecho, esten en el estado que esten.
    deepEqual(ids(found), ["RSV-1", "RSV-2", "RSV-3"]);
  });

  test("reservation reader finds the active reservations due at that instant", async () => {
    const now = new Date("2026-03-01T12:00:00.000Z");
    const reader = await createReader();
    await seedReservations(reader, [
      reservation(
        "RSV-DUE",
        "SALE-1",
        "active",
        article,
        first,
        new Date("2026-03-01T11:00:00.000Z"),
      ),
      // El vencimiento es el limite: justo en `expiresAt` ya vencio.
      reservation("RSV-EXACT", "SALE-2", "active", article, first, now),
      reservation(
        "RSV-LATER",
        "SALE-3",
        "active",
        article,
        first,
        new Date("2026-03-01T13:00:00.000Z"),
      ),
      // Sin vencimiento no vence nunca, y una consumida ya no compromete existencia.
      reservation("RSV-NO-EXPIRY", "SALE-4"),
      reservation(
        "RSV-CONSUMED",
        "SALE-5",
        "consumed",
        article,
        first,
        new Date("2026-02-01T00:00:00.000Z"),
      ),
      // El barrido expira solo las activas: una confirmada vencida queda como esta.
      reservation(
        "RSV-CONFIRMED-DUE",
        "SALE-6",
        "confirmed",
        article,
        first,
        new Date("2026-02-01T00:00:00.000Z"),
      ),
    ]);

    const found = await reader.findSweepable(now);

    deepEqual(ids(found), ["RSV-DUE", "RSV-EXACT"]);
    ok(found.every((each) => each.status === "active"));
  });

  test("reservation reader finds nothing to sweep while every expiry is ahead", async () => {
    const now = new Date("2026-03-01T12:00:00.000Z");
    const reader = await createReader();
    await seedReservations(reader, [
      reservation(
        "RSV-LATER",
        "SALE-1",
        "active",
        article,
        first,
        new Date("2026-03-01T13:00:00.000Z"),
      ),
      reservation("RSV-NO-EXPIRY", "SALE-2"),
    ]);

    deepEqual(await reader.findSweepable(now), []);
  });
}
