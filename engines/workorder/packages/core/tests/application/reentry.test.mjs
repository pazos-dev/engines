import test from "node:test";
import assert from "node:assert/strict";
import * as core from "../../dist/index.js";
import { qty } from "../domain/fixtures.mjs";
import { closing, output, thing } from "./closing-support.mjs";
import { hour, item, line, scope } from "./support.mjs";
import { fakeCipher } from "./secret-cipher.mjs";

const OUT = "ThingNotReenteredError";

/** Motor con reingreso, claves y tiempo. */
function reentry() {
  const e = closing();
  const reenter = async (order, things = [thing()], broughtBy = "Juan") =>
    (
      await core.ClosingCommands.recordReentry(e.unitOfWork, scope, {
        idempotencyKey: e.key(),
        orderId: order.id,
        expectedRevision: order.revision,
        things,
        broughtBy,
      })
    ).order;
  const setSecret = async (order, itemId = "i1") =>
    (
      await core.SecretCommands.setSecret(
        e.unitOfWork,
        scope,
        {
          idempotencyKey: e.key(),
          orderId: order.id,
          expectedRevision: order.revision,
          itemId,
          secret: "1234",
        },
        fakeCipher(),
      )
    ).order;
  const startTimer = (order, lineId) =>
    core.TimeCommands.startTimer(e.unitOfWork, scope, {
      idempotencyKey: e.key(),
      orderId: order.id,
      lineId,
      technicianId: "tec",
    });
  const execute = (order, lineId) =>
    e.send("ExecutionCommands", "recordExecution", order, {
      lineId,
      executionId: `x-${e.key()}`,
      quantity: qty("1"),
      effectiveAt: hour(1),
    });
  const material = (order, lineId, kind, extra = {}) =>
    e.send("MaterialCommands", "recordMaterialFact", order, {
      lineId,
      factId: `f-${e.key()}`,
      kind,
      materialRef: "flux",
      quantity: qty("1"),
      unit: "ml",
      ...extra,
    });
  /** Dos entradas entregadas y la orden reabierta. */
  const delivered = async (things = [thing("i1")], extra = {}) => {
    let order = await e.closable({
      items: [item("i1"), item("i2")],
      lines: [line("l1", { itemIds: ["i1"] })],
      ...extra,
    });
    order = await e.dispose(order, thing("i2"), "returned_repaired");
    for (const made of extra.outputs ?? []) {
      order = await e.dispose(order, thing(made.id, "output"), "returned_repaired");
    }
    return e.reopen(await e.handOver(await e.close(order), things));
  };
  /** Lineas nuevas autorizadas: sobre i1, sobre i2 y sin entradas. */
  const withLines = async (order) => {
    let next = order;
    for (const [id, itemIds] of [
      ["on1", ["i1"]],
      ["on2", ["i2"]],
      ["any", []],
    ]) {
      next = await e.run("addLine", next, { line: line(id, { itemIds }) });
      next = await e.authorize(next.id, id);
    }
    return next;
  };
  return { ...e, reenter, setSecret, startTimer, execute, material, delivered, withLines };
}

test("S35: work on a thing that is out needs its re-entry, other work goes on", async () => {
  const e = reentry();
  let order = await e.withLines(await e.delivered());
  await e.rejects(order, () => e.run("startLine", order, { lineId: "on1" }), OUT);
  await e.rejects(order, () => e.startTimer(order, "on1"), OUT);
  await e.rejects(order, () => e.material(order, "on1", "used"), OUT);
  await e.rejects(order, () => e.material(order, "on1", "discarded"), OUT);
  await e.rejects(order, () => e.setSecret(order, "i1"), OUT);
  // Lo demas sigue adentro, y no todas las cosas salieron.
  order = await e.run("startLine", order, { lineId: "on2" });
  order = await e.run("startLine", order, { lineId: "any" });
  order = await e.setSecret(order, "i2");
  order = await e.reenter(order);
  order = await e.run("startLine", order, { lineId: "on1" });
  await e.startTimer(order, "on1");
  order = await e.material(order, "on1", "used");
  order = await e.setSecret(order, "i1");
  order = await e.execute(order, "on1");
  assert.equal(order.lines.find((entry) => entry.id === "on1").status, "done");
});

test("S35: execution, completion, resume and timers of a running line stop at a thing that is out", async () => {
  const e = reentry();
  let order = await e.withLines(await e.delivered([thing("i1")]));
  order = await e.reenter(order);
  order = await e.run("startLine", order, { lineId: "on1" });
  const paused = await e.startTimer(order, "on1");
  const entry = { entryId: paused.entry.id };
  const time = (command, version) =>
    core.TimeCommands[command](e.unitOfWork, scope, {
      idempotencyKey: e.key(),
      ...entry,
      expectedVersion: version,
    });
  await time("pauseTimer", 1);
  // La linea pasa a trabajar sobre una cosa entregada despues de haber empezado.
  order = await e.run("startLine", order, { lineId: "any" });
  order = await e.run("holdLine", order, { lineId: "any", reason: "r" });
  order = await e.run("changeLineScope", order, { lineId: "l1", scope: { quantity: qty("2") } });
  order = await e.run("cancelLine", order, { lineId: "l1", reason: "no" });
  order = await e.run("cancelLine", order, { lineId: "on2", reason: "no" });
  order = await e.run("setLineItems", order, { lineId: "on1", itemIds: ["i2"] });
  order = await e.run("setLineItems", order, { lineId: "any", itemIds: ["i1"] });
  assert.equal(order.lines.find((candidate) => candidate.id === "any").status, "on_hold");
  await time("stopTimer", 2);
  order = await e.run("cancelLine", order, { lineId: "on1", reason: "no" });
  order = await e.run("cancelLine", order, { lineId: "any", reason: "no" });
  order = await e.dispose(order, thing(), "returned_repaired", "sin terminar");
  order = await e.dispose(order, thing("i2"), "returned_repaired", "sin terminar");
  order = await e.close(order);
  order = await e.reopen(await e.handOver(order, [thing("i1")]));
  order = await e.run("addLine", order, { line: line("l9", { itemIds: ["i2"] }) });
  order = await e.authorize(order.id, "l9");
  order = await e.run("startLine", order, { lineId: "l9" });
  order = await e.run("holdLine", order, { lineId: "l9", reason: "r" });
  order = await e.run("setLineItems", order, { lineId: "l9", itemIds: ["i1"] });
  await e.rejects(order, () => e.run("resumeLine", order, { lineId: "l9" }), OUT);
  order = await e.run("setLineItems", order, { lineId: "l9", itemIds: ["i2"] });
  order = await e.run("resumeLine", order, { lineId: "l9" });
  const running = await e.startTimer(order, "l9");
  order = await e.run("setLineItems", order, { lineId: "l9", itemIds: ["i1"] });
  await e.rejects(order, () => e.execute(order, "l9"), OUT);
  await core.TimeCommands.pauseTimer(e.unitOfWork, scope, {
    idempotencyKey: e.key(),
    entryId: running.entry.id,
    expectedVersion: 1,
  });
  await e.rejects(
    order,
    () =>
      core.TimeCommands.resumeTimer(e.unitOfWork, scope, {
        idempotencyKey: e.key(),
        entryId: running.entry.id,
        expectedVersion: 2,
      }),
    OUT,
  );
  order = await e.run("setLineItems", order, { lineId: "l9", itemIds: ["i2"] });
  order = await e.run("changeLineScope", order, { lineId: "l9", scope: { quantity: qty("2") } });
  order = await e.authorize(order.id, "l9");
  order = await e.run("startLine", order, { lineId: "l9" });
  order = await e.execute(order, "l9");
  order = await e.run("changeLineScope", order, { lineId: "l9", scope: { quantity: qty("1") } });
  order = await e.authorize(order.id, "l9");
  order = await e.run("setLineItems", order, { lineId: "l9", itemIds: ["i2", "i1"] });
  await e.rejects(order, () => e.run("startLine", order, { lineId: "l9" }), OUT);
  order = await e.run("setLineItems", order, { lineId: "l9", itemIds: ["i2"] });
  order = await e.run("startLine", order, { lineId: "l9" });
  order = await e.run("setLineItems", order, { lineId: "l9", itemIds: ["i1"] });
  await e.rejects(order, () => e.run("completeLine", order, { lineId: "l9" }), OUT);
});

test("S35: a line without items stops only when every thing of the order is out", async () => {
  const e = reentry();
  let order = await e.withLines(await e.delivered([thing("i1"), thing("i2")]));
  await e.rejects(order, () => e.run("startLine", order, { lineId: "any" }), OUT);
  await e.rejects(order, () => e.material(order, "any", "used"), OUT);
  await e.rejects(order, () => e.startTimer(order, "any"), OUT);
  order = await e.reenter(order, [thing("i2")]);
  order = await e.run("startLine", order, { lineId: "any" });
  await e.rejects(order, () => e.run("startLine", order, { lineId: "on1" }), OUT);
});

test("S35: notes, time corrections and material compensations do not need a re-entry", async () => {
  const e = reentry();
  let order = await e.open({ lines: [line("l1", { itemIds: ["i1"] })] });
  order = await e.authorize(order.id, "l1");
  order = await e.run("startLine", order, { lineId: "l1" });
  const timer = await e.startTimer(order, "l1");
  order = await e.material(order, "l1", "used", { factId: "u1" });
  order = await e.execute(order, "l1");
  order = await e.dispose(order, thing(), "returned_repaired");
  order = await e.handOver(await e.close(order), [thing()]);
  // Un consumo que llega tarde con la orden cerrada se sigue registrando (R5).
  order = await e.material(order, "l1", "used");
  order = await e.reopen(order);
  order = await e.material(order, "l1", "returned", { reversesFactId: "u1" });
  e.at(hour(5));
  await core.NoteCommands.addNote(e.unitOfWork, scope, {
    idempotencyKey: e.key(),
    orderId: order.id,
    kind: "note",
    text: "correccion",
  });
  await core.TimeCommands.correctTime(e.unitOfWork, scope, {
    idempotencyKey: e.key(),
    entryId: timer.entry.id,
    expectedVersion: 2,
    periods: [{ from: hour(0), to: hour(1) }],
    reason: "mal cargado",
  });
});

test("S35: handing a thing over again needs its re-entry, and the cycle repeats", async () => {
  const e = reentry();
  let order = await e.close(await e.delivered([thing("i1")]));
  await e.rejects(order, () => e.handOver(order, [thing("i1")]), OUT);
  await e.rejects(order, () => e.handOver(order, [thing("i2"), thing("i1")]), OUT);
  order = await e.handOver(order, [thing("i2")]);
  order = await e.reenter(order, [thing("i1")], "Ana Perez");
  order = await e.handOver(order, [thing("i1")]);
  await e.rejects(order, () => e.handOver(order, [thing("i1")]), "AlreadyHandedOverError");
  // Vuelve y se va dentro del mismo cierre.
  order = await e.reenter(order, [thing("i1")]);
  order = await e.handOver(order, [thing("i1")]);
  assert.equal(order.handovers.length, 4);
  assert.deepEqual(
    order.reentries.map((entry) => [entry.things, entry.broughtBy, entry.receivedBy]),
    [
      [[thing("i1")], "Ana Perez", "ana"],
      [[thing("i1")], "Juan", "ana"],
    ],
  );
  assert.equal(typeof order.reentries[0].at, "string");
});

test("S35: handing over an output takes its items out; bringing the output back returns them", async () => {
  const e = reentry();
  const made = output("out1");
  let order = await e.withLines(await e.delivered([thing("out1", "output")], { outputs: [made] }));
  await e.rejects(order, () => e.run("startLine", order, { lineId: "on1" }), OUT);
  await e.rejects(order, () => e.setSecret(order, "i1"), OUT);
  const byOutput = await e.reenter(order, [thing("out1", "output")]);
  await e.run("startLine", byOutput, { lineId: "on1" });

  const f = reentry();
  order = await f.delivered([thing("out1", "output")], { outputs: [made] });
  order = await f.reenter(order, [thing("i1")]);
  order = await f.setSecret(order, "i1");
  // La salida sigue afuera aunque su entrada haya vuelto.
  order = await f.close(order);
  await f.rejects(order, () => f.handOver(order, [thing("out1", "output")]), OUT);
  order = await f.handOver(order, [thing("i1")]);
});

test("S35: a re-entry names distinct things that are out, and who brought them", async () => {
  const e = reentry();
  const order = await e.delivered([thing("i1")]);
  const bad = (things, broughtBy, name) =>
    e.rejects(order, () => e.reenter(order, things, broughtBy), name);
  await bad([thing("i2")], "Juan", "ThingNotOutError");
  await bad([thing("i1"), thing("i2")], "Juan", "ThingNotOutError");
  await bad([thing("nope")], "Juan", "UnknownOrderItemError");
  await bad([thing("i1"), thing("i1")], "Juan", "InvalidReentryError");
  await bad([], "Juan", "InvalidReentryError");
  await bad([{ kind: "x", id: "i1" }], "Juan", "InvalidReentryError");
  await bad([thing("i1")], " ", "InvalidReentryError");
  await bad([,], "Juan", "InvalidReentryError");
  const back = await e.reenter(order);
  await e.rejects(back, () => e.reenter(back), "ThingNotOutError");
  await assert.rejects(e.reenter(order), { name: "StaleOrderRevisionError" });
});

test("S35: a re-entry is idempotent, audited, publishes nothing and is also accepted closed", async () => {
  const e = reentry();
  const order = await e.handOver(await e.close(await e.closable()), [thing()]);
  const input = {
    idempotencyKey: "back",
    orderId: order.id,
    expectedRevision: order.revision,
    things: [thing()],
    broughtBy: "Juan",
  };
  const messages = e.messages().length;
  const send = (extra = {}) =>
    core.ClosingCommands.recordReentry(e.unitOfWork, scope, { ...input, ...extra });
  const first = await send();
  assert.equal(first.status, "applied");
  assert.equal(first.order.closed, true);
  assert.equal(first.order.revision, order.revision + 1);
  assert.deepEqual(await send(), { status: "replayed", order: first.order });
  await assert.rejects(send({ broughtBy: "Otro" }), { name: "IdempotencyKeyConflictError" });
  assert.equal(e.messages().length, messages);
  const history = await e.history(order.id);
  assert.equal(history.filter((entry) => entry.operation === "record-reentry").length, 1);
  const last = history.at(-1);
  assert.deepEqual(
    [last.actorId, last.details.broughtBy, last.details.things, typeof last.details.reentryId],
    ["ana", "Juan", [thing()], "string"],
  );
  assert.equal(first.order.handovers.length, 1);
});

const part = (id = "part1", extra = {}) => output(id, { replacesItem: false, ...extra });

test("S35: an output with source items declares whether it replaces them", async () => {
  const e = reentry();
  const order = await e.open();
  for (const replacesItem of [undefined, "yes", 1, null]) {
    await e.rejects(
      order,
      () => e.addOutput(order, output("x", { replacesItem })),
      "InvalidOutputError",
    );
  }
  await e.rejects(
    order,
    () => e.addOutput(order, output("x", { itemIds: [], replacesItem: true })),
    "InvalidOutputError",
  );
  let next = await e.addOutput(order, output("whole"));
  next = await e.addOutput(next, part());
  next = await e.addOutput(next, output("new", { itemIds: [] }));
  next = await e.addOutput(next, output("other", { itemIds: [], replacesItem: false }));
  assert.deepEqual(
    next.outputs.map((entry) => entry.replacesItem),
    [true, false, false, false],
  );
  const added = (await e.history(order.id)).filter((entry) => entry.operation === "add-output");
  assert.deepEqual(
    added.map((entry) => entry.details.output.replacesItem),
    [true, false, undefined, false],
  );
});

test("S35: handing over a part takes nothing out and keeps the device secret", async () => {
  const e = reentry();
  let order = await e.open({ lines: [line("l1", { itemIds: ["i1"] })], outputs: [part()] });
  order = await e.setSecret(order);
  order = await e.finish(order);
  order = await e.dispose(order, thing(), "returned_repaired");
  order = await e.dispose(order, thing("part1", "output"), "returned_repaired");
  order = await e.handOver(await e.close(order), [thing("part1", "output")]);
  const read = () =>
    core.SecretCommands.readSecret(
      e.unitOfWork,
      scope,
      { orderId: order.id, itemId: "i1" },
      fakeCipher(),
    );
  assert.equal((await read()).secret, "1234");
  await e.rejects(
    order,
    () => e.reenter(order, [thing("part1", "output")].concat(thing())),
    "ThingNotOutError",
  );
  let open = await e.reopen(order);
  open = await e.run("addLine", open, { line: line("l2", { itemIds: ["i1"] }) });
  open = await e.authorize(open.id, "l2");
  open = await e.run("startLine", open, { lineId: "l2" });
  open = await e.execute(open, "l2");
  open = await e.setSecret(open);
  open = await e.handOver(await e.close(open), [thing()]);
  await assert.rejects(read(), { name: "SecretNotFoundError" });
  assert.deepEqual(
    e
      .published("workorder.order-closed")
      .at(-1)
      .outputs.map((entry) => entry.replacesItem),
    [false],
  );
});

test("S35: a replacement of a delivered item is not handed over until the item re-enters", async () => {
  for (const reopenedFirst of [true, false]) {
    const e = reentry();
    let order = await e.closable({ outputs: reopenedFirst ? [] : [output()] });
    if (!reopenedFirst) {
      order = await e.dispose(order, thing("out1", "output"), "returned_repaired");
    }
    order = await e.handOver(await e.close(order), [thing()]);
    if (reopenedFirst) {
      order = await e.addOutput(await e.reopen(order), output());
      order = await e.dispose(order, thing("out1", "output"), "returned_repaired");
      order = await e.close(order);
    }
    await e.rejects(order, () => e.handOver(order, [thing("out1", "output")]), OUT);
    order = await e.reenter(order);
    order = await e.handOver(order, [thing("out1", "output")]);
    // Ya salio otra vez, como reemplazo: en el mismo cierre cuenta como ya entregada.
    const again = reopenedFirst ? OUT : "AlreadyHandedOverError";
    await e.rejects(order, () => e.handOver(order, [thing()]), again);
  }
});

test("S35: outputs of an absent equipment do not count as present, independent ones do", async () => {
  const e = reentry();
  let order = await e.withLines(await e.delivered([thing("i1"), thing("i2")]));
  order = await e.addOutput(order, output("whole"));
  await e.rejects(order, () => e.run("startLine", order, { lineId: "any" }), OUT);
  await e.rejects(order, () => e.material(order, "any", "used"), OUT);
  order = await e.addOutput(order, output("cable", { itemIds: [] }));
  await e.run("startLine", order, { lineId: "any" });
});
