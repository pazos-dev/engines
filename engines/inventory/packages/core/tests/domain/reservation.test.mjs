import assert from "node:assert/strict";
import test from "node:test";

import {
  ArticleId,
  ArticleIdError,
  DomainError,
  Quantity,
  RESERVATION_STATUSES,
  RESERVATION_TRANSITIONS,
  Reservation,
  ReservationError,
  ReservationId,
  WarehouseError,
  WarehouseId,
} from "../../dist/index.js";

const dto = {
  id: " RSV-1 ",
  articleId: " ART-1 ",
  warehouseId: " WH-1 ",
  lotId: null,
  locationId: null,
  quantity: 3,
  reference: "  SALE-9  ",
  expiresAt: null,
};

const at = (iso) => new Date(iso);

test("a reservation is an object built from its dto", () => {
  const reservation = new Reservation(dto);

  assert.ok(reservation instanceof Reservation);
  assert.ok(reservation.id instanceof ReservationId);
  assert.equal(reservation.id.value, "RSV-1");
  assert.ok(reservation.articleId instanceof ArticleId);
  assert.equal(reservation.articleId.value, "ART-1");
  assert.ok(reservation.warehouseId instanceof WarehouseId);
  assert.equal(reservation.warehouseId.value, "WH-1");
  assert.ok(reservation.quantity instanceof Quantity);
  assert.equal(reservation.quantity.value, 3);
  assert.ok(reservation.remainingQuantity instanceof Quantity);
  assert.equal(reservation.remainingQuantity.value, 3);
  assert.equal(reservation.reference, "SALE-9");
  assert.equal(reservation.expiresAt, null);
});

test("a new reservation is active and holds its whole quantity", () => {
  const reservation = new Reservation(dto);

  assert.equal(reservation.status, "active");
  assert.equal(reservation.remainingQuantity.value, 3);
});

test("a reservation and its identity are frozen", () => {
  const reservation = new Reservation(dto);

  assert.ok(Object.isFrozen(reservation));
  assert.ok(Object.isFrozen(reservation.id));
  assert.ok(Object.isFrozen(reservation.remainingQuantity));
  assert.throws(() => {
    reservation.status = "consumed";
  }, TypeError);
});

test("two reservations with the same identity are equal", () => {
  const reservation = new Reservation(dto);

  assert.equal(reservation.equals(new Reservation({ ...dto, quantity: 9 })), true);
  assert.equal(reservation.equals(new Reservation({ ...dto, id: "RSV-2" })), false);
});

test('a reservation accepts an absent lot and location as "any lot" and "any location"', () => {
  const withoutKeys = new Reservation(dto);
  const withNulls = new Reservation({ ...dto, lotId: null, locationId: null });

  assert.equal(withoutKeys.lotId, null);
  assert.equal(withoutKeys.locationId, null);
  assert.equal(withoutKeys.equals(withNulls), true);
});

test("a reservation keeps the lot and location it is given", () => {
  const reservation = new Reservation({ ...dto, lotId: " LOT-1 ", locationId: " LOC-1 " });

  assert.equal(reservation.lotId.value, "LOT-1");
  assert.equal(reservation.locationId.value, "LOC-1");
  // Igualdad por identidad: el lote y la ubicacion pueden diferir, el id no.
  assert.equal(reservation.equals(new Reservation(dto)), true);
  assert.equal(reservation.equals(new Reservation({ ...dto, id: "RSV-2", lotId: "LOT-1" })), false);
});

test("a reservation rejects a zero or negative quantity", () => {
  for (const quantity of [0, -1]) {
    assert.throws(
      () => new Reservation({ ...dto, quantity }),
      (error) =>
        error instanceof ReservationError &&
        error instanceof DomainError &&
        error.name === "InvalidReservationQuantityError",
    );
  }
});

test("a reservation rejects an invalid identity", () => {
  assert.throws(
    () => new Reservation({ ...dto, id: "   " }),
    (error) => error instanceof ReservationError && error.name === "InvalidReservationIdError",
  );
  // La identidad del articulo y la del almacen son de sus propios objetos de valor.
  assert.throws(
    () => new Reservation({ ...dto, articleId: " " }),
    (error) => error instanceof ArticleIdError && error.name === "InvalidArticleIdError",
  );
  assert.throws(
    () => new Reservation({ ...dto, warehouseId: "" }),
    (error) => error instanceof WarehouseError && error.name === "InvalidWarehouseIdError",
  );
});

test("a reservation rejects a blank reference and trims a present one", () => {
  assert.throws(
    () => new Reservation({ ...dto, reference: "   " }),
    (error) =>
      error instanceof ReservationError && error.name === "InvalidReservationReferenceError",
  );
  assert.equal(new Reservation({ ...dto, reference: " WO-77 " }).reference, "WO-77");
});

test("a reservation rejects an invalid expiry date", () => {
  assert.throws(
    () => new Reservation({ ...dto, expiresAt: new Date("not a date") }),
    (error) =>
      error instanceof ReservationError && error.name === "InvalidReservationExpiresAtError",
  );
});

test("a reservation without expiry never reports itself as expired", () => {
  const reservation = new Reservation(dto);

  assert.equal(reservation.isExpiredAt(at("2026-01-01T00:00:00.000Z")), false);
});

test("a reservation is expired from its deadline on", () => {
  const reservation = new Reservation({ ...dto, expiresAt: at("2026-01-10T00:00:00.000Z") });

  assert.equal(reservation.isExpiredAt(at("2026-01-09T23:59:59.000Z")), false);
  assert.equal(reservation.isExpiredAt(at("2026-01-10T00:00:00.000Z")), true);
  assert.equal(reservation.isExpiredAt(at("2026-01-11T00:00:00.000Z")), true);
});

test("the status vocabulary and the allowed transitions are data", () => {
  assert.deepEqual([...RESERVATION_STATUSES].toSorted(), [
    "active",
    "confirmed",
    "consumed",
    "expired",
    "released",
  ]);
  assert.deepEqual(
    [...RESERVATION_TRANSITIONS.active],
    ["confirmed", "consumed", "released", "expired"],
  );
  assert.deepEqual([...RESERVATION_TRANSITIONS.confirmed], ["consumed", "released"]);
  assert.deepEqual([...RESERVATION_TRANSITIONS.consumed], []);
  assert.deepEqual([...RESERVATION_TRANSITIONS.released], []);
  assert.deepEqual([...RESERVATION_TRANSITIONS.expired], []);
});

test("a stored status is rehydrated without moving the reservation", () => {
  const stored = new Reservation(dto, "consumed");

  assert.equal(stored.status, "consumed");
  assert.equal(stored.remainingQuantity.value, 0);
  // Leer una reserva consumida no es moverla: sigue siendo un estado final.
  assert.throws(
    () => stored.withStatus("released"),
    (error) =>
      error instanceof ReservationError && error.name === "InvalidReservationTransitionError",
  );
});

test("rehydrating an open status without remaining derives it from the quantity", () => {
  assert.equal(new Reservation(dto, "confirmed").remainingQuantity.value, 3);
  assert.equal(new Reservation(dto, "active", 2).remainingQuantity.value, 2);
});

test("rehydrating a closed status without remaining keeps consumed and released at zero", () => {
  for (const status of ["consumed", "released"]) {
    const stored = new Reservation(dto, status);

    assert.equal(stored.status, status);
    assert.equal(stored.remainingQuantity.value, 0);
  }
});

test("rehydrating an expired status without remaining keeps what it held", () => {
  assert.equal(new Reservation(dto, "expired").remainingQuantity.value, 3);
  assert.equal(new Reservation(dto, "expired", 2).remainingQuantity.value, 2);
});

test("a reservation rejects a remaining quantity outside the open invariant", () => {
  for (const status of ["active", "confirmed"]) {
    for (const remainingQuantity of [0, -1, 4, 1.5]) {
      assert.throws(
        () => new Reservation(dto, status, remainingQuantity),
        (error) =>
          error instanceof ReservationError &&
          error.name === "InvalidReservationRemainingQuantityError",
      );
    }
  }
});

test("a closed reservation rejects a non-zero remaining quantity on rehydration", () => {
  for (const status of ["consumed", "released"]) {
    assert.throws(
      () => new Reservation(dto, status, 1),
      (error) =>
        error instanceof ReservationError &&
        error.name === "InvalidReservationRemainingQuantityError" &&
        error.message === "a closed reservation cannot have a remaining quantity",
    );
    assert.equal(new Reservation(dto, status, 0).remainingQuantity.value, 0);
  }
});

test("an expired reservation keeps an integer remaining between zero and its quantity", () => {
  assert.equal(new Reservation(dto, "expired", 0).remainingQuantity.value, 0);
  for (const remainingQuantity of [-1, 4, 1.5]) {
    assert.throws(
      () => new Reservation(dto, "expired", remainingQuantity),
      (error) =>
        error instanceof ReservationError &&
        error.name === "InvalidReservationRemainingQuantityError",
    );
  }
});

test("a stored status outside the vocabulary is rejected", () => {
  assert.throws(
    () => new Reservation(dto, "cancelled"),
    (error) => error instanceof ReservationError && error.name === "InvalidReservationStatusError",
  );
});

test("an active reservation moves to each allowed status without mutating itself", () => {
  const active = new Reservation(dto);

  for (const status of RESERVATION_TRANSITIONS.active) {
    const moved = active.withStatus(status);

    assert.equal(moved.status, status);
    assert.equal(
      moved.remainingQuantity.value,
      status === "consumed" || status === "released" ? 0 : 3,
    );
    assert.ok(Object.isFrozen(moved));
    assert.equal(moved.equals(active), true);
    assert.equal(active.status, "active");
    assert.equal(active.remainingQuantity.value, 3);
  }
});

test("a reservation never goes back to active", () => {
  for (const status of ["confirmed", "consumed", "released", "expired"]) {
    const terminal = new Reservation(dto).withStatus(status);

    assert.throws(
      () => terminal.withStatus("active"),
      (error) =>
        error instanceof ReservationError &&
        error.name === "InvalidReservationTransitionError" &&
        error.message.includes(status),
    );
  }
});

test("a reservation rejects every transition outside the allowed ones", () => {
  const rejected = [
    ["active", "active"],
    ["confirmed", "active"],
    ["confirmed", "confirmed"],
    ["confirmed", "expired"],
    ["consumed", "confirmed"],
    ["consumed", "released"],
    ["consumed", "expired"],
    ["released", "confirmed"],
    ["released", "consumed"],
    ["released", "expired"],
    ["expired", "confirmed"],
    ["expired", "consumed"],
    ["expired", "released"],
  ];

  for (const [from, to] of rejected) {
    const reservation =
      from === "active" ? new Reservation(dto) : new Reservation(dto).withStatus(from);

    assert.throws(
      () => reservation.withStatus(to),
      (error) =>
        error instanceof ReservationError && error.name === "InvalidReservationTransitionError",
    );
    assert.equal(reservation.status, from);
  }
});

test("moving a confirmed reservation to a closed status zeroes the remaining quantity", () => {
  const confirmed = new Reservation(dto).withStatus("confirmed");
  const released = confirmed.withStatus("released");

  assert.equal(released.status, "released");
  assert.equal(released.remainingQuantity.value, 0);
  assert.equal(confirmed.remainingQuantity.value, 3);
});

test("consuming part of a reservation keeps it open with less remaining", () => {
  const active = new Reservation({ ...dto, quantity: 5 });
  const partial = active.consume(2);

  assert.equal(partial.status, "active");
  assert.equal(partial.quantity.value, 5);
  assert.equal(partial.remainingQuantity.value, 3);
  assert.equal(active.remainingQuantity.value, 5);
  assert.ok(Object.isFrozen(partial));

  const confirmed = active.withStatus("confirmed");
  const confirmedPartial = confirmed.consume(2);

  assert.equal(confirmedPartial.status, "confirmed");
  assert.equal(confirmedPartial.remainingQuantity.value, 3);
});

test("consuming the last units closes the reservation at zero", () => {
  for (const base of [
    new Reservation({ ...dto, quantity: 3 }),
    new Reservation({ ...dto, quantity: 3 }).withStatus("confirmed"),
  ]) {
    const closed = base.consume(3);

    assert.equal(closed.status, "consumed");
    assert.equal(closed.remainingQuantity.value, 0);
  }
});

test("reducing then consuming the remaining units closes the reservation", () => {
  const partial = new Reservation({ ...dto, quantity: 5 }).consume(2);
  const closed = partial.consume(3);

  assert.equal(partial.status, "active");
  assert.equal(partial.remainingQuantity.value, 3);
  assert.equal(closed.status, "consumed");
  assert.equal(closed.remainingQuantity.value, 0);
});

test("consuming more than the remaining quantity fails and leaves the reservation unchanged", () => {
  const partial = new Reservation({ ...dto, quantity: 5 }).consume(2);

  assert.throws(
    () => partial.consume(4),
    (error) =>
      error instanceof ReservationError &&
      error.name === "ReservationRemainingExceededError" &&
      error.message === "the reservation has 3 units remaining, not 4",
  );
  assert.equal(partial.status, "active");
  assert.equal(partial.remainingQuantity.value, 3);
});

test("a reservation rejects a consume amount that is not a positive integer", () => {
  const active = new Reservation({ ...dto, quantity: 3 });

  for (const amount of [0, -1, 1.5]) {
    assert.throws(
      () => active.consume(amount),
      (error) =>
        error instanceof ReservationError && error.name === "InvalidReservationQuantityError",
    );
  }
  assert.equal(active.remainingQuantity.value, 3);
});

test("consuming from a closed reservation fails as an invalid transition", () => {
  for (const status of ["consumed", "released", "expired"]) {
    const closed = new Reservation({ ...dto, quantity: 3 }).withStatus(status);

    assert.throws(
      () => closed.consume(1),
      (error) =>
        error instanceof ReservationError && error.name === "InvalidReservationTransitionError",
    );
  }
});
