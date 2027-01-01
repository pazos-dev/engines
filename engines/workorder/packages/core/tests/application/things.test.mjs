import test from "node:test";
import assert from "node:assert/strict";
import * as core from "../../dist/index.js";
import { closing, output, thing } from "./closing-support.mjs";
import { OPENED, PROMISED, customer, item, scope } from "./support.mjs";

const CLOSED = "workorder.order-closed";
const STOCKED = "workorder.output-to-stock";

test("S19: outputs carry kind and label in DTOs, queries, history and the stock event", async () => {
  const e = closing();
  const extra = { kind: "board", label: "Placa A", itemIds: [], plannedDestination: "to_stock" };
  let order = await e.open({ lines: [], outputs: [output("out1", extra)] });
  order = await e.addOutput(
    order,
    output("out2", { kind: "part", label: "Parlante", replacesItem: false }),
  );
  const carried = (outputs) => outputs.map(({ kind, label }) => [kind, label]);
  const expected = [
    ["board", "Placa A"],
    ["part", "Parlante"],
  ];
  assert.deepEqual(carried(order.outputs), expected);
  assert.equal(order.outputs[0].description, "Placa reparada");
  assert.deepEqual(carried((await e.get(order.id)).outputs), expected);
  const [opened, added] = await e.history(order.id);
  assert.deepEqual(carried(opened.details.outputs), [expected[0]]);
  assert.deepEqual(carried([added.details.output]), [expected[1]]);

  order = await e.dispose(order, thing(), "scrap", "sin arreglo");
  order = await e.dispose(order, thing("out1", "output"), "to_stock");
  order = await e.dispose(order, thing("out2", "output"), "returned_repaired");
  await e.close(order, { reason: "listo" });
  const [stocked] = e.published(STOCKED);
  assert.deepEqual([stocked.kind, stocked.label], expected[0]);
  assert.equal(stocked.description, "Placa reparada");
});

test("S19: an output without a valid kind or label is rejected like an item", async () => {
  const e = closing();
  const order = await e.open();
  for (const bad of [
    { kind: undefined },
    { kind: " " },
    { kind: 3 },
    { label: undefined },
    { label: "" },
  ]) {
    await e.rejects(order, () => e.addOutput(order, output("x", bad)), "InvalidOutputError");
    await assert.rejects(e.open({ outputs: [output("x", bad)] }), { name: "InvalidOutputError" });
  }
});

test("S20: every input item declares its planned destination at openOrder and addItem", async () => {
  const e = closing();
  const order = await e.open();
  const unplanned = { id: "i9", kind: "board", label: "Placa" };
  await e.rejects(
    order,
    () => e.run("addItem", order, { item: unplanned }),
    "InvalidDestinationError",
  );
  await assert.rejects(e.open({ items: [item(), unplanned] }), { name: "InvalidDestinationError" });
  assert.equal((await e.open()).number, order.number + 1);

  const inHouse = await e.open({
    type: "internal",
    customer: undefined,
    items: [item("i1", "scrap")],
    lines: [],
  });
  for (const kind of ["returned_repaired", "retained_sale"]) {
    await e.rejects(
      inHouse,
      () => e.run("addItem", inHouse, { item: item("i2", kind) }),
      "DestinationNotAllowedError",
    );
    await assert.rejects(
      e.open({ type: "internal", customer: undefined, items: [item("i1", kind)] }),
      { name: "DestinationNotAllowedError" },
    );
  }
});

test("R6: ids containing separators never collide in outbox message identities", async () => {
  const orderIds = ["phone", "phone:parts"];
  let ids = 0;
  const store = core.createMemoryWorkOrderStore({
    clock: { now: () => new Date(OPENED.getTime()) },
    idGenerator: { newId: () => orderIds.shift() ?? `id-${(ids += 1)}` },
  });
  let keys = 0;
  const send = async (command, order, extra) =>
    (
      await command(store.unitOfWork, scope, {
        idempotencyKey: `k${(keys += 1)}`,
        orderId: order.id,
        expectedRevision: order.revision,
        ...extra,
      })
    ).order;
  for (const outputId of ["parts:speaker", "speaker"]) {
    let { order } = await core.WorkOrderCommands.openOrder(store.unitOfWork, scope, {
      idempotencyKey: `open-${outputId}`,
      type: "customer",
      customer,
      items: [item()],
      outputs: [output(outputId, { itemIds: [], plannedDestination: "to_stock" })],
      promisedAt: PROMISED,
    });
    const { recordDestination } = core.OutputCommands;
    order = await send(recordDestination, order, {
      target: thing(),
      destination: "scrap",
      reason: "r",
    });
    order = await send(recordDestination, order, {
      target: thing(outputId, "output"),
      destination: "to_stock",
    });
    await send(core.ClosingCommands.closeOrder, order, { reason: "listo" });
  }
  const messages = store.listOutboxMessages(scope);
  assert.equal(messages.filter(({ topic }) => topic === STOCKED).length, 2);
  assert.equal(new Set(messages.map(({ messageId }) => messageId)).size, messages.length);
  assert.equal(new Set(messages.map((m) => m.idempotencyKey)).size, messages.length);
});

test("R6: a failed stock enqueue rolls the whole close back and the same key retries it", async () => {
  const e = closing();
  let order = await e.closable({
    outputs: [output("out1", { itemIds: [], plannedDestination: "to_stock" })],
  });
  order = await e.dispose(order, thing("out1", "output"), "to_stock");
  const enqueued = [];
  const broken = {
    run: (who, work) =>
      e.unitOfWork.run(who, (tx) =>
        work({
          ...tx,
          outbox: {
            ...tx.outbox,
            enqueue: async (message) => {
              if (message.topic === STOCKED) throw new Error("outbox down");
              enqueued.push(message.topic);
              return tx.outbox.enqueue(message);
            },
          },
        }),
      ),
    runRead: e.unitOfWork.runRead,
  };
  const input = { idempotencyKey: "close-1", orderId: order.id, expectedRevision: order.revision };
  const snapshot = async () => ({
    order: await e.get(order.id),
    history: await e.history(order.id),
    messages: e.messages(),
  });
  const before = await snapshot();

  await assert.rejects(core.ClosingCommands.closeOrder(broken, scope, input), /outbox down/);
  assert.deepEqual(enqueued, [CLOSED]);
  assert.deepEqual(await snapshot(), before);
  assert.equal(before.order.closed, false);

  const retried = await core.ClosingCommands.closeOrder(e.unitOfWork, scope, input);
  assert.equal(retried.status, "applied");
  assert.equal(retried.order.revision, order.revision + 1);
  assert.equal(retried.order.closures.length, 1);
  assert.equal(e.published(CLOSED).length, 1);
  assert.equal(e.published(STOCKED).length, 1);
});
