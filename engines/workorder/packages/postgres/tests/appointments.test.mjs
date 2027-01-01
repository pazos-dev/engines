import test from "node:test";
import assert from "node:assert/strict";
import * as core from "@pazos-dev/workorder-core";

import { withDatabase } from "./support/database.mjs";
import { failure, parity } from "./support/parity.mjs";
import { hour, item, line, other, postgresEnvironment, scope } from "./support/environment.mjs";

const { AppointmentQueries, ClosingCommands, OutputCommands, WorkOrderQueries } = core;

function agenda(env) {
  const { unitOfWork, key } = env;
  const command = async (name, input, who = scope, unit = unitOfWork) =>
    (await core.AppointmentCommands[name](unit, who, { idempotencyKey: key(), ...input }))
      .appointment;
  const schedule = (order, from, to, extra = {}, who = scope, unit = unitOfWork) =>
    command(
      "scheduleAppointment",
      {
        orderId: order.id,
        technicianId: "tec",
        from: hour(from),
        to: hour(to),
        place: "Taller",
        ...extra,
      },
      who,
      unit,
    );
  const change = (name, appointment, extra = {}, unit = unitOfWork) =>
    command(
      name,
      { appointmentId: appointment.id, expectedVersion: appointment.version, ...extra },
      scope,
      unit,
    );
  const reschedule = (appointment, from, to, extra = {}, unit = unitOfWork) =>
    change(
      "rescheduleAppointment",
      appointment,
      { from: hour(from), to: hour(to), ...extra },
      unit,
    );
  const list = (filter, page, who = scope) =>
    AppointmentQueries.listAppointments(unitOfWork, who, filter, page);
  const close = (order, unit = unitOfWork) =>
    ClosingCommands.closeOrder(unit, scope, {
      idempotencyKey: key(),
      orderId: order.id,
      expectedRevision: order.revision,
    });
  /** Orden interna sin trabajo pendiente: solo falta cerrarla. */
  const closable = async () => {
    let order = await env.open({
      type: "internal",
      customer: undefined,
      items: [item("i1", "scrap")],
      lines: [line()],
    });
    order = await env.run("cancelLine", order, { lineId: "l1", reason: "no" });
    return (
      await OutputCommands.recordDestination(unitOfWork, scope, {
        idempotencyKey: key(),
        orderId: order.id,
        expectedRevision: order.revision,
        target: { kind: "item", id: "i1" },
        destination: "scrap",
        reason: "roto",
      })
    ).order;
  };
  return { schedule, change, reschedule, list, close, closable };
}

test("parity: scheduling, overlap, rescheduling, states, closing, queries and history", async () => {
  await parity(async (env) => {
    const { unitOfWork, at } = env;
    const kit = agenda(env);
    const results = [];
    const order = await kit.closable();
    const second = await env.open({ lines: [line("l1"), line("l2")] });
    const first = await kit.schedule(order, 1, 2);
    const onLine = await kit.schedule(second, 2, 3, { lineId: "l2" });
    const eva = await kit.schedule(second, 1, 3, { technicianId: "eva" });
    results.push(first, onLine, eva);
    results.push(await failure(kit.schedule(second, 1.5, 2.5)));
    results.push(await failure(kit.schedule(second, 5, 5)));
    results.push(await failure(kit.schedule(second, 5, 6, { lineId: "l9" })));
    results.push(await failure(kit.reschedule(first, 2.5, 4)));
    const moved = await kit.reschedule(first, 3, 4, { place: "Domicilio" });
    results.push(moved, await failure(kit.reschedule(first, 7, 8)));
    const done = await kit.change("completeAppointment", onLine);
    results.push(done, await failure(kit.change("completeAppointment", done)));
    results.push(await failure(kit.schedule(second, 2, 3)));
    const cancelled = await kit.change("cancelAppointment", eva, { reason: "llueve" });
    results.push(cancelled, await kit.schedule(second, 1, 3, { technicianId: "eva" }));
    const future = await kit.schedule(order, 9, 10);

    const page = await kit.list({}, { limit: 2, total: true });
    results.push(page, await kit.list({}, { limit: 2, cursor: page.nextCursor }));
    for (const filter of [
      { orderId: order.id },
      { orderId: second.id, lineId: "l2" },
      { technicianId: "tec", from: hour(2), to: hour(3) },
      { from: hour(9.5) },
      { to: hour(2) },
      { status: "cancelled" },
    ]) {
      results.push(await kit.list(filter, { total: true }));
    }
    results.push(await kit.list({}, { total: true }, other));
    results.push(await AppointmentQueries.getAppointment(unitOfWork, other, first.id));
    results.push(await failure(kit.schedule(order, 11, 12, {}, other)));

    at(hour(5));
    results.push((await kit.close(order)).order);
    results.push(await kit.list({ orderId: order.id }));
    results.push(await failure(kit.schedule(order, 11, 12)));
    results.push(await failure(kit.reschedule(moved, 11, 12)));
    results.push(await kit.change("completeAppointment", moved));
    results.push(await AppointmentQueries.getAppointment(unitOfWork, scope, future.id));
    results.push(await WorkOrderQueries.history(unitOfWork, scope, order.id));
    return results;
  });
});

/** Unidad de trabajo que no confirma hasta que se la suelta. */
function holding(unitOfWork) {
  let reached;
  let release;
  const done = new Promise((resolve) => (reached = resolve));
  const gate = new Promise((resolve) => (release = resolve));
  const held = {
    run: (who, work) =>
      unitOfWork.run(who, async (tx) => {
        const result = await work(tx);
        reached();
        await gate;
        return result;
      }),
  };
  return { held, done, release };
}

async function isWaiting(promise) {
  let settled = false;
  promise.then(
    () => (settled = true),
    () => (settled = true),
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
  return !settled;
}

const outcome = (results) => results.map((result) => result.reason?.name ?? "ok").toSorted();

test("concurrent overlapping schedules and reschedules of one technician: only one wins", async () => {
  await withDatabase(async ({ app }) => {
    const env = postgresEnvironment(app);
    const kit = agenda(env);
    const orders = [await env.open(), await env.open(), await env.open(), await env.open()];
    const scheduled = await Promise.allSettled(orders.map((order) => kit.schedule(order, 1, 2)));
    const rejected = "OverlappingAppointmentError";
    assert.deepEqual(outcome(scheduled), [rejected, rejected, rejected, "ok"]);
    assert.equal((await kit.list({}, { total: true })).total, 1);

    // Dos turnos de ordenes distintas movidos a la vez al mismo hueco.
    const a = await kit.schedule(orders[0], 3, 4);
    const b = await kit.schedule(orders[1], 5, 6);
    const moves = await Promise.allSettled([kit.reschedule(a, 7, 8), kit.reschedule(b, 7.5, 8.5)]);
    assert.deepEqual(outcome(moves), [rejected, "ok"]);

    // Intercambiar horarios a la vez nunca termina en un error de la base.
    const c = await kit.schedule(orders[2], 20, 21);
    const d = await kit.schedule(orders[3], 22, 23);
    const swaps = await Promise.allSettled([kit.reschedule(c, 22, 23), kit.reschedule(d, 20, 21)]);
    assert.deepEqual(outcome(swaps), [rejected, rejected]);
  });
});

test("an overlapping schedule waits for one in progress and then is rejected", async () => {
  await withDatabase(async ({ app }) => {
    const env = postgresEnvironment(app);
    const kit = agenda(env);
    const first = await env.open();
    const second = await env.open();
    const { held, done, release } = holding(env.unitOfWork);
    const scheduling = kit.schedule(first, 1, 2, {}, scope, held);
    let competing;
    try {
      await done;
      competing = failure(kit.schedule(second, 1, 2));
      assert.equal(await isWaiting(competing), true);
    } finally {
      release();
    }
    await scheduling;
    assert.equal(await competing, "OverlappingAppointmentError");
  });
});

test("closing and scheduling are serialized both ways", async () => {
  await withDatabase(async ({ app }) => {
    const env = postgresEnvironment(app);
    const kit = agenda(env);
    const order = await kit.closable();
    let unit = holding(env.unitOfWork);
    const scheduling = kit.schedule(order, 9, 10, {}, scope, unit.held);
    let closing;
    try {
      await unit.done;
      closing = kit.close(order);
      assert.equal(await isWaiting(closing), true);
    } finally {
      unit.release();
    }
    const appointment = await scheduling;
    await closing;
    const saved = await AppointmentQueries.getAppointment(env.unitOfWork, scope, appointment.id);
    assert.equal(saved.status, "cancelled");

    const next = await kit.closable();
    unit = holding(env.unitOfWork);
    const closingFirst = kit.close(next, unit.held);
    let late;
    try {
      await unit.done;
      late = failure(kit.schedule(next, 9, 10));
      assert.equal(await isWaiting(late), true);
    } finally {
      unit.release();
    }
    await closingFirst;
    assert.equal(await late, "OrderClosedError");
  });
});

test("cancelling takes no technician lock, so crossed closes cannot deadlock", async () => {
  await withDatabase(async ({ app }) => {
    const env = postgresEnvironment(app);
    const kit = agenda(env);
    const order = await kit.closable();
    await kit.schedule(order, 9, 10);
    const { held, done, release } = holding(env.unitOfWork);
    const scheduling = kit.schedule(await env.open(), 11, 12, {}, scope, held);
    let closing;
    try {
      await done;
      closing = kit.close(order);
      assert.equal(await isWaiting(closing), false);
    } finally {
      release();
    }
    await Promise.all([scheduling, closing]);
  });
});

test("companies do not block each other and final appointments cannot be rewritten", async () => {
  await withDatabase(async ({ app, admin }) => {
    const env = postgresEnvironment(app);
    const kit = agenda(env);
    const own = await env.open();
    const foreign = await env.open({}, other);
    const first = await kit.schedule(own, 1, 2);
    await kit.schedule(foreign, 1, 2, {}, other);
    await kit.change("completeAppointment", first);
    for (const statement of [
      "update workorder.appointments set place = 'x' where status = 'done'",
      "update workorder.appointments set status = 'scheduled' where status = 'done'",
      "update workorder.appointments set technician_id = 'x'",
      "delete from workorder.appointments",
    ]) {
      await assert.rejects(admin.query(statement), /append-only/, statement);
    }
    await assert.rejects(
      admin.query(
        `insert into workorder.appointments (company_id, id, order_id, technician_id, starts_at,
           ends_at, place, status, version, created_by, created_at, position)
         values ('c2', 'x', $1, 'z', now(), now() + interval '1 hour', 'p', 'scheduled', 1, 'a',
           now(), 99)`,
        [own.id],
      ),
      /foreign key/,
    );
  });
});
