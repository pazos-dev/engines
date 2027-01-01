import test from "node:test";
import assert from "node:assert/strict";
import {
  AuthorizationQueries,
  ClosingCommands,
  ExecutionQueries,
  MaterialQueries,
  NoteCommands,
  NoteQueries,
  OrderNumber,
  OutputCommands,
  WorkOrderCommands,
  WorkOrderQueries,
} from "@pazos-dev/workorder-core";

import { withDatabase } from "./support/database.mjs";
import { failure, parity } from "./support/parity.mjs";
import {
  OPENED,
  customer,
  hour,
  item,
  line,
  open,
  postgresEnvironment,
  scope,
} from "./support/environment.mjs";

test("parity: commands, history and idempotent replay", async () => {
  await parity(async (env) => {
    const { unitOfWork, run, at } = env;
    const results = [];
    const { intake } = await WorkOrderCommands.openIntake(unitOfWork, scope, {
      idempotencyKey: "intake-1",
      customer,
    });
    const input = env.openInput({ intakeId: intake.id, idempotencyKey: "open-1" });
    const opened = await WorkOrderCommands.openOrder(unitOfWork, scope, input);
    results.push(intake, opened);
    results.push(await WorkOrderCommands.openOrder(unitOfWork, scope, input));
    results.push(
      await failure(
        WorkOrderCommands.openOrder(unitOfWork, scope, { ...input, description: "otra" }),
      ),
    );
    let order = opened.order;
    at(hour(1));
    order = await run("addItem", order, { item: item("i2") });
    order = await run("addLine", order, { line: line("l2") });
    order = await run("setLineItems", order, { lineId: "l2", itemIds: ["i2"] });
    order = await run("assignLine", order, { lineId: "l1", assignees: ["tec"] });
    order = await run("checkLineStep", order, { lineId: "l1", stepId: "s1", done: true });
    order = await run("changeLineScope", order, { lineId: "l1", scope: { description: "Nueva" } });
    order = await run("cancelLine", order, { lineId: "l2", reason: "no" });
    order = await run("reschedule", order, { promisedAt: hour(300), reason: "demora" });
    results.push(order);
    results.push(await failure(run("addLine", { ...order, revision: 1 }, { line: line("l3") })));
    // Sin lineas activas se puede destinar y reabrir sin autorizaciones.
    const send = (command, extra) =>
      command({
        idempotencyKey: env.key(),
        orderId: order.id,
        expectedRevision: order.revision,
        ...extra,
      });
    order = (
      await send((change) => OutputCommands.recordDestination(unitOfWork, scope, change), {
        target: { kind: "item", id: "i1" },
        destination: "returned_unrepaired",
        reason: "sin arreglo",
      })
    ).order;
    results.push(order);
    results.push(
      await failure(
        send((change) => ClosingCommands.reopenOrder(unitOfWork, scope, change), { reason: "x" }),
      ),
    );

    const added = await NoteCommands.addNote(unitOfWork, scope, {
      idempotencyKey: "note-1",
      orderId: order.id,
      kind: "diagnosis",
      text: "corto",
      lineId: "l1",
      attachmentIds: ["doc-1"],
    });
    at(hour(2));
    const correction = {
      idempotencyKey: "note-2",
      orderId: order.id,
      noteId: added.note.id,
      expectedVersion: 1,
      text: "corto en la placa",
    };
    results.push(added, await NoteCommands.correctNote(unitOfWork, scope, correction));
    results.push(await NoteCommands.correctNote(unitOfWork, scope, correction));
    results.push(
      await failure(
        NoteCommands.correctNote(unitOfWork, scope, { ...correction, idempotencyKey: "note-3" }),
      ),
    );
    await NoteCommands.addNote(unitOfWork, scope, {
      idempotencyKey: "note-4",
      orderId: order.id,
      kind: "note",
      text: "llamar",
    });
    results.push(await NoteQueries.listNotes(unitOfWork, scope, order.id));
    results.push(await NoteQueries.getNote(unitOfWork, scope, order.id, added.note.id));
    results.push(await WorkOrderQueries.getOrder(unitOfWork, scope, order.id));
    results.push(await WorkOrderQueries.getOrderByNumber(unitOfWork, scope, 1000));
    results.push(await WorkOrderQueries.getOrder(unitOfWork, scope, "missing"));
    results.push(await WorkOrderQueries.history(unitOfWork, scope, order.id));
    results.push(await WorkOrderQueries.intakeHistory(unitOfWork, scope, intake.id));
    results.push(await WorkOrderQueries.history(unitOfWork, scope, "missing"));
    results.push(await WorkOrderQueries.waitedTime(unitOfWork, scope, order.id));
    return results;
  });
});

test("parity: list filters, order and cursor", async () => {
  await parity(async (env) => {
    const { unitOfWork, run, at } = env;
    const { intake } = await WorkOrderCommands.openIntake(unitOfWork, scope, {
      idempotencyKey: "intake-1",
      customer,
    });
    const orders = [];
    for (const promised of [hour(10), hour(20), hour(30)]) {
      orders.push(await env.open({ promisedAt: promised }));
    }
    orders.push(await env.open({ intakeId: intake.id }));
    orders.push(
      await env.open({
        type: "internal",
        customer: undefined,
        lines: [],
        items: [item("i1", "scrap")],
        promisedAt: hour(5),
      }),
    );
    await run("cancelLine", orders[1], { lineId: "l1", reason: "no" });
    // Cada estado tecnico que se puede lograr por comandos o sembrando el agregado.
    const seeded = open({ id: "seed", number: new OrderNumber(5000), lines: [line("a")] });
    const statuses = [
      seeded,
      seeded.constructor.rehydrate({
        ...storedSeed("hold", 5001),
        lines: [storedLine("a", "on_hold"), storedLine("b", "done")],
      }),
      seeded.constructor.rehydrate({
        ...storedSeed("progress", 5002),
        lines: [storedLine("a", "done"), storedLine("b", "pending")],
      }),
      seeded.constructor.rehydrate({
        ...storedSeed("done", 5003),
        lines: [storedLine("a", "done"), storedLine("b", "cancelled")],
      }),
      seeded.constructor.rehydrate({
        ...storedSeed("closed", 5004),
        lines: [storedLine("a", "done")],
        closures: [{ at: hour(1).getTime(), actorId: "ana" }],
      }),
    ];
    await unitOfWork.run(scope, async (tx) => {
      for (const order of statuses) await tx.orders.insert(order);
    });
    at(hour(15));

    const filters = [
      {},
      { type: "internal" },
      { partyId: customer.partyId },
      { partyId: "nobody" },
      { intakeId: intake.id },
      { originalOrderId: "none" },
      { technicalStatus: "open" },
      { technicalStatus: "cancelled" },
      { technicalStatus: "on_hold" },
      { technicalStatus: "in_progress" },
      { technicalStatus: "done" },
      { overdue: true },
      { overdue: false },
      { maxRemainingMs: 5 * 3600000 },
      { maxRemainingMs: Number.MAX_SAFE_INTEGER },
      { maxRemainingMs: -Number.MAX_SAFE_INTEGER },
      { type: "customer", overdue: false, technicalStatus: "open" },
    ];
    const results = [];
    for (const filter of filters) {
      const pages = [];
      let cursor;
      do {
        const page = await WorkOrderQueries.listOrders(unitOfWork, scope, filter, {
          limit: 2,
          total: true,
          ...(cursor === undefined ? {} : { cursor }),
        });
        pages.push(page);
        cursor = page.nextCursor;
      } while (cursor !== undefined);
      results.push(pages);
    }
    return results;
  });
});

const storedSeed = (id, number) => ({
  id,
  number,
  type: "customer",
  customer,
  items: [item("i1")],
  lines: [],
  outputs: [],
  closures: [],
  handovers: [],
  openedAt: OPENED,
  openedBy: "ana",
  promisedAt: hour(100),
  deadlineChanges: [],
  revision: 1,
});

const storedLine = (id, status) => ({
  id,
  description: "Trabajo",
  quantity: "1",
  itemIds: [],
  steps: [],
  assignees: [],
  materials: [],
  status,
  revision: 1,
  ...(status === "on_hold" || status === "cancelled" ? { reason: "motivo" } : {}),
  ...(status === "on_hold" ? { heldFrom: "authorized" } : {}),
  holds: status === "on_hold" ? [{ from: hour(1).getTime() }] : [],
  executedQuantity: status === "done" ? "1" : "0",
  consumption: [],
  unpublishedFacts: [],
});

test("ports of T9.8 fail with a named error and leave nothing behind", async () => {
  await withDatabase(async ({ app, admin }) => {
    const env = postgresEnvironment(app);
    const { unitOfWork } = env;
    const unavailable = "PersistenceNotAvailableError";
    const internal = env.openInput({
      type: "internal",
      customer: undefined,
      items: [item("i1", "scrap")],
    });
    assert.equal(
      await failure(WorkOrderCommands.openOrder(unitOfWork, scope, internal)),
      unavailable,
    );
    const rows = await admin.query(
      `select (select count(*) from workorder.orders) + (select count(*) from workorder.history)
            + (select count(*) from workorder.order_counters)
            + (select count(*) from workorder.idempotency_keys) as total`,
    );
    assert.equal(rows.rows[0].total, "0");

    const order = await env.open();
    for (const queries of [AuthorizationQueries, ExecutionQueries, MaterialQueries]) {
      const list = Object.getOwnPropertyNames(queries).find((name) => name.startsWith("list"));
      assert.equal(await failure(queries[list](unitOfWork, scope, order.id)), unavailable);
    }
    await unitOfWork.run(scope, async (tx) => {
      for (const port of [tx.authorizations, tx.executions, tx.materialFacts]) {
        await assert.rejects(port.insert({}), { name: unavailable });
        await assert.rejects(port.listByOrder({}), { name: unavailable });
      }
      for (const port of [tx.executions, tx.materialFacts]) {
        await assert.rejects(port.findById({}), { name: unavailable });
      }
      await assert.rejects(tx.outbox.enqueue({}), { name: unavailable });
    });
  });
});

test("runRead is a read-only transaction", async () => {
  await withDatabase(async ({ app }) => {
    const { unitOfWork } = postgresEnvironment(app);
    await assert.rejects(
      unitOfWork.runRead(scope, (tx) => tx.numbers.next()),
      /read-only transaction/,
    );
  });
});
