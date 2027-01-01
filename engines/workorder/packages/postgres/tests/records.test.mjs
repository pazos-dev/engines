import test from "node:test";
import assert from "node:assert/strict";
import {
  Authorization,
  Execution,
  ExecutionCommands,
  ExecutionId,
  MaterialFact,
  MaterialFactId,
  OrderId,
} from "@pazos-dev/workorder-core";

import { BUSINESS_TABLES, withDatabase } from "./support/database.mjs";
import { failure, parity } from "./support/parity.mjs";
import {
  hour,
  item,
  line,
  other,
  postgresEnvironment,
  qty,
  scope,
  snapshot,
} from "./support/environment.mjs";

const authorization = (orderId, id = "a1") =>
  Authorization.decide({
    id,
    orderId,
    decision: "approved",
    decidedBy: "cliente",
    channel: "phone",
    lines: [{ lineId: "l1", revision: 1 }],
    at: hour(1),
    actorId: "ana",
  });
const execution = (orderId, id = "e1") =>
  Execution.create({
    id,
    orderId,
    lineId: "l1",
    quantity: qty("0.250"),
    effectiveAt: hour(1),
    actorId: "tec",
    recordedAt: hour(2),
    lineRevision: 1,
    // La clave foranea exige una autorizacion guardada: la de las pruebas que la insertan.
    authorizationId: id === "e1" ? "a1" : id,
  });
const materialFact = (orderId, id = "f1") =>
  MaterialFact.create({
    id,
    orderId,
    lineId: "l1",
    kind: "used",
    materialRef: "flux",
    quantity: qty("12345678901234567890.000000000001"),
    unit: "ml",
    actorId: "tec",
    recordedAt: hour(2),
  });

const message = (extra = {}) => ({
  producer: "workorder",
  messageId: "m1",
  topic: "t",
  companyId: "c1",
  aggregateId: "o",
  idempotencyKey: "k1",
  payloadVersion: 1,
  payload: { payloadVersion: 1, nested: { list: [1] } },
  ...extra,
});

const PORTS = [
  ["authorizations", authorization],
  ["executions", execution],
  ["materialFacts", materialFact],
];

test("parity: records are unique by id, keep their order and cannot be altered from outside", async () => {
  await parity(async (env) => {
    const { unitOfWork } = env;
    const order = await env.open();
    const results = [];
    for (const [port, build] of PORTS) {
      await unitOfWork.run(scope, async (tx) => {
        results.push(await tx[port].insert(build(order.id, "z")));
        results.push(await tx[port].insert(build(order.id, "a")));
        results.push(await tx[port].insert(build(order.id, "z")));
        results.push((await tx[port].listByOrder(new OrderId(order.id))).map(snapshot));
        results.push(await tx[port].listByOrder(new OrderId("missing")));
      });
    }
    await unitOfWork.runRead(scope, async (tx) => {
      results.push(snapshot(await tx.executions.findById(new ExecutionId("a"))));
      results.push(snapshot(await tx.materialFacts.findById(new MaterialFactId("z"))));
      results.push(await tx.executions.findById(new ExecutionId("none")));
    });
    await unitOfWork.run(other, async (tx) => {
      results.push(await tx.materialFacts.findById(new MaterialFactId("z")));
      results.push(await tx.authorizations.listByOrder(new OrderId(order.id)));
    });
    return results;
  });
});

test("parity: outbox envelope validation, uniqueness, rollback and deep copies", async () => {
  await parity(async (env) => {
    const { unitOfWork } = env;
    const enqueue = (value, who = scope) => unitOfWork.run(who, (tx) => tx.outbox.enqueue(value));
    const results = [];
    const original = message();
    await enqueue(original);
    original.payload.nested.list.push(2);
    for (const invalid of [
      { companyId: "c2" },
      { producer: "" },
      { messageId: "" },
      { topic: 3 },
      { aggregateId: "" },
      { idempotencyKey: "" },
      { payloadVersion: 0 },
      { payloadVersion: 1.5 },
      { payload: [] },
      { payload: null },
      { payload: { payloadVersion: 2 } },
    ]) {
      const value = message({ messageId: "m2", idempotencyKey: "k2", ...invalid });
      results.push(await failure(enqueue(value)));
    }
    results.push(await failure(enqueue(message({ idempotencyKey: "k9" }))));
    results.push(await failure(enqueue(message({ messageId: "m9" }))));
    // Otro topic o producer, u otra empresa, no chocan.
    await enqueue(message({ messageId: "m3", topic: "t2" }));
    await enqueue(message({ producer: "p2", idempotencyKey: "k3" }));
    await enqueue(message({ companyId: "c2" }), other);
    // El duplicado rechazado no aborta la transaccion, y un fallo posterior no deja mensaje.
    await unitOfWork.run(scope, async (tx) => {
      results.push(await failure(tx.outbox.enqueue(message())));
      await tx.outbox.enqueue(message({ messageId: "m4", idempotencyKey: "k4" }));
    });
    results.push(
      await failure(
        unitOfWork.run(scope, async (tx) => {
          await tx.outbox.enqueue(message({ messageId: "m5", idempotencyKey: "k5" }));
          throw new RangeError("boom");
        }),
      ),
    );
    const listed = await env.messages();
    assert.equal(Object.isFrozen(listed[0].payload), true);
    listed[0].createdAt.setTime(0);
    results.push(await env.messages(), await env.messages(other));
    return results;
  });
});

test("a concurrent repetition of the same fact replays instead of failing", async () => {
  await withDatabase(async ({ app }) => {
    const env = postgresEnvironment(app);
    let order = await env.open({
      type: "internal",
      customer: undefined,
      items: [item("i1", "scrap")],
      lines: [line()],
    });
    order = await env.run("startLine", order, { lineId: "l1" });
    const results = await Promise.all(
      ["x", "y"].map((idempotencyKey) =>
        ExecutionCommands.recordExecution(env.unitOfWork, scope, {
          idempotencyKey,
          orderId: order.id,
          expectedRevision: order.revision,
          lineId: "l1",
          executionId: "same",
          quantity: qty("1"),
          effectiveAt: hour(1),
        }),
      ),
    );
    assert.deepEqual(results.map((result) => result.status).toSorted(), ["applied", "replayed"]);
    assert.deepEqual(results[0].execution, results[1].execution);
    assert.equal((await env.messages()).length, 1);
  });
});

test("authorizations, executions and material facts are append-only and denied without scope", async () => {
  await withDatabase(async ({ app, admin }) => {
    const env = postgresEnvironment(app);
    const order = await env.open();
    await env.unitOfWork.run(scope, async (tx) => {
      for (const [port, build] of PORTS) await tx[port].insert(build(order.id));
      await tx.outbox.enqueue(message());
    });
    for (const table of ["authorizations", "executions", "material_facts"]) {
      for (const statement of [
        `update workorder.${table} set actor_id = 'x'`,
        `delete from workorder.${table}`,
      ]) {
        await assert.rejects(admin.query(statement), /append-only/, statement);
      }
      await assert.rejects(app.query(`delete from workorder.${table}`), /permission denied/);
    }
    for (const table of BUSINESS_TABLES) {
      const { rows } = await app.query(`select count(*)::int as total from ${table}`);
      assert.equal(rows[0].total, 0, table);
    }
  });
});
