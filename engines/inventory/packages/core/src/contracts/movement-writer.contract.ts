import { deepEqual, equal, ok } from "node:assert/strict";
import test from "node:test";

import type { MovementWriter } from "../application/movement/index.js";
import { Movement } from "../domain/movement/index.js";

/** Un adaptador nuevo y vacio por caso: los casos no comparten estado. */
export interface MovementWriterContractFactory {
  readonly createWriter: () => MovementWriter | Promise<MovementWriter>;
}

function sampleMovement(
  id: string,
  actorId: string | null = null,
  reservationId: string | null = null,
): Movement {
  return new Movement({
    id,
    articleId: "ART-1",
    reason: "purchase",
    actorId,
    reservationId,
    originWarehouseId: null,
    destinationWarehouseId: "WH-1",
    destinationLocationId: "LOC-1",
    quantity: 10,
    occurredAt: new Date("2026-01-15T10:00:00.000Z"),
  });
}

export function movementWriterContract({ createWriter }: MovementWriterContractFactory): void {
  test("movement writer reports a new movement as inserted", async () => {
    const writer = await createWriter();

    const insertion = await writer.insert(sampleMovement("MOV-1"));

    equal(insertion.status, "inserted");
  });

  test("movement writer reports a recorded movement as alreadyRecorded with the stored one", async () => {
    const writer = await createWriter();
    const movement = sampleMovement("MOV-1");
    await writer.insert(movement);

    const insertion = await writer.insert(sampleMovement("MOV-1"));

    ok(insertion.status === "alreadyRecorded");
    equal(insertion.movement.id.value, movement.id.value);
  });

  test("movement writer hands back the stored movement as it was recorded", async () => {
    const writer = await createWriter();
    const movement = sampleMovement("MOV-1");
    await writer.insert(movement);

    const insertion = await writer.insert(sampleMovement("MOV-1"));

    ok(insertion.status === "alreadyRecorded");
    const stored = insertion.movement;
    equal(stored.articleId.value, movement.articleId.value);
    equal(stored.origin, null);
    equal(stored.destination?.value, movement.destination?.value);
    equal(stored.quantity.value, movement.quantity.value);
    equal(stored.occurredAt.getTime(), movement.occurredAt.getTime());
  });

  test("movement writer hands back the location of each effect of the stored movement", async () => {
    const writer = await createWriter();
    await writer.insert(sampleMovement("MOV-1"));

    const insertion = await writer.insert(sampleMovement("MOV-1"));

    ok(insertion.status === "alreadyRecorded");
    deepEqual(
      insertion.movement.effects.map((effect) => [
        effect.warehouseId.value,
        effect.direction,
        effect.locationId?.value ?? null,
      ]),
      [["WH-1", "in", "LOC-1"]],
    );
  });

  test("movement writer hands back the actor of the stored movement", async () => {
    const writer = await createWriter();
    await writer.insert(sampleMovement("MOV-1", "  USER-7  "));

    const insertion = await writer.insert(sampleMovement("MOV-1", "  USER-7  "));

    ok(insertion.status === "alreadyRecorded");
    // El actor es un dato del hecho: vuelve recortado, como se declaro.
    equal(insertion.movement.actorId, "USER-7");
  });

  test("movement writer hands back a null actor for a movement of the system", async () => {
    const writer = await createWriter();
    await writer.insert(sampleMovement("MOV-1"));

    const insertion = await writer.insert(sampleMovement("MOV-1"));

    ok(insertion.status === "alreadyRecorded");
    equal(insertion.movement.actorId, null);
  });

  test("movement writer hands back the reservation the movement declared", async () => {
    const writer = await createWriter();
    await writer.insert(sampleMovement("MOV-1", null, "  RSV-7  "));

    const insertion = await writer.insert(sampleMovement("MOV-1", null, "  RSV-7  "));

    ok(insertion.status === "alreadyRecorded");
    equal(insertion.movement.reservationId?.value, "RSV-7");
  });

  test("movement writer hands back a null reservation for a movement without one", async () => {
    const writer = await createWriter();
    await writer.insert(sampleMovement("MOV-1"));

    const insertion = await writer.insert(sampleMovement("MOV-1"));

    ok(insertion.status === "alreadyRecorded");
    equal(insertion.movement.reservationId, null);
  });
}
