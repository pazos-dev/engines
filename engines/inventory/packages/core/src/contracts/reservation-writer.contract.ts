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

/** Reserva con cantidad propia y vencimiento opcional, para los casos de consumo y barrido. */
function sizedReservation(
  id: string,
  reference: string,
  quantity: number,
  expiresAt: Date | null = null,
): Reservation {
  return new Reservation({
    id,
    articleId: article,
    warehouseId: first,
    lotId: null,
    locationId: null,
    quantity,
    reference,
    expiresAt,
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

  test("reservation writer answers false when the status is already the asked one", async () => {
    const { writer, reader } = await createHarness();
    const stored = reservation("RSV-1", "SALE-9");
    await writer.insert(stored);
    await writer.updateStatus(stored.id, "consumed");

    // La escritura condicional exige una fila en un estado de origen permitido: repetir el mismo
    // estado no mueve ninguna fila.
    equal(await writer.updateStatus(stored.id, "consumed"), false);
    equal((await reader.findById(stored.id))?.status, "consumed");
  });

  test("reservation writer only moves from the source statuses each target allows", async () => {
    const { writer, reader } = await createHarness();
    const active = reservation("RSV-ACTIVE", "SALE-1");
    const activeExpire = reservation("RSV-ACTIVE-EXPIRE", "SALE-2");
    const confirmed = sizedReservation("RSV-CONFIRMED", "SALE-3", 2).withStatus("confirmed");
    const confirmedRelease = sizedReservation("RSV-CONFIRMED-RELEASE", "SALE-4", 2).withStatus(
      "confirmed",
    );
    const released = reservation("RSV-RELEASED", "SALE-5").withStatus("released");
    await writer.insert(active);
    await writer.insert(activeExpire);
    await writer.insert(confirmed);
    await writer.insert(confirmedRelease);
    await writer.insert(released);

    // active -> active no existe como transicion; active -> confirmed conserva la restante.
    equal(await writer.updateStatus(active.id, "active"), false);
    equal(await writer.updateStatus(active.id, "confirmed"), true);
    equal((await reader.findById(active.id))?.status, "confirmed");
    equal((await reader.findById(active.id))?.remainingQuantity.value, 2);

    // confirmed acepta consumed y released, pero no expired ni otra vez confirmed.
    equal(await writer.updateStatus(confirmed.id, "expired"), false);
    equal(await writer.updateStatus(confirmed.id, "confirmed"), false);
    equal((await reader.findById(confirmed.id))?.status, "confirmed");
    equal(await writer.updateStatus(confirmed.id, "consumed"), true);
    equal((await reader.findById(confirmed.id))?.status, "consumed");
    equal((await reader.findById(confirmed.id))?.remainingQuantity.value, 0);

    equal(await writer.updateStatus(confirmedRelease.id, "released"), true);
    equal((await reader.findById(confirmedRelease.id))?.status, "released");
    equal((await reader.findById(confirmedRelease.id))?.remainingQuantity.value, 0);

    // expired solo acepta active como origen y conserva lo que retenia.
    equal(await writer.updateStatus(activeExpire.id, "expired"), true);
    equal((await reader.findById(activeExpire.id))?.status, "expired");
    equal((await reader.findById(activeExpire.id))?.remainingQuantity.value, 2);

    // released es terminal: no sale hacia ningun lado.
    equal(await writer.updateStatus(released.id, "consumed"), false);
    equal((await reader.findById(released.id))?.status, "released");
  });

  test("reservation writer consumes part of a reservation and keeps it open", async () => {
    const { writer, reader } = await createHarness();
    const stored = sizedReservation("RSV-1", "SALE-9", 5);
    await writer.insert(stored);

    equal(await writer.consume(stored.id, 2), true);

    const found = await reader.findById(stored.id);

    ok(found !== null);
    equal(found.status, "active");
    equal(found.quantity.value, 5);
    equal(found.remainingQuantity.value, 3);
  });

  test("reservation writer closes a confirmed reservation when its remaining reaches zero", async () => {
    const { writer, reader } = await createHarness();
    const stored = sizedReservation("RSV-1", "SALE-9", 3);
    await writer.insert(stored);
    equal(await writer.updateStatus(stored.id, "confirmed"), true);

    equal(await writer.consume(stored.id, 1), true);
    equal((await reader.findById(stored.id))?.status, "confirmed");
    equal((await reader.findById(stored.id))?.remainingQuantity.value, 2);

    equal(await writer.consume(stored.id, 2), true);
    equal((await reader.findById(stored.id))?.status, "consumed");
    equal((await reader.findById(stored.id))?.remainingQuantity.value, 0);
  });

  test("reservation writer refuses to consume more than the remaining quantity", async () => {
    const { writer, reader } = await createHarness();
    const stored = reservation("RSV-1", "SALE-9");
    await writer.insert(stored);

    equal(await writer.consume(stored.id, 3), false);

    const found = await reader.findById(stored.id);

    ok(found !== null);
    equal(found.status, "active");
    equal(found.remainingQuantity.value, 2);
  });

  test("reservation writer refuses non-positive quantities and leaves the reservation unchanged", async () => {
    const { writer, reader } = await createHarness();
    const stored = reservation("RSV-1", "SALE-9");
    await writer.insert(stored);

    equal(await writer.consume(stored.id, -2), false);
    equal(await writer.consume(stored.id, 0), false);

    const found = await reader.findById(stored.id);

    ok(found !== null);
    equal(found.status, "active");
    equal(found.remainingQuantity.value, 2);
  });

  test("reservation writer refuses non-positive quantities on a partially consumed confirmed reservation", async () => {
    const { writer, reader } = await createHarness();
    const stored = sizedReservation("RSV-1", "SALE-9", 5);
    await writer.insert(stored);
    equal(await writer.updateStatus(stored.id, "confirmed"), true);
    equal(await writer.consume(stored.id, 2), true);

    equal(await writer.consume(stored.id, -2), false);
    equal(await writer.consume(stored.id, 0), false);

    const found = await reader.findById(stored.id);

    ok(found !== null);
    equal(found.status, "confirmed");
    equal(found.remainingQuantity.value, 3);
  });

  test("reservation writer refuses to consume an unknown or closed reservation", async () => {
    const { writer, reader } = await createHarness();
    const stored = reservation("RSV-1", "SALE-9");
    await writer.insert(stored);
    equal(await writer.updateStatus(stored.id, "released"), true);

    equal(await writer.consume(stored.id, 1), false);
    equal(await writer.consume(reservation("RSV-404", "SALE-9").id, 1), false);

    const found = await reader.findById(stored.id);

    ok(found !== null);
    equal(found.status, "released");
    equal(found.remainingQuantity.value, 0);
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
    const confirmedDue = expiringReservation(
      "RSV-CONFIRMED-DUE",
      "SALE-4",
      new Date("2026-03-01T11:00:00.000Z"),
    );
    await writer.insert(due);
    await writer.insert(notYet);
    await writer.insert(noExpiry);
    await writer.insert(confirmedDue);
    await writer.updateStatus(noExpiry.id, "consumed");
    await writer.updateStatus(confirmedDue.id, "confirmed");

    const swept = await writer.expireDue(now);

    // Solo la vencida activa pasa: la que aun no vence, la consumida y la confirmada quedan como
    // estaban, porque la condicion vive en la propia escritura y no en una lectura previa.
    equal(swept.length, 1);
    equal(swept[0]?.value, due.id.value);
    equal((await reader.findById(due.id))?.status, "expired");
    equal((await reader.findById(due.id))?.remainingQuantity.value, 2);
    equal((await reader.findById(notYet.id))?.status, "active");
    equal((await reader.findById(noExpiry.id))?.status, "consumed");
    equal((await reader.findById(confirmedDue.id))?.status, "confirmed");
    equal((await reader.findById(confirmedDue.id))?.remainingQuantity.value, 2);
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
