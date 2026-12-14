import { equal, ok } from "node:assert/strict";
import test from "node:test";

import type { ReservationReader, ReservationWriter } from "../application/reservation/index.js";
import { Reservation } from "../domain/reservation/index.js";

/** Escritor y lector sobre el mismo guardado: el estado que escribe el comando lo lee la consulta. */
export interface ReservationWriterHarness {
  readonly writer: ReservationWriter;
  readonly reader: ReservationReader;
}

/** Un arnes nuevo y vacio por caso: los casos no comparten estado. */
export interface ReservationWriterContractFactory {
  readonly createHarness: () => ReservationWriterHarness | Promise<ReservationWriterHarness>;
}

const article = "ART-1";
const first = "WH-1";

function reservation(id: string, reference: string): Reservation {
  return new Reservation({
    id,
    articleId: article,
    warehouseId: first,
    lotId: null,
    locationId: null,
    quantity: 2,
    reference,
    expiresAt: null,
  });
}

/** Reserva con vencimiento: el barrido la encuentra solo cuando su fecha ya paso. */
function expiringReservation(id: string, reference: string, expiresAt: Date): Reservation {
  return new Reservation({
    id,
    articleId: article,
    warehouseId: first,
    lotId: null,
    locationId: null,
    quantity: 2,
    reference,
    expiresAt,
  });
}

export function reservationWriterContract({
  createHarness,
}: ReservationWriterContractFactory): void {
  test("reservation writer reports a new reservation as inserted and the reader finds it", async () => {
    const { writer, reader } = await createHarness();

    const insertion = await writer.insert(reservation("RSV-1", "SALE-9"));
    const found = await reader.findById(reservation("RSV-1", "SALE-9").id);

    equal(insertion.status, "inserted");
    ok(found !== null);
    equal(found.reference, "SALE-9");
    equal(found.status, "active");
  });

  test("reservation writer reports a repeated id as idTaken with the stored reservation", async () => {
    const { writer } = await createHarness();
    const stored = reservation("RSV-1", "SALE-9");
    await writer.insert(stored);

    const insertion = await writer.insert(reservation("RSV-1", "SALE-10"));

    ok(insertion.status === "idTaken");
    equal(insertion.reservation.id.value, stored.id.value);
    equal(insertion.reservation.reference, stored.reference);
  });

  test("reservation writer updates the status of a stored reservation", async () => {
    const { writer, reader } = await createHarness();
    const stored = reservation("RSV-1", "SALE-9");
    await writer.insert(stored);

    const updated = await writer.updateStatus(stored.id, "consumed");
    const found = await reader.findById(stored.id);

    equal(updated, true);
    ok(found !== null);
    equal(found.status, "consumed");
  });

  test("reservation writer answers true when the status is already the asked one", async () => {
    const { writer, reader } = await createHarness();
    const stored = reservation("RSV-1", "SALE-9");
    await writer.insert(stored);
    await writer.updateStatus(stored.id, "consumed");

    // Reintentar la misma operacion no es un error: el estado pedido ya es el estado guardado.
    equal(await writer.updateStatus(stored.id, "consumed"), true);
    equal((await reader.findById(stored.id))?.status, "consumed");
  });

  test("reservation writer answers false when the id is unknown", async () => {
    const { writer } = await createHarness();

    const updated = await writer.updateStatus(reservation("RSV-404", "SALE-9").id, "released");

    equal(updated, false);
  });

  test("reservation writer expires only the due actives in one atomic sweep", async () => {
    const { writer, reader } = await createHarness();
    const now = new Date("2026-03-01T12:00:00.000Z");
    const due = expiringReservation("RSV-DUE", "SALE-1", new Date("2026-03-01T11:59:59.000Z"));
    const notYet = expiringReservation(
      "RSV-NOT-YET",
      "SALE-2",
      new Date("2026-03-01T12:00:01.000Z"),
    );
    const noExpiry = reservation("RSV-NO-EXPIRY", "SALE-3");
    await writer.insert(due);
    await writer.insert(notYet);
    await writer.insert(noExpiry);
    await writer.updateStatus(noExpiry.id, "consumed");

    const swept = await writer.expireDue(now);

    // Solo la vencida activa pasa: la que aun no vence y la consumida quedan como estaban, porque la
    // condicion vive en la propia escritura y no en una lectura previa.
    equal(swept.length, 1);
    equal(swept[0]?.value, due.id.value);
    equal((await reader.findById(due.id))?.status, "expired");
    equal((await reader.findById(notYet.id))?.status, "active");
    equal((await reader.findById(noExpiry.id))?.status, "consumed");
  });

  test("reservation writer sweep answers nothing the second time", async () => {
    const { writer } = await createHarness();
    const now = new Date("2026-03-01T12:00:00.000Z");
    await writer.insert(
      expiringReservation("RSV-DUE", "SALE-1", new Date("2026-03-01T11:00:00.000Z")),
    );

    equal((await writer.expireDue(now)).length, 1);
    equal((await writer.expireDue(now)).length, 0);
  });
}
