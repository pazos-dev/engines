import test from "node:test";
import assert from "node:assert/strict";
import {
  MaterialCommands,
  MaterialQueries,
  NoteCommands,
  OrderNumber,
  OutputCommands,
  WorkOrderCommands,
  WorkOrderQueries,
} from "@pazos-dev/workorder-core";

import { withDatabase } from "./support/database.mjs";
import {
  customer,
  hour,
  item,
  line,
  open,
  other,
  postgresEnvironment,
  qty,
  scope,
} from "./support/environment.mjs";

const outcome = (results) =>
  results.map((result) => (result.status === "fulfilled" ? "ok" : result.reason.name)).toSorted();

test("concurrent claims of one output leave a single winner", async () => {
  await withDatabase(async ({ app }) => {
    const env = postgresEnvironment(app);
    let source = await env.open();
    const rounds = 5;
    for (let round = 0; round < rounds; round += 1) {
      source = (
        await OutputCommands.addOutput(env.unitOfWork, scope, {
          idempotencyKey: env.key(),
          orderId: source.id,
          expectedRevision: source.revision,
          output: {
            id: `out${round}`,
            kind: "board",
            label: "Placa",
            description: "Reparada",
            itemIds: ["i1"],
            replacesItem: true,
            plannedDestination: "to_stock",
          },
        })
      ).order;
    }
    const targets = [await env.open(), await env.open()];
    for (let round = 0; round < rounds; round += 1) {
      const origin = { orderId: source.id, outputId: `out${round}` };
      const results = await Promise.allSettled(
        targets.map((order) =>
          env.run("addItem", order, { item: { ...item(`n${round}`), origin } }),
        ),
      );
      assert.deepEqual(outcome(results), ["OriginAlreadyUsedError", "ok"]);
      for (const [index, result] of results.entries()) {
        if (result.status === "fulfilled") targets[index] = result.value;
      }
    }
    for (const target of targets) {
      const saved = await WorkOrderQueries.getOrder(env.unitOfWork, scope, target.id);
      assert.equal(saved.revision, target.revision);
      const history = await WorkOrderQueries.history(env.unitOfWork, scope, target.id);
      assert.equal(history.length, saved.revision);
    }
  });
});

test("concurrent openings get distinct correlative numbers per company", async () => {
  await withDatabase(async ({ app }) => {
    const env = postgresEnvironment(app);
    const opened = await Promise.all([
      ...Array.from({ length: 10 }, () => env.open()),
      ...Array.from({ length: 3 }, () => env.open({}, other)),
    ]);
    const numbers = (slice) => slice.map((order) => order.number).toSorted((a, b) => a - b);
    assert.deepEqual(
      numbers(opened.slice(0, 10)),
      Array.from({ length: 10 }, (_, index) => 1000 + index),
    );
    assert.deepEqual(numbers(opened.slice(10)), [1000, 1001, 1002]);
  });
});

test("only one of two writers of the same revision wins", async () => {
  await withDatabase(async ({ app }) => {
    const env = postgresEnvironment(app);
    const order = await env.open();
    for (let round = 0; round < 5; round += 1) {
      const current = await WorkOrderQueries.getOrder(env.unitOfWork, scope, order.id);
      const results = await Promise.allSettled(
        ["a", "b"].map((id) => env.run("addLine", current, { line: line(`${id}-${round}`) })),
      );
      assert.deepEqual(outcome(results), ["StaleOrderRevisionError", "ok"]);
      const saved = await WorkOrderQueries.getOrder(env.unitOfWork, scope, order.id);
      assert.equal(saved.revision, current.revision + 1);
      assert.equal(saved.lines.length, current.lines.length + 1);
    }
    const history = await WorkOrderQueries.history(env.unitOfWork, scope, order.id);
    assert.equal(history.length, 6);
  });
});

test("the same idempotency key has a single effect", async () => {
  await withDatabase(async ({ app, admin }) => {
    const env = postgresEnvironment(app);
    const input = env.openInput();
    const results = await Promise.all(
      Array.from({ length: 4 }, () => WorkOrderCommands.openOrder(env.unitOfWork, scope, input)),
    );
    assert.deepEqual(results.map((result) => result.status).toSorted(), [
      "applied",
      "replayed",
      "replayed",
      "replayed",
    ]);
    for (const result of results) assert.deepEqual(result.order, results[0].order);
    const counted = await admin.query(
      `select (select count(*)::int from workorder.orders) as orders,
              (select count(*)::int from workorder.history) as history,
              (select last_number::int from workorder.order_counters) as last`,
    );
    assert.deepEqual(counted.rows[0], { orders: 1, history: 1, last: 1000 });
  });
});

test("a rolled back command leaves no key and no number behind", async () => {
  await withDatabase(async ({ app }) => {
    const env = postgresEnvironment(app);
    const input = env.openInput({ promisedAt: hour(-1) });
    await assert.rejects(WorkOrderCommands.openOrder(env.unitOfWork, scope, input), {
      name: "OrderPromisedBeforeOpeningError",
    });
    const retried = await WorkOrderCommands.openOrder(env.unitOfWork, scope, {
      ...input,
      promisedAt: hour(1),
    });
    assert.equal(retried.status, "applied");
    assert.equal(retried.order.number, 1000);
  });
});

test("a rework never links to an original that was reopened under it", async () => {
  await withDatabase(async ({ app }) => {
    const env = postgresEnvironment(app);
    const original = open({ id: "orig", items: [], description: "d", place: "p" }).close({
      reason: "sin lineas",
      at: hour(1),
      actorId: "ana",
    });
    await env.unitOfWork.run(scope, (tx) => tx.orders.insert(original));
    const rework = open({ id: "rework", original, number: new OrderNumber(1001) });
    const reopened = original.reopen({ reason: "volvio", at: hour(2), actorId: "ana" });

    // La reapertura queda sin confirmar mientras se intenta ligar el retrabajo.
    let release;
    const held = new Promise((resolve) => (release = resolve));
    let written;
    const wrote = new Promise((resolve) => (written = resolve));
    const reopening = env.unitOfWork.run(scope, async (tx) => {
      assert.equal(await tx.orders.update(reopened, original.revision), true);
      written();
      await held;
    });
    await wrote;
    const linking = env.unitOfWork.run(scope, (tx) => tx.orders.insert(rework));
    const settled = Promise.allSettled([linking]);
    await new Promise((resolve) => setTimeout(resolve, 200));
    release();
    await reopening;
    assert.deepEqual(outcome(await settled), ["OriginalOrderNotClosedError"]);
    const found = await env.unitOfWork.runRead(scope, (tx) =>
      tx.orders.list({ originalOrderId: "orig" }, 10),
    );
    assert.deepEqual(found, []);
  });
});

test("concurrent corrections of the same note version keep a single new version", async () => {
  await withDatabase(async ({ app }) => {
    const env = postgresEnvironment(app);
    const order = await env.open({ customer });
    const { note } = await NoteCommands.addNote(env.unitOfWork, scope, {
      idempotencyKey: "n1",
      orderId: order.id,
      kind: "note",
      text: "uno",
    });
    const results = await Promise.allSettled(
      ["a", "b"].map((key) =>
        NoteCommands.correctNote(env.unitOfWork, scope, {
          idempotencyKey: key,
          orderId: order.id,
          noteId: note.id,
          expectedVersion: 1,
          text: key,
        }),
      ),
    );
    assert.deepEqual(outcome(results), ["StaleNoteVersionError", "ok"]);
  });
});

test("concurrent reversals of one consumption never exceed it", async () => {
  await withDatabase(async ({ app }) => {
    const env = postgresEnvironment(app);
    let order = await env.open();
    const record = (current, factId, kind, quantity, extra = {}) =>
      MaterialCommands.recordMaterialFact(env.unitOfWork, scope, {
        idempotencyKey: env.key(),
        orderId: current.id,
        expectedRevision: current.revision,
        lineId: "l1",
        factId,
        kind,
        materialRef: "flux",
        unit: "ml",
        quantity: qty(quantity),
        ...extra,
      });
    order = (await record(order, "f0", "used", "1")).order;
    const reversal = (current, id) =>
      record(current, id, "returned", "1", { reversesFactId: "f0" });
    const results = await Promise.allSettled(["a", "b"].map((id) => reversal(order, id)));
    assert.deepEqual(outcome(results), ["StaleOrderRevisionError", "ok"]);
    const winner = results.find((result) => result.status === "fulfilled").value;
    await assert.rejects(reversal(winner.order, "c"), { name: "ReturnExceedsConsumptionError" });
    const facts = await MaterialQueries.listMaterialFacts(env.unitOfWork, scope, order.id);
    assert.equal(facts.length, 2);
  });
});

test("a consumption still unpublished cannot be rejected and nothing is written", async () => {
  await withDatabase(async ({ app }) => {
    const env = postgresEnvironment(app);
    let order = await env.open();
    const input = (factId, kind, extra = {}) => ({
      idempotencyKey: env.key(),
      orderId: order.id,
      expectedRevision: order.revision,
      lineId: "l1",
      factId,
      kind,
      materialRef: "flux",
      unit: "ml",
      quantity: qty("1"),
      ...extra,
    });
    const record = (...args) =>
      MaterialCommands.recordMaterialFact(env.unitOfWork, scope, input(...args));
    order = (await record("f1", "used")).order;
    const stored = async () => ({
      order: await WorkOrderQueries.getOrder(env.unitOfWork, scope, order.id),
      history: await WorkOrderQueries.history(env.unitOfWork, scope, order.id),
      facts: await MaterialQueries.listMaterialFacts(env.unitOfWork, scope, order.id),
      messages: await env.messages(),
    });
    const before = await stored();
    await assert.rejects(record("f2", "rejected", { reversesFactId: "f1" }), {
      name: "InvalidMaterialReversalError",
    });
    assert.deepEqual(await stored(), before);
  });
});
