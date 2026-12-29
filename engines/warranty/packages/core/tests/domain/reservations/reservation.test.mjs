import test from "node:test";
import assert from "node:assert/strict";
import {
  ClaimId,
  CoverageError,
  CoverageReservation,
  DomainError,
  GrantId,
  Quantity,
  RESERVATION_STATUSES,
} from "../../../dist/internal.js";

function reservationInput(overrides = {}) {
  return {
    grantId: GrantId.from("grant-1"),
    claimId: ClaimId.from("claim-1"),
    revision: 1,
    lineId: "line-1",
    quantity: Quantity.fromDecimal("1.50"),
    status: "active",
    createdAt: "2026-03-12T10:00:00.000Z",
    ...overrides,
  };
}

test("CoverageReservation validates active/released state, audit and release transitions", () => {
  assert.deepEqual(RESERVATION_STATUSES, ["active", "released", "consumed"]);

  const active = CoverageReservation.create(reservationInput());
  assert.equal(active.grantId.value, "grant-1");
  assert.equal(active.claimId.value, "claim-1");
  assert.equal(active.revision, 1);
  assert.equal(active.lineId, "line-1");
  assert.equal(active.quantity.toDecimal(), "1.50");
  assert.equal(active.executedBaseline, "0");
  assert.equal(active.status, "active");
  assert.equal(active.createdAt.toISOString(), "2026-03-12T10:00:00.000Z");
  assert.equal(active.releasedAt, undefined);
  assert.equal(active.releasedActorId, undefined);
  assert.equal(active.releaseReason, undefined);
  assert.equal(Object.isFrozen(active), true);

  // Intervalo activo: createdAt <= at y (releasedAt nulo o releasedAt > at).
  assert.equal(active.isActiveAt(new Date("2026-03-12T09:59:59.999Z")), false);
  assert.equal(active.isActiveAt(new Date("2026-03-12T10:00:00.000Z")), true);
  assert.equal(active.isActiveAt(new Date("2026-03-13T10:00:00.000Z")), true);

  const released = active.release("actor-cancel", "Desistimiento", "2026-03-13T10:00:00.000Z");
  assert.equal(released.status, "released");
  assert.equal(released.releasedAt.toISOString(), "2026-03-13T10:00:00.000Z");
  assert.equal(released.releasedActorId, "actor-cancel");
  assert.equal(released.releaseReason, "Desistimiento");
  assert.equal(active.status, "active");
  assert.equal(released.isActiveAt(new Date("2026-03-13T09:59:59.999Z")), true);
  assert.equal(released.isActiveAt(new Date("2026-03-13T10:00:00.000Z")), false);
  assert.equal(released.isActiveAt(new Date("2026-03-14T10:00:00.000Z")), false);

  assert.throws(
    () => released.release("actor", "again", "2026-03-14T10:00:00.000Z"),
    (error) =>
      error instanceof DomainError &&
      error instanceof CoverageError &&
      error.name === "CoverageReservationReleaseNotAllowedError",
  );

  const consumed = active.consume(
    "actor-refund",
    "Reembolso confirmado",
    "2026-03-13T10:00:00.000Z",
  );
  assert.equal(consumed.status, "consumed");
  assert.equal(consumed.executedBaseline, "0");
  const baselined = CoverageReservation.create(reservationInput({ executedBaseline: "2.50" }));
  assert.equal(baselined.executedBaseline, "2.50");
  assert.equal(
    baselined.release("actor", "Con base", "2026-03-13T10:00:00.000Z").executedBaseline,
    "2.50",
  );
  assert.equal(consumed.releasedAt.toISOString(), "2026-03-13T10:00:00.000Z");
  assert.equal(consumed.releasedActorId, "actor-refund");
  assert.equal(consumed.releaseReason, "Reembolso confirmado");
  assert.equal(active.status, "active");
  assert.throws(
    () => consumed.consume("actor", "again", "2026-03-14T10:00:00.000Z"),
    (error) =>
      error instanceof DomainError &&
      error instanceof CoverageError &&
      error.name === "CoverageReservationConsumeNotAllowedError",
  );
  const consumedRehydrated = CoverageReservation.create(
    reservationInput({
      status: "consumed",
      releasedAt: "2026-03-13T10:00:00.000Z",
      releasedActorId: "actor",
      releaseReason: "Consumida",
    }),
  );
  assert.equal(consumedRehydrated.status, "consumed");
  assert.throws(
    () => active.consume("actor", "Retroactiva", "2026-03-12T09:59:59.999Z"),
    (error) =>
      error instanceof DomainError &&
      error instanceof CoverageError &&
      error.name === "CoverageReservationInvalidReleaseTimeError",
  );

  for (const [overrides, name] of [
    [{ grantId: "grant-1" }, "InvalidCoverageReservationGrantIdError"],
    [{ claimId: "claim-1" }, "InvalidCoverageReservationClaimIdError"],
    [{ revision: 0 }, "InvalidCoverageReservationRevisionError"],
    [{ lineId: " " }, "InvalidCoverageReservationLineIdError"],
    [{ quantity: "0" }, "InvalidCoverageReservationQuantityError"],
    [{ executedBaseline: "-1" }, "InvalidCoverageReservationExecutedBaselineError"],
    [{ executedBaseline: "1e3" }, "InvalidCoverageReservationExecutedBaselineError"],
    [{ status: "unknown" }, "InvalidCoverageReservationStatusError"],
    [{ createdAt: "bad" }, "InvalidCoverageReservationCreatedAtError"],
    [{ releasedAt: "2026-03-13T10:00:00.000Z" }, "InvalidCoverageReservationAuditError"],
    [
      {
        status: "released",
        releasedAt: "2026-03-13T10:00:00.000Z",
        releasedActorId: " ",
        releaseReason: "x",
      },
      "InvalidCoverageReservationActorIdError",
    ],
    [
      { status: "released", releasedAt: "2026-03-13T10:00:00.000Z", releasedActorId: "a" },
      "InvalidCoverageReservationAuditError",
    ],
  ]) {
    assert.throws(
      () => CoverageReservation.create(reservationInput(overrides)),
      (error) =>
        error instanceof DomainError && error instanceof CoverageError && error.name === name,
      name,
    );
  }
});

test("CoverageReservation rejects release before creation, inverted intervals and invalid instants", () => {
  const active = CoverageReservation.create(reservationInput());

  for (const status of ["released", "consumed"]) {
    assert.throws(
      () =>
        CoverageReservation.create(
          reservationInput({
            status,
            releasedAt: "2026-03-12T09:59:59.999Z",
            releasedActorId: "actor",
            releaseReason: "Invertida",
          }),
        ),
      (error) =>
        error instanceof DomainError &&
        error instanceof CoverageError &&
        error.name === "CoverageReservationInvalidReleaseTimeError",
      `${status} released before createdAt`,
    );
  }

  assert.throws(
    () => active.release("actor-cancel", "Retroactiva", "2026-03-12T09:59:59.999Z"),
    (error) =>
      error instanceof DomainError &&
      error instanceof CoverageError &&
      error.name === "CoverageReservationInvalidReleaseTimeError",
  );

  const releasedAtCreation = active.release(
    "actor-cancel",
    "Mismo instante",
    "2026-03-12T10:00:00.000Z",
  );
  assert.equal(releasedAtCreation.releasedAt.toISOString(), "2026-03-12T10:00:00.000Z");
  assert.equal(releasedAtCreation.isActiveAt(new Date("2026-03-12T10:00:00.000Z")), false);

  assert.throws(
    () => active.isActiveAt(new Date("invalid")),
    (error) =>
      error instanceof DomainError &&
      error instanceof CoverageError &&
      error.name === "InvalidCoverageReservationAtError",
  );
  assert.throws(
    () => active.release("actor-cancel", "Invalida", "invalid"),
    (error) =>
      error instanceof DomainError &&
      error instanceof CoverageError &&
      error.name === "InvalidCoverageReservationReleasedAtError",
  );
});
