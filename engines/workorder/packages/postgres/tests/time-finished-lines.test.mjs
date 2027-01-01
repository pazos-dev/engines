/** Corte de cronometros al terminar una linea: paridad y concurrencia (S26). */
import test from "node:test";
import assert from "node:assert/strict";
import * as core from "@pazos-dev/workorder-core";

import { withDatabase } from "./support/database.mjs";
import { parity } from "./support/parity.mjs";
import { hour, line, postgresEnvironment, scope } from "./support/environment.mjs";

const { TimeCommands, TimeQueries, WorkOrderQueries } = core;

function timing(env) {
  const command = async (name, input) =>
    (await TimeCommands[name](env.unitOfWork, scope, { idempotencyKey: env.key(), ...input }))
      .entry;
  const start = (order, technicianId = "tec", lineId = "l1") =>
    command("startTimer", { orderId: order.id, lineId, technicianId });
  const pause = (entry) =>
    command("pauseTimer", { entryId: entry.id, expectedVersion: entry.version });
  const list = () => TimeQueries.listTimeEntries(env.unitOfWork, scope, {}, { total: true });
  return { start, pause, list };
}

test("parity: a line that finishes stops its running and paused timers", async () => {
  await parity(async (env) => {
    const { unitOfWork, at } = env;
    const kit = timing(env);
    const order = await env.open({ lines: [line("l1"), line("l2")] });
    await kit.start(order);
    const paused = await kit.start(order, "eva");
    await kit.start(order, "tec", "l2");
    at(hour(1));
    await kit.pause(paused);
    at(hour(2));
    await env.run("cancelLine", order, { lineId: "l1", reason: "no" });
    const listed = await kit.list();
    assert.deepEqual(
      listed.items.map((entry) => entry.status),
      ["stopped", "stopped", "running"],
    );
    return [
      listed,
      await TimeQueries.orderTime(unitOfWork, scope, order.id),
      await WorkOrderQueries.history(unitOfWork, scope, order.id),
    ];
  });
});

test("parity: the command is audited before its automatic stops, at one instant", async () => {
  await parity(async (env) => {
    const kit = timing(env);
    const order = await env.open();
    await kit.start(order);
    await kit.start(order, "eva");
    env.at(hour(2));
    env.tick();
    await env.run("cancelLine", order, { lineId: "l1", reason: "no" });
    const history = await WorkOrderQueries.history(env.unitOfWork, scope, order.id);
    const [command, ...stopped] = history.slice(-3);
    assert.equal(command.operation, "cancel-line");
    assert.deepEqual(
      stopped.map((record) => [record.operation, record.at]),
      [
        ["stop-timer", command.at],
        ["stop-timer", command.at],
      ],
    );
    const { items } = await kit.list();
    assert.deepEqual(
      items.map((entry) => entry.periods.at(-1).to),
      [command.at, command.at],
    );
    return history;
  });
});

test("a line cancellation that waits for a start stops that timer, at a later instant", async () => {
  await withDatabase(async ({ app, admin }) => {
    const env = postgresEnvironment(app);
    const kit = timing(env);
    const order = await env.open();
    env.at(hour(1));
    // Cronometro insertado por otra transaccion que tiene la orden bloqueada, como startTimer.
    const blocker = await admin.connect();
    let cancelling;
    try {
      await blocker.query("begin");
      await blocker.query("select 1 from workorder.orders for no key update");
      await blocker.query(
        `insert into workorder.time_entries (company_id, id, order_id, line_id, technician_id,
           source, status, version, periods, counted_ms, open_since, created_by, created_at,
           position)
         values ('c1', 't1', $1, 'l1', 'tec', 'stopwatch', 'running', 1, $2, 0, $3,
           'ana', $3, 1)`,
        [order.id, JSON.stringify([{ from: hour(2).getTime() }]), hour(2)],
      );
      cancelling = env.run("cancelLine", order, { lineId: "l1", reason: "no" });
      let settled = false;
      cancelling.then(
        () => (settled = true),
        () => (settled = true),
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(settled, false);
      // La hora del corte se lee con la orden ya bloqueada, no al empezar el comando.
      env.at(hour(3));
      await blocker.query("commit");
    } finally {
      blocker.release();
    }
    await cancelling;
    const [stopped] = (await kit.list()).items;
    assert.deepEqual(
      [stopped.status, stopped.periods],
      ["stopped", [{ from: hour(2).toISOString(), to: hour(3).toISOString() }]],
    );
    const history = await WorkOrderQueries.history(env.unitOfWork, scope, order.id);
    assert.deepEqual(
      history.slice(-2).map((record) => [record.operation, record.at]),
      [
        ["cancel-line", hour(3).toISOString()],
        ["stop-timer", hour(3).toISOString()],
      ],
    );
  });
});
