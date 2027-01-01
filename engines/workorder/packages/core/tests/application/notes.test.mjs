import test from "node:test";
import assert from "node:assert/strict";
import * as core from "../../dist/index.js";
import { OPENED, engine, hour, item, line, named, other, scope } from "./support.mjs";

/** Motor con una orden abierta y atajos para sus notas. */
async function setup() {
  const e = engine();
  const order = await e.open({ items: [item("i1")], lines: [line("l1")] });
  let requests = 0;
  const nextRequest = () => `note-request-${(requests += 1)}`;
  const addInput = (extra = {}) => ({
    idempotencyKey: nextRequest(),
    orderId: order.id,
    kind: "note",
    text: "Llega mojado",
    ...extra,
  });
  const add = async (extra, who = scope) =>
    (await core.NoteCommands.addNote(e.unitOfWork, who, addInput(extra))).note;
  const correctInput = (note, extra = {}) => ({
    idempotencyKey: nextRequest(),
    orderId: order.id,
    noteId: note.id,
    expectedVersion: note.version,
    text: "Llega seco",
    ...extra,
  });
  const correct = async (note, extra, who = scope) =>
    (await core.NoteCommands.correctNote(e.unitOfWork, who, correctInput(note, extra))).note;
  const list = (who = scope, orderId = order.id) =>
    core.NoteQueries.listNotes(e.unitOfWork, who, orderId);
  const read = (noteId, who = scope, orderId = order.id) =>
    core.NoteQueries.getNote(e.unitOfWork, who, orderId, noteId);
  /** Nada de notas ni historial cambia cuando la operacion se rechaza. */
  const rejected = async (operation, name) => {
    const before = [await list(), await e.history(order.id)];
    await assert.rejects(operation, named(name));
    assert.deepEqual([await list(), await e.history(order.id)], before);
  };
  return { e, order, addInput, add, correctInput, correct, list, read, rejected };
}

for (const kind of ["note", "diagnosis"]) {
  test(`adds a ${kind} as version 1 with author, time and attachment ids`, async () => {
    const t = await setup();
    t.e.at(hour(2));
    const note = await t.add({ kind, attachmentIds: ["doc-1", "doc-2"] });

    assert.deepEqual(note, {
      id: note.id,
      orderId: t.order.id,
      kind,
      version: 1,
      versions: [
        {
          version: 1,
          text: "Llega mojado",
          attachmentIds: ["doc-1", "doc-2"],
          actorId: "ana",
          at: hour(2).toISOString(),
        },
      ],
    });
    assert.deepEqual(await t.read(note.id), note);
    assert.deepEqual(await t.list(), [note]);
    const entry = (await t.e.history(t.order.id)).at(-1);
    assert.deepEqual(
      [entry.operation, entry.actorId, entry.at, entry.revision],
      ["add-note", "ana", hour(2).toISOString(), 1],
    );
    assert.deepEqual(
      [entry.details.noteId, entry.details.version, entry.details.text],
      [note.id, 1, "Llega mojado"],
    );
  });
}

test("targets a line or an item of the order", async () => {
  const t = await setup();
  const onLine = await t.add({ lineId: "l1" });
  const onItem = await t.add({ itemId: "i1" });

  assert.deepEqual([onLine.lineId, onLine.itemId], ["l1", undefined]);
  assert.deepEqual([onItem.itemId, onItem.lineId], ["i1", undefined]);
  assert.deepEqual(await t.list(), [onLine, onItem]);
});

test("rejects a target the order does not have, or two targets", async () => {
  const t = await setup();
  await t.rejected(() => t.add({ lineId: "nope" }), "UnknownOrderLineError");
  await t.rejected(() => t.add({ itemId: "nope" }), "UnknownOrderItemError");
  await t.rejected(() => t.add({ lineId: "l1", itemId: "i1" }), "InvalidNoteTargetError");
});

test("rejects an unknown kind, blank text and invalid attachment ids", async () => {
  const t = await setup();
  const note = await t.add();
  await t.rejected(() => t.add({ kind: "memo" }), "InvalidNoteKindError");
  for (const text of ["  ", undefined, 3]) {
    await t.rejected(() => t.add({ text }), "InvalidNoteTextError");
    await t.rejected(() => t.correct(note, { text }), "InvalidNoteTextError");
  }
  for (const attachmentIds of ["doc-1", [""], [1], [,]]) {
    await t.rejected(() => t.add({ attachmentIds }), "InvalidNoteAttachmentError");
    await t.rejected(() => t.correct(note, { attachmentIds }), "InvalidNoteAttachmentError");
  }
});

test("a correction adds a version and keeps the previous ones visible", async () => {
  const t = await setup();
  const first = await t.add({ kind: "diagnosis", lineId: "l1", attachmentIds: ["doc-1"] });
  t.e.at(hour(3));
  const second = await t.correct(first, { attachmentIds: ["doc-2"] }, { ...scope, actorId: "leo" });
  const third = await t.correct(second, { text: "Placa en corto" });

  assert.deepEqual([second.kind, second.lineId, second.version], ["diagnosis", "l1", 2]);
  assert.deepEqual(third.versions.slice(0, 2), second.versions);
  assert.deepEqual(second.versions[0], first.versions[0]);
  assert.deepEqual(second.versions[1], {
    version: 2,
    text: "Llega seco",
    attachmentIds: ["doc-2"],
    actorId: "leo",
    at: hour(3).toISOString(),
  });
  assert.deepEqual(third.versions[2].attachmentIds, []);
  assert.deepEqual(await t.read(first.id), third);
  assert.deepEqual(await t.list(), [third]);
  const entry = (await t.e.history(t.order.id)).at(-1);
  assert.deepEqual(
    [entry.operation, entry.details.noteId, entry.details.version],
    ["correct-note", first.id, 3],
  );
});

test("notes never change the order or its revision", async () => {
  const t = await setup();
  const before = await t.e.get(t.order.id);
  await t.correct(await t.add({ lineId: "l1" }));

  assert.deepEqual(await t.e.get(t.order.id), before);
});

test("a correction requires the current expectedVersion", async () => {
  const t = await setup();
  const first = await t.add();
  await t.correct(first);
  for (const expectedVersion of [1, 3, undefined]) {
    await t.rejected(() => t.correct(first, { expectedVersion }), "StaleNoteVersionError");
  }
});

test("only one of two concurrent corrections wins", async () => {
  const t = await setup();
  const first = await t.add();
  const results = await Promise.allSettled([t.correct(first), t.correct(first)]);

  assert.deepEqual(results.map((r) => r.status).toSorted(), ["fulfilled", "rejected"]);
  assert.equal((await t.read(first.id)).version, 2);
});

test("rejects unknown orders and notes, and a note of another order", async () => {
  const t = await setup();
  const note = await t.add();
  const second = await t.e.open();

  await t.rejected(() => t.add({ orderId: "nope" }), "OrderNotFoundError");
  await t.rejected(() => t.correct(note, { orderId: "nope" }), "OrderNotFoundError");
  await t.rejected(() => t.correct(note, { noteId: "nope" }), "NoteNotFoundError");
  await t.rejected(() => t.correct(note, { orderId: second.id }), "NoteNotFoundError");
  assert.equal(await t.read("nope"), null);
  assert.equal(await t.read(note.id, scope, second.id), null);
  assert.deepEqual(await t.list(scope, second.id), []);
  assert.equal(await t.list(scope, "nope"), null);
});

for (const command of ["addNote", "correctNote"]) {
  test(`${command} replays a retry and conflicts on a different payload`, async () => {
    const t = await setup();
    const input = command === "addNote" ? t.addInput() : t.correctInput(await t.add());
    const call = (extra = {}) =>
      core.NoteCommands[command](t.e.unitOfWork, scope, { ...input, ...extra });
    const first = await call();
    const entries = await t.e.history(t.order.id);
    t.e.at(hour(5));
    const again = await call();

    assert.deepEqual([first.status, again.status], ["applied", "replayed"]);
    assert.deepEqual(again.note, first.note);
    assert.equal((await t.list()).length, 1);
    await t.rejected(() => call({ text: "otra" }), "IdempotencyKeyConflictError");
    assert.deepEqual(await t.e.history(t.order.id), entries);
  });
}

test("needs the actorId and isolates companies", async () => {
  const t = await setup();
  const note = await t.add();

  await t.rejected(() => t.add({}, { companyId: "c1" }), "ActorRequiredError");
  await t.rejected(() => t.add({}, other), "OrderNotFoundError");
  await t.rejected(() => t.correct(note, {}, other), "OrderNotFoundError");
  assert.equal(await t.read(note.id, other), null);
  assert.equal(await t.list(other), null);
});

test("what is returned cannot alter what is stored", async () => {
  const t = await setup();
  const note = await t.add({ attachmentIds: ["doc-1"] });
  const stored = structuredClone(note);
  for (const read of [note, await t.read(note.id), (await t.list())[0]]) {
    read.versions[0].attachmentIds.push("x");
    read.versions[0].text = "x";
    read.versions.length = 0;
  }

  assert.deepEqual(await t.read(note.id), stored);
});

test("captures the input once, before any wait", async () => {
  const t = await setup();
  const attachmentIds = ["doc-1"];
  const input = t.addInput({ attachmentIds, lineId: "l1" });
  const hidden = Object.defineProperties(
    {},
    Object.fromEntries(Object.entries(input).map(([name, value]) => [name, { value }])),
  );
  const pending = core.NoteCommands.addNote(t.e.unitOfWork, scope, hidden);
  attachmentIds.push("late");
  const { note } = await pending;
  const change = t.correctInput(note, { attachmentIds });
  const correcting = core.NoteCommands.correctNote(t.e.unitOfWork, scope, change);
  change.text = "late";
  attachmentIds.push("later");
  const corrected = (await correcting).note;

  assert.deepEqual([note.lineId, note.versions[0].attachmentIds], ["l1", ["doc-1"]]);
  assert.equal(corrected.versions[1].text, "Llega seco");
  assert.deepEqual(corrected.versions[1].attachmentIds, ["doc-1", "late"]);
  const entry = (await t.e.history(t.order.id)).at(-1);
  assert.deepEqual(entry.details.attachmentIds, ["doc-1", "late"]);
});

test("copies the clock instant", async () => {
  const shared = new Date(OPENED.getTime());
  const store = core.createMemoryWorkOrderStore({ clock: { now: () => shared } });
  const { order } = await core.WorkOrderCommands.openOrder(
    store.unitOfWork,
    scope,
    engine().openInput(),
  );
  const { note } = await core.NoteCommands.addNote(store.unitOfWork, scope, {
    idempotencyKey: "n1",
    orderId: order.id,
    kind: "note",
    text: "uno",
  });
  shared.setTime(hour(9).getTime());
  const read = await core.NoteQueries.getNote(store.unitOfWork, scope, order.id, note.id);

  assert.equal(read.versions[0].at, OPENED.toISOString());
});

test("S23: the note repository only appends, keeping every stored version", async () => {
  const t = await setup();
  const first = await t.add({ kind: "diagnosis" });
  const current = await t.correct(first);
  const content = { text: "rewritten", actorId: scope.actorId, at: hour(2) };
  const append = (expected) =>
    t.e.unitOfWork.run(scope, (tx) =>
      tx.notes.appendVersion(new core.NoteId(first.id), content, expected),
    );

  assert.equal(await append(first.version), false);
  assert.deepEqual(await t.read(first.id), current);
  assert.equal(await append(current.version), true);
  const after = await t.read(first.id);
  assert.equal(after.kind, "diagnosis");
  assert.deepEqual(after.versions.slice(0, 2), current.versions);
});

test("S23: a lost append race does not claim a current version", async () => {
  const t = await setup();
  const first = await t.add();
  const racing = {
    run: (who, work) =>
      t.e.unitOfWork.run(who, (tx) =>
        work({ ...tx, notes: { ...tx.notes, appendVersion: async () => false } }),
      ),
    runRead: (who, work) => t.e.unitOfWork.runRead(who, work),
  };
  await assert.rejects(
    core.NoteCommands.correctNote(racing, scope, {
      idempotencyKey: "race",
      orderId: t.order.id,
      noteId: first.id,
      expectedVersion: first.version,
      text: "late",
    }),
    { name: "StaleNoteVersionError", message: "note version 1 is no longer current" },
  );
});
