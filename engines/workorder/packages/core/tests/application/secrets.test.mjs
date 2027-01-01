import test from "node:test";
import assert from "node:assert/strict";
import * as core from "../../dist/index.js";
import { closing, output, thing } from "./closing-support.mjs";
import { fakeCipher } from "./secret-cipher.mjs";
import { OPENED, hour, item, line, other, scope } from "./support.mjs";

const PIN = "7391-Zq";
const NEXT_PIN = "0000-Ww";

function setup() {
  const e = closing();
  const cipher = fakeCipher();
  const setInput = (order, secret = PIN, itemId = "i1", extra = {}) => ({
    idempotencyKey: e.key(),
    orderId: order.id,
    expectedRevision: order.revision,
    itemId,
    secret,
    ...extra,
  });
  const set = async (order, secret, itemId, who = scope) =>
    (
      await core.SecretCommands.setSecret(
        e.unitOfWork,
        who,
        setInput(order, secret, itemId),
        cipher,
      )
    ).order;
  const read = async (order, itemId = "i1", who = scope) =>
    (await core.SecretCommands.readSecret(e.unitOfWork, who, { orderId: order.id, itemId }, cipher))
      .secret;
  const remove = async (order, itemId = "i1") =>
    (
      await core.SecretCommands.removeSecret(e.unitOfWork, scope, {
        idempotencyKey: e.key(),
        orderId: order.id,
        expectedRevision: order.revision,
        itemId,
      })
    ).order;
  /** Orden terminada con dos entradas y una clave en cada una. */
  const twoThings = async (second = "returned_repaired") => {
    let order = await e.open({
      items: [item("i1"), item("i2", second)],
      lines: [line("l1")],
    });
    order = await set(order, PIN, "i1");
    order = await set(order, NEXT_PIN, "i2");
    order = await e.finish(order);
    order = await e.dispose(order, thing("i1"), "returned_repaired");
    return e.dispose(order, thing("i2"), second);
  };
  const missing = (order, itemId) =>
    assert.rejects(read(order, itemId), { name: "SecretNotFoundError" });
  return { ...e, cipher, setInput, set, read, remove, twoThings, missing };
}

/** Nada de la clave, ni en claro ni cifrada, en lo que el motor expone. */
async function assertHidden(e, cipher, values) {
  const sealed = [];
  for (const [kind, context] of cipher.calls) {
    if (kind !== "encrypt") continue;
    for (const value of values) sealed.push(await fakeCipher().encrypt(value, context));
  }
  const text = JSON.stringify(e);
  for (const value of [...values, ...sealed]) assert.ok(!text.includes(value), value);
}

test("secrets: set stores it for the item, replace changes it and both move the revision", async () => {
  const e = setup();
  const order = await e.open();
  const first = await e.set(order);
  assert.equal(first.revision, order.revision + 1);
  assert.equal(await e.read(first), PIN);
  const second = await e.set(first, NEXT_PIN);
  assert.equal(second.revision, first.revision + 1);
  assert.equal(await e.read(second), NEXT_PIN);
  assert.deepEqual(e.cipher.calls[0], [
    "encrypt",
    { companyId: "c1", orderId: order.id, itemId: "i1" },
  ]);
  const history = await e.history(order.id);
  const sets = history.filter((entry) => entry.operation === "set-item-secret");
  assert.deepEqual(
    sets.map((entry) => [entry.actorId, entry.revision, entry.details.itemId]),
    [
      ["ana", first.revision, "i1"],
      ["ana", second.revision, "i1"],
    ],
  );
});

test("secrets: remove erases it and removing what is not there is rejected", async () => {
  const e = setup();
  const order = await e.set(await e.open());
  const removed = await e.remove(order);
  assert.equal(removed.revision, order.revision + 1);
  await e.missing(removed);
  assert.equal((await e.history(order.id)).at(-1).operation, "remove-item-secret");
  await e.rejects(removed, () => e.remove(removed), "SecretNotFoundError");
});

test("secrets: every read is audited with actor and time and is never replayed", async () => {
  const e = setup();
  const order = await e.set(await e.open());
  e.at(hour(2));
  await e.read(order);
  e.at(hour(3));
  await e.read(order, "i1", { companyId: "c1", actorId: "tec" });
  const reads = (await e.history(order.id)).filter(
    (entry) => entry.operation === "read-item-secret",
  );
  assert.deepEqual(
    reads.map(({ actorId, at, revision, details }) => ({ actorId, at, revision, details })),
    [
      {
        actorId: "ana",
        at: hour(2).toISOString(),
        revision: order.revision,
        details: { itemId: "i1" },
      },
      {
        actorId: "tec",
        at: hour(3).toISOString(),
        revision: order.revision,
        details: { itemId: "i1" },
      },
    ],
  );
  assert.equal((await e.get(order.id)).revision, order.revision);
  await e.rejects(order, () => e.read(order, "i1", { companyId: "c1" }), "ActorRequiredError");
  await e.rejects(order, () => e.read(order, "nope"), "UnknownOrderItemError");
  await e.rejects(order, () => e.read({ id: "missing" }, "i1"), "OrderNotFoundError");
});

test("secrets: neither plaintext nor ciphertext leaves through anything but the read", async () => {
  const e = setup();
  let order = await e.open();
  order = await e.set(order);
  const result = await core.SecretCommands.setSecret(
    e.unitOfWork,
    scope,
    e.setInput(order, NEXT_PIN),
    e.cipher,
  );
  assert.deepEqual(Object.keys(result).toSorted(), ["order", "status"]);
  await e.read(result.order);
  await assertHidden(
    [
      result,
      await e.get(order.id),
      await e.history(order.id),
      e.messages(),
      await core.WorkOrderQueries.listOrders(e.unitOfWork, scope),
    ],
    e.cipher,
    [PIN, NEXT_PIN],
  );
});

test("secrets: a cipher failure is reported without what the cipher said", async () => {
  const e = setup();
  const order = await e.set(await e.open());
  const leaking = {
    encrypt: async (plaintext) => {
      throw new Error(`cannot seal ${plaintext}`);
    },
    decrypt: async (ciphertext) => {
      throw new Error(`cannot open ${ciphertext}`);
    },
  };
  const hidden = (error) => {
    assert.equal(error.name, "SecretCipherError");
    assert.equal(error.cause, undefined);
    assert.ok(!error.message.includes(NEXT_PIN) && !error.message.includes("sealed:"));
    return true;
  };
  const before = [await e.get(order.id), await e.history(order.id)];
  await assert.rejects(
    core.SecretCommands.setSecret(e.unitOfWork, scope, e.setInput(order, NEXT_PIN), leaking),
    hidden,
  );
  await assert.rejects(
    core.SecretCommands.readSecret(
      e.unitOfWork,
      scope,
      { orderId: order.id, itemId: "i1" },
      leaking,
    ),
    hidden,
  );
  // Un cifrador que devuelve el texto en claro, o nada util, no se guarda.
  for (const broken of [async (value) => value, async () => "", async () => undefined]) {
    await assert.rejects(
      core.SecretCommands.setSecret(e.unitOfWork, scope, e.setInput(order, NEXT_PIN), {
        ...leaking,
        encrypt: broken,
      }),
      hidden,
    );
  }
  assert.deepEqual([await e.get(order.id), await e.history(order.id)], before);
  assert.equal(await e.read(order), PIN);
});

test("secrets: the retry fingerprint ignores the secret, so a replay never re-encrypts", async () => {
  const e = setup();
  const order = await e.open();
  const input = e.setInput(order);
  const send = (value) => core.SecretCommands.setSecret(e.unitOfWork, scope, value, e.cipher);
  const applied = await send(input);
  const replayed = await send({ ...input, secret: NEXT_PIN });
  assert.equal(applied.status, "applied");
  assert.equal(replayed.status, "replayed");
  assert.deepEqual(replayed.order, applied.order);
  assert.equal(e.cipher.calls.length, 1);
  assert.equal(await e.read(applied.order), PIN);
  await assert.rejects(send({ ...input, itemId: "other" }), {
    name: "IdempotencyKeyConflictError",
  });
});

test("secrets: invalid sets are rejected and change nothing", async () => {
  const e = setup();
  const order = await e.set(await e.open({ lines: [line()] }));
  for (const value of ["", undefined, 1234]) {
    await e.rejects(
      order,
      () =>
        core.SecretCommands.setSecret(
          e.unitOfWork,
          scope,
          e.setInput(order, PIN, "i1", { secret: value }),
          e.cipher,
        ),
      "InvalidSecretError",
    );
  }
  await e.rejects(order, () => e.set(order, NEXT_PIN, "nope"), "UnknownOrderItemError");
  await e.rejects(
    order,
    () => e.set({ ...order, revision: 1 }, NEXT_PIN),
    "StaleOrderRevisionError",
  );
  let done = await e.finish(order);
  done = await e.dispose(done, thing(), "returned_repaired");
  const closed = await e.close(done);
  await e.rejects(closed, () => e.set(closed, NEXT_PIN), "OrderClosedError");
  assert.equal(await e.read(closed), PIN);
});

test("secrets: handing over an item erases its secret and only its secret", async () => {
  const e = setup();
  const closed = await e.close(await e.twoThings());
  assert.equal(await e.read(closed, "i1"), PIN);
  assert.equal(await e.read(closed, "i2"), NEXT_PIN);
  const delivered = await e.handOver(closed, [thing("i1")]);
  await e.missing(delivered, "i1");
  assert.equal(await e.read(delivered, "i2"), NEXT_PIN);
});

test("secrets: handing over an output erases the secret of the items it derives from", async () => {
  const e = setup();
  let order = await e.open({ items: [item("i1"), item("i2")], lines: [line()] });
  order = await e.set(order, PIN, "i1");
  order = await e.set(order, NEXT_PIN, "i2");
  order = await e.finish(order);
  order = await e.addOutput(order, output());
  for (const target of [thing("i1"), thing("i2"), thing("out1", "output")]) {
    order = await e.dispose(order, target, "returned_repaired");
  }
  order = await e.close(order);
  assert.equal(await e.read(order, "i1"), PIN);
  order = await e.handOver(order, [thing("out1", "output")]);
  await e.missing(order, "i1");
  assert.equal(await e.read(order, "i2"), NEXT_PIN);
});

test("secrets: closing erases what leaves without being returned", async () => {
  for (const destination of [
    "scrap",
    "to_stock",
    "turned_into_parts",
    "retained_sale",
    "retained_abandonment",
  ]) {
    const e = setup();
    let order = await e.twoThings(destination);
    // Registrar el destino todavia se puede corregir: no borra.
    assert.equal(await e.read(order, "i2"), NEXT_PIN);
    if (destination !== "scrap") {
      order = await e.addOutput(
        order,
        output("out1", {
          itemIds: ["i2"],
          plannedDestination: "scrap",
          replacesItem: false,
        }),
      );
      order = await e.dispose(order, thing("out1", "output"), "scrap");
    }
    const closed = await e.close(order);
    await e.missing(closed, "i2");
    assert.equal(await e.read(closed, "i1"), PIN, destination);
  }
});

test("secrets: reopening keeps what was not erased and allows a new one for what came back", async () => {
  const e = setup();
  let order = await e.close(await e.twoThings());
  order = await e.handOver(order, [thing("i1")]);
  order = await e.reopen(order);
  assert.equal(await e.read(order, "i2"), NEXT_PIN);
  await assert.rejects(e.set(order, NEXT_PIN, "i1"), { name: "ThingNotReenteredError" });
  order = await e.reenter(order, [thing("i1")]);
  order = await e.set(order, NEXT_PIN, "i1");
  order = await e.close(order);
  // La entrega del cierre anterior no borra la clave guardada despues.
  assert.equal(await e.read(order, "i1"), NEXT_PIN);
  order = await e.handOver(order, [thing("i1")]);
  await e.missing(order, "i1");
});

test("secrets: another company sees no order and keeps its own secrets", async () => {
  const e = setup();
  const order = await e.set(await e.open());
  await assert.rejects(e.read(order, "i1", other), { name: "OrderNotFoundError" });
  assert.equal(await e.read(order), PIN);
  assert.equal(e.clock.now().getTime(), OPENED.getTime());
});

test("secrets: any value that can be stored can be read back, a null character included", async () => {
  const e = setup();
  let order = await e.open();
  order = (
    await core.SecretCommands.setSecret(
      e.unitOfWork,
      scope,
      {
        idempotencyKey: "null-char",
        orderId: order.id,
        expectedRevision: order.revision,
        itemId: "i1",
        secret: "12\u000034",
      },
      e.cipher,
    )
  ).order;
  const read = await core.SecretCommands.readSecret(
    e.unitOfWork,
    scope,
    { orderId: order.id, itemId: "i1" },
    e.cipher,
  );
  assert.equal(read.secret, "12\u000034");
});
