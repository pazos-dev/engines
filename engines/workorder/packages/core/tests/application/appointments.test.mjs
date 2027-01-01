import test from "node:test";
import assert from "node:assert/strict";
import * as core from "../../dist/index.js";
import { closing, thing } from "./closing-support.mjs";
import { hour, item, line, other, scope } from "./support.mjs";

/** Motor con los comandos y consultas de turnos. */
function agenda() {
  const e = closing();
  const { unitOfWork, key } = e;
  const send = (name, input, who = scope) =>
    core.AppointmentCommands[name](unitOfWork, who, { idempotencyKey: key(), ...input });
  const command = async (name, input, who) => (await send(name, input, who)).appointment;
  const schedule = (order, from, to, extra = {}) =>
    command("scheduleAppointment", {
      orderId: order.id,
      technicianId: "tec",
      from: hour(from),
      to: hour(to),
      place: "Taller",
      ...extra,
    });
  const change = (name, appointment, extra = {}, who = scope) =>
    command(
      name,
      { appointmentId: appointment.id, expectedVersion: appointment.version, ...extra },
      who,
    );
  const reschedule = (appointment, from, to, extra = {}) =>
    change("rescheduleAppointment", appointment, { from: hour(from), to: hour(to), ...extra });
  const complete = (appointment) => change("completeAppointment", appointment);
  const cancel = (appointment, reason = "no va") =>
    change("cancelAppointment", appointment, { reason });
  const appointment = (id, who = scope) =>
    core.AppointmentQueries.getAppointment(unitOfWork, who, id);
  const list = (filter, page, who = scope) =>
    core.AppointmentQueries.listAppointments(unitOfWork, who, filter, page);
  const state = async (order) => ({
    order: await e.get(order.id),
    history: await e.history(order.id),
    appointments: (await list({})).items,
    messages: e.messages(),
  });
  /** La operacion falla con ese nombre y no deja nada escrito. */
  const refuses = async (order, operation, name) => {
    const before = await state(order);
    await assert.rejects(operation(), (error) => {
      assert.equal(error.name, name, error.message);
      return true;
    });
    assert.deepEqual(await state(order), before);
  };
  const opened = () => e.open({ lines: [line("l1"), line("l2")] });
  /** Orden interna sin trabajo pendiente: solo falta cerrarla. */
  const closable = async () => {
    let order = await e.open({
      type: "internal",
      customer: undefined,
      items: [item("i1", "scrap")],
      lines: [line()],
    });
    order = await e.run("cancelLine", order, { lineId: "l1", reason: "no" });
    return e.dispose(order, thing(), "scrap", "roto");
  };
  return {
    ...e,
    sendAppointment: send,
    schedule,
    change,
    reschedule,
    complete,
    cancel,
    appointment,
    list,
    refuses,
    opened,
    closable,
  };
}

const iso = (h) => hour(h).toISOString();

test("S27: an appointment has a technician, a period, a place and an order or a line", async () => {
  const t = agenda();
  const order = await t.opened();
  const first = await t.schedule(order, 1, 2);
  assert.deepEqual(first, {
    id: first.id,
    orderId: order.id,
    technicianId: "tec",
    from: iso(1),
    to: iso(2),
    place: "Taller",
    status: "scheduled",
    version: 1,
    createdBy: "ana",
    createdAt: iso(0),
  });
  const second = await t.schedule(order, 3, 4, { lineId: "l2", place: "Domicilio" });
  assert.deepEqual([second.lineId, second.place], ["l2", "Domicilio"]);
  assert.deepEqual(await t.appointment(second.id), second);
  assert.equal(await t.appointment(second.id, other), null);
  assert.equal((await t.get(order.id)).revision, order.revision);
  const history = await t.history(order.id);
  assert.deepEqual(
    history.slice(-2).map(({ operation, actorId }) => [operation, actorId]),
    [
      ["schedule-appointment", "ana"],
      ["schedule-appointment", "ana"],
    ],
  );
});

test("R8: from is before to, and technician, place, order and line must exist", async () => {
  const t = agenda();
  const order = await t.opened();
  for (const [from, to] of [
    [2, 2],
    [3, 2],
  ]) {
    await t.refuses(order, () => t.schedule(order, from, to), "InvalidAppointmentPeriodError");
  }
  await t.refuses(
    order,
    () => t.schedule(order, 1, 2, { from: new Date("nope") }),
    "InvalidAppointmentPeriodError",
  );
  for (const extra of [{ technicianId: " " }, { place: "" }, { place: undefined }]) {
    await t.refuses(order, () => t.schedule(order, 1, 2, extra), "InvalidAppointmentError");
  }
  await t.refuses(order, () => t.schedule(order, 1, 2, { lineId: "l9" }), "UnknownOrderLineError");
  await t.refuses(order, () => t.schedule(order, 1, 2, { orderId: "nope" }), "OrderNotFoundError");
});

test("S27: a technician has no overlapping appointments, in any order", async () => {
  const t = agenda();
  const first = await t.opened();
  const second = await t.opened();
  await t.schedule(first, 2, 4);
  for (const [from, to] of [
    [2, 4],
    [1, 3],
    [3, 5],
    [1, 5],
    [2.5, 3],
  ]) {
    await t.refuses(second, () => t.schedule(second, from, to), "OverlappingAppointmentError");
  }
  // Seguidos, otro tecnico y otra empresa no se pisan.
  await t.schedule(second, 1, 2);
  await t.schedule(second, 4, 5);
  await t.schedule(second, 2, 4, { technicianId: "eva" });
  assert.equal((await t.list({}, { total: true })).total, 4);
});

test("R8: a done appointment blocks and a cancelled one does not", async () => {
  const t = agenda();
  const order = await t.opened();
  const done = await t.complete(await t.schedule(order, 1, 2));
  assert.deepEqual([done.status, done.version], ["done", 2]);
  await t.refuses(order, () => t.schedule(order, 1, 2), "OverlappingAppointmentError");
  const cancelled = await t.cancel(await t.schedule(order, 3, 4), "llueve");
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.cancellation, { reason: "llueve", actorId: "ana", at: iso(0) });
  await t.schedule(order, 3, 4);
});

test("R8: done and cancelled are final, and cancelling needs a reason", async () => {
  const t = agenda();
  const order = await t.opened();
  const scheduled = await t.schedule(order, 1, 2);
  await t.refuses(order, () => t.cancel(scheduled, " "), "AppointmentReasonError");
  const done = await t.complete(scheduled);
  const cancelled = await t.cancel(await t.schedule(order, 3, 4));
  for (const final of [done, cancelled]) {
    for (const operation of [
      () => t.complete(final),
      () => t.cancel(final),
      () => t.reschedule(final, 6, 7),
    ]) {
      await t.refuses(order, operation, "AppointmentNotScheduledError");
    }
  }
});

test("S27: rescheduling moves the period and applies the same overlap control", async () => {
  const t = agenda();
  const order = await t.opened();
  const first = await t.schedule(order, 1, 3);
  await t.schedule(order, 5, 6);
  await t.refuses(order, () => t.reschedule(first, 4, 5.5), "OverlappingAppointmentError");
  await t.refuses(order, () => t.reschedule(first, 4, 4), "InvalidAppointmentPeriodError");
  // No choca consigo mismo.
  const moved = await t.reschedule(first, 2, 5);
  assert.deepEqual(
    [moved.from, moved.to, moved.place, moved.version],
    [iso(2), iso(5), "Taller", 2],
  );
  const placed = await t.reschedule(moved, 7, 8, { place: "Domicilio" });
  assert.equal(placed.place, "Domicilio");
  await t.schedule(order, 2, 5);
});

test("R6: commands are idempotent and changes need the current version", async () => {
  const t = agenda();
  const order = await t.opened();
  const input = {
    idempotencyKey: "same",
    orderId: order.id,
    technicianId: "tec",
    from: hour(1),
    to: hour(2),
    place: "Taller",
  };
  const first = await t.sendAppointment("scheduleAppointment", input);
  const replay = await t.sendAppointment("scheduleAppointment", input);
  assert.deepEqual([first.status, replay.status], ["applied", "replayed"]);
  assert.deepEqual(replay.appointment, first.appointment);
  await t.refuses(
    order,
    () => t.sendAppointment("scheduleAppointment", { ...input, place: "otro" }),
    "IdempotencyKeyConflictError",
  );
  await t.reschedule(first.appointment, 3, 4);
  await t.refuses(order, () => t.complete(first.appointment), "StaleAppointmentVersionError");
  await t.refuses(order, () => t.complete({ id: "nope", version: 1 }), "AppointmentNotFoundError");
});

test("R1, R8: closing cancels the appointments that have not started", async () => {
  const t = agenda();
  const order = await t.closable();
  const past = await t.schedule(order, 1, 2);
  const ongoing = await t.schedule(order, 3, 6);
  const done = await t.complete(await t.schedule(order, 7, 8));
  const starting = await t.schedule(order, 4, 5, { technicianId: "eva" });
  const future = await t.schedule(order, 9, 10);
  const elsewhere = await t.schedule(await t.opened(), 11, 12);
  t.at(hour(4));
  await t.close(order);
  assert.deepEqual(await t.appointment(future.id), {
    ...future,
    status: "cancelled",
    version: 2,
    cancellation: { reason: "the order was closed", actorId: "ana", at: iso(4) },
  });
  for (const kept of [past, ongoing, done, starting, elsewhere]) {
    assert.deepEqual(await t.appointment(kept.id), kept);
  }
  const last = (await t.history(order.id)).at(-1);
  assert.equal(last.operation, "close-order");
  assert.deepEqual(last.details.cancelledAppointmentIds, [future.id]);
});

test("R1: a rejected close cancels no appointment", async () => {
  const t = agenda();
  const order = await t.opened();
  await t.schedule(order, 9, 10);
  await t.refuses(order, () => t.close(order), "OrderNotFinishedError");
});

test("R1: closed, past appointments are only settled; reopening revives none", async () => {
  const t = agenda();
  let order = await t.closable();
  const first = await t.schedule(order, 1, 2);
  const second = await t.schedule(order, 2, 3);
  const future = await t.schedule(order, 9, 10);
  t.at(hour(4));
  order = await t.close(order);
  await t.refuses(order, () => t.schedule(order, 11, 12), "OrderClosedError");
  await t.refuses(order, () => t.reschedule(first, 11, 12), "OrderClosedError");
  assert.equal((await t.complete(first)).status, "done");
  assert.equal((await t.cancel(second)).status, "cancelled");
  order = await t.reopen(order);
  assert.equal((await t.appointment(future.id)).status, "cancelled");
  await t.schedule(order, 9, 10);
});

test("S27: appointments are queried by technician, date range and order with a cursor", async () => {
  const t = agenda();
  const first = await t.opened();
  const second = await t.opened();
  const a = await t.schedule(first, 5, 6);
  const b = await t.schedule(second, 1, 2, { lineId: "l1" });
  const c = await t.cancel(await t.schedule(first, 3, 4));
  const d = await t.schedule(first, 1, 2, { technicianId: "eva" });
  const ids = async (filter) => (await t.list(filter)).items.map(({ id }) => id);

  assert.deepEqual(await ids({ technicianId: "tec" }), [a.id, b.id, c.id]);
  assert.deepEqual(await ids({ orderId: first.id }), [a.id, c.id, d.id]);
  assert.deepEqual(await ids({ orderId: second.id, lineId: "l1" }), [b.id]);
  assert.deepEqual(await ids({ status: "cancelled" }), [c.id]);
  // El rango es semiabierto: entra lo que lo pisa, no lo que apenas lo toca.
  assert.deepEqual(await ids({ technicianId: "tec", from: hour(2), to: hour(5) }), [c.id]);
  assert.deepEqual(await ids({ from: hour(1.5), to: hour(3.5) }), [b.id, c.id, d.id]);
  assert.deepEqual(await ids({ from: hour(5.5) }), [a.id]);
  assert.deepEqual(await ids({ to: hour(1) }), []);

  const page = await t.list({ technicianId: "tec" }, { limit: 2, total: true });
  assert.deepEqual([page.items.map(({ id }) => id), page.total], [[a.id, b.id], 3]);
  const rest = await t.list({ technicianId: "tec" }, { limit: 2, cursor: page.nextCursor });
  assert.deepEqual([rest.items.map(({ id }) => id), rest.nextCursor], [[c.id], undefined]);
  await assert.rejects(t.list({ technicianId: "eva" }, { cursor: page.nextCursor }), {
    name: "InvalidPageCursorError",
  });
  for (const filter of [
    { status: "x" },
    { orderId: "" },
    { from: "hoy" },
    { from: hour(2), to: hour(2) },
  ]) {
    await assert.rejects(t.list(filter), { name: "InvalidOrderQueryError" });
  }
  assert.deepEqual((await t.list({}, {}, other)).items, []);
});

test("R8: the repository cannot bring a finished appointment back", async () => {
  for (const finish of ["complete", "cancel"]) {
    const t = agenda();
    const order = await t.open();
    const scheduled = await t.schedule(order, 2, 3);
    const stale = await t.unitOfWork.run(scope, (tx) =>
      tx.appointments.findById(new core.AppointmentId(scheduled.id)),
    );
    const finished = await t[finish](scheduled);
    const accepted = await t.unitOfWork.run(scope, (tx) =>
      tx.appointments.update(stale, finished.version),
    );
    assert.equal(accepted, false);
    assert.deepEqual(await t.appointment(finished.id), finished);
  }
});
