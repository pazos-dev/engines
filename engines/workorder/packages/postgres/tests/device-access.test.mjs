import test from "node:test";
import assert from "node:assert/strict";
import {
  ClosingCommands,
  OutputCommands,
  SecretCommands,
  WorkOrderQueries,
} from "@pazos-dev/workorder-core";

import { fakeCipher } from "../../core/tests/application/secret-cipher.mjs";
import { BUSINESS_TABLES, withDatabase } from "./support/database.mjs";
import { failure, parity } from "./support/parity.mjs";
import { hour, item, other, postgresEnvironment, scope } from "./support/environment.mjs";

const PIN = "7391-Zq";
const NEXT_PIN = "0000-Ww";

/** Ordenes sin lineas, que se cierran con motivo, y los comandos de claves sobre un entorno. */
function deviceAccess(env, cipher = fakeCipher()) {
  const { unitOfWork } = env;
  const change = (order, extra) => ({
    idempotencyKey: env.key(),
    orderId: order.id,
    expectedRevision: order.revision,
    ...extra,
  });
  const set = (order, secret, itemId = "i1", who = scope) =>
    SecretCommands.setSecret(unitOfWork, who, change(order, { itemId, secret }), cipher);
  const read = (order, itemId = "i1", who = scope) =>
    SecretCommands.readSecret(unitOfWork, who, { orderId: order.id, itemId }, cipher);
  const remove = (order, itemId = "i1") =>
    SecretCommands.removeSecret(unitOfWork, scope, change(order, { itemId }));
  const dispose = async (order, id, destination) =>
    (
      await OutputCommands.recordDestination(
        unitOfWork,
        scope,
        change(order, {
          target: { kind: "item", id },
          destination,
          reason: "sin reparar",
        }),
      )
    ).order;
  const close = async (order) =>
    (await ClosingCommands.closeOrder(unitOfWork, scope, change(order, { reason: "nada" }))).order;
  const handOver = async (order, id) =>
    (
      await ClosingCommands.recordHandover(
        unitOfWork,
        scope,
        change(order, { things: [{ kind: "item", id }], receivedBy: "Juan" }),
      )
    ).order;
  const open = (extra) => env.open({ items: [item("i1"), item("i2")], lines: [], ...extra });
  /** Orden cerrada, lista para entregar, con clave en i1. */
  const closed = async (second = "returned_unrepaired") => {
    let order = (await set(await open(), PIN)).order;
    order = (await set(order, NEXT_PIN, "i2")).order;
    order = await dispose(order, "i1", "returned_unrepaired");
    return close(await dispose(order, "i2", second));
  };
  return { cipher, set, read, remove, dispose, close, handOver, open, closed };
}

test("parity: set, replace, read, remove, erase on handover and on close", async () => {
  await parity(async (env) => {
    const access = deviceAccess(env);
    const results = [];
    let order = await access.open();
    const first = await access.set(order, PIN);
    results.push(first, await access.read(first.order));
    order = (await access.set(first.order, NEXT_PIN)).order;
    results.push(await access.read(order));
    results.push(await failure(access.set(first.order, PIN)));
    results.push(await failure(access.set(order, PIN, "nope")));
    results.push(await access.remove(order));
    order = results.at(-1).order;
    results.push(await failure(access.read(order)));
    results.push(await failure(access.remove(order)));

    const closed = await access.closed("scrap");
    results.push(closed, await access.read(closed));
    results.push(await failure(access.read(closed, "i2")));
    results.push(await failure(access.set(closed, PIN)));
    env.at(hour(2));
    const delivered = await access.handOver(closed, "i1");
    results.push(delivered, await failure(access.read(delivered)));
    results.push(await failure(access.read(delivered, "i1", other)));
    results.push(await WorkOrderQueries.history(env.unitOfWork, scope, order.id));
    results.push(await WorkOrderQueries.history(env.unitOfWork, scope, closed.id));
    results.push(await env.messages());
    return results;
  });
});

/** Todas las filas de todas las tablas del schema, como texto. */
async function dump(admin) {
  const rows = [];
  for (const table of BUSINESS_TABLES) {
    const result = await admin.query(`select row_to_json(t)::text as row from ${table} t`);
    rows.push(...result.rows.map((entry) => entry.row));
  }
  return rows.join("\n");
}

const stored = async (admin) =>
  (await admin.query("select item_id, ciphertext from workorder.device_access order by item_id"))
    .rows;

test("only the ciphertext is at rest, in its own table, and erasing leaves no row", async () => {
  await withDatabase(async ({ app, admin }) => {
    const env = postgresEnvironment(app);
    const access = deviceAccess(env);
    const closed = await access.closed();
    await access.read(closed);
    const rows = await stored(admin);
    assert.deepEqual(
      rows.map((row) => row.item_id),
      ["i1", "i2"],
    );
    const everything = await dump(admin);
    for (const value of [PIN, NEXT_PIN]) assert.ok(!everything.includes(value), value);
    for (const { ciphertext } of rows) {
      assert.equal(everything.split(ciphertext).length, 2, "ciphertext stored once");
    }
    await access.handOver(closed, "i1");
    assert.deepEqual(
      (await stored(admin)).map((row) => row.item_id),
      ["i2"],
    );
  });
});

test("a handover that rolls back keeps the secret", async () => {
  await withDatabase(async ({ app, admin }) => {
    const access = deviceAccess(postgresEnvironment(app));
    const closed = await access.closed();
    await failOutbox(admin);
    await assert.rejects(access.handOver(closed, "i1"), /outbox down/);
    assert.equal((await access.read(closed)).secret, PIN);
  });
});

/** Orden cerrada cuya salida deriva de i1: las dos entradas vuelven al cliente y guardan clave. */
async function closedWithOutput(env) {
  const access = deviceAccess(env);
  let order = await access.open({
    outputs: [
      {
        id: "out1",
        kind: "board",
        label: "Placa",
        description: "Reparada",
        itemIds: ["i1"],
        replacesItem: true,
        plannedDestination: "returned_repaired",
      },
    ],
  });
  order = (await access.set(order, PIN)).order;
  order = (await access.set(order, NEXT_PIN, "i2")).order;
  order = await access.dispose(order, "i1", "returned_unrepaired");
  order = await access.dispose(order, "i2", "returned_unrepaired");
  order = (
    await OutputCommands.recordDestination(env.unitOfWork, scope, {
      idempotencyKey: env.key(),
      orderId: order.id,
      expectedRevision: order.revision,
      target: { kind: "output", id: "out1" },
      destination: "returned_repaired",
    })
  ).order;
  const closed = await access.close(order);
  const handOverOutput = () =>
    ClosingCommands.recordHandover(env.unitOfWork, scope, {
      idempotencyKey: env.key(),
      orderId: closed.id,
      expectedRevision: closed.revision,
      things: [{ kind: "output", id: "out1" }],
      receivedBy: "Juan",
    });
  return { access, closed, handOverOutput };
}

const failOutbox = async (admin) => {
  await admin.query(
    `create function workorder.fail_outbox() returns trigger language plpgsql as
     $$ begin raise exception 'outbox down'; end $$`,
  );
  await admin.query(
    `create trigger fail_outbox before insert on workorder.outbox_message
     for each row execute function workorder.fail_outbox()`,
  );
};

test("handing over an output erases the secrets of the items it derives from", async () => {
  await withDatabase(async ({ app, admin }) => {
    const { access, closed, handOverOutput } = await closedWithOutput(postgresEnvironment(app));
    assert.deepEqual(
      (await stored(admin)).map((row) => row.item_id),
      ["i1", "i2"],
    );
    await handOverOutput();
    assert.deepEqual(
      (await stored(admin)).map((row) => row.item_id),
      ["i2"],
    );
    await assert.rejects(access.read(closed, "i1"), { name: "SecretNotFoundError" });
  });
});

test("a handover of a derived output that rolls back keeps the secrets", async () => {
  await withDatabase(async ({ app, admin }) => {
    const { access, closed, handOverOutput } = await closedWithOutput(postgresEnvironment(app));
    const before = await stored(admin);
    await failOutbox(admin);
    await assert.rejects(handOverOutput(), /outbox down/);
    assert.deepEqual(await stored(admin), before);
    assert.equal((await access.read(closed, "i1")).secret, PIN);
  });
});

const settledWithin = async (promise, ms = 300) => {
  let settled = false;
  promise.then(
    () => (settled = true),
    () => (settled = true),
  );
  await new Promise((resolve) => setTimeout(resolve, ms));
  return settled;
};

test("a handover waits for a read in progress and erases after it", async () => {
  await withDatabase(async ({ app, admin }) => {
    const env = postgresEnvironment(app);
    const cipher = fakeCipher();
    const access = deviceAccess(env, cipher);
    const closed = await access.closed();

    let release;
    const held = new Promise((resolve) => (release = resolve));
    let started;
    const decrypting = new Promise((resolve) => (started = resolve));
    const gated = deviceAccess(env, {
      ...cipher,
      decrypt: async (ciphertext, context) => {
        started();
        await held;
        return cipher.decrypt(ciphertext, context);
      },
    });
    const reading = gated.read(closed);
    await decrypting;
    const handing = access.handOver(closed, "i1");
    const overtook = await settledWithin(handing);
    release();
    assert.equal(overtook, false);
    assert.equal((await reading).secret, PIN);
    await handing;
    assert.deepEqual(
      (await stored(admin)).map((row) => row.item_id),
      ["i2"],
    );
  });
});

test("a read waits for a handover in progress and then finds nothing", async () => {
  await withDatabase(async ({ app, admin }) => {
    const env = postgresEnvironment(app);
    const access = deviceAccess(env);
    const closed = await access.closed();
    const blocker = await admin.connect();
    try {
      // La entrega queda detenida al publicar, ya con la orden bloqueada y la clave borrada.
      await blocker.query("begin");
      await blocker.query("lock table workorder.outbox_message in exclusive mode");
      const handing = access.handOver(closed, "i1");
      assert.equal(await settledWithin(handing), false);
      const reading = failure(access.read(closed));
      const overtook = await settledWithin(reading);
      await blocker.query("commit");
      await handing;
      assert.equal(overtook, false);
      assert.equal(await reading, "SecretNotFoundError");
    } finally {
      blocker.release();
    }
    const history = await WorkOrderQueries.history(env.unitOfWork, scope, closed.id);
    assert.ok(!history.some((entry) => entry.operation === "read-item-secret"));
  });
});

test("removing and handing over at once never deadlock: both lock the order first", async () => {
  await withDatabase(async ({ app, admin }) => {
    const access = deviceAccess(postgresEnvironment(app));
    const closed = await access.closed();
    // El borrado queda un rato con su fila tomada, mientras la entrega arranca.
    await admin.query(
      `create function workorder.slow_delete() returns trigger language plpgsql as
       $$ begin perform pg_sleep(0.5); return old; end $$`,
    );
    await admin.query(
      `create trigger slow_delete before delete on workorder.device_access
       for each row execute function workorder.slow_delete()`,
    );
    const removing = failure(access.remove(closed)).catch(() => "ok");
    await new Promise((resolve) => setTimeout(resolve, 150));
    const handing = failure(access.handOver(closed, "i1")).catch(() => "ok");
    assert.deepEqual([await removing, await handing], ["ok", "StaleOrderRevisionError"]);
  });
});

test("only one of two sets of the same revision is stored", async () => {
  await withDatabase(async ({ app }) => {
    const access = deviceAccess(postgresEnvironment(app));
    const order = await access.open();
    const results = await Promise.allSettled([access.set(order, PIN), access.set(order, NEXT_PIN)]);
    const winner = results.findIndex((result) => result.status === "fulfilled");
    assert.deepEqual(results.map((result) => result.reason?.name ?? "ok").toSorted(), [
      "StaleOrderRevisionError",
      "ok",
    ]);
    const saved = results[winner].value.order;
    assert.equal((await access.read(saved)).secret, [PIN, NEXT_PIN][winner]);
  });
});

test("another company neither reads, erases nor hangs a secret on a foreign item", async () => {
  await withDatabase(
    async ({ app, admin }) => {
      const env = postgresEnvironment(app);
      const access = deviceAccess(env);
      const order = (await access.set(await access.open(), PIN)).order;
      await assert.rejects(access.read(order, "i1", other), { name: "OrderNotFoundError" });
      await assert.rejects(access.set(order, NEXT_PIN, "i1", other), {
        name: "OrderNotFoundError",
      });
      const client = await app.connect();
      try {
        await client.query("begin");
        await client.query("select set_config('app.company_id', 'c2', true)");
        const seen = await client.query("select * from workorder.device_access");
        assert.equal(seen.rowCount, 0);
        assert.equal((await client.query("delete from workorder.device_access")).rowCount, 0);
        await assert.rejects(
          client.query(`insert into workorder.device_access values ('c2', $1, 'i1', 'x')`, [
            order.id,
          ]),
          /foreign key/,
        );
        await client.query("rollback");
      } finally {
        client.release();
      }
      assert.equal((await stored(admin)).length, 1);
      assert.equal((await access.read(order)).secret, PIN);
    },
    { max: 1 },
  );
});
