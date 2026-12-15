import assert from "node:assert/strict";
import test from "node:test";

import {
  ApplicationError,
  ListSessions,
  RevokeAllSessions,
  RevokeSession,
  SessionId,
  UserIdError,
} from "../../dist/index.js";
import {
  buildSession,
  createClock,
  createSessionRepository,
  createTokenGenerator,
  createUnitOfWork,
} from "./fakes.mjs";

const HOUR = 60 * 60 * 1000;
const ISSUED_AT = new Date("2024-05-01T00:00:00.000Z");

function at(hours) {
  return new Date(ISSUED_AT.getTime() + hours * HOUR);
}

/** Sesiones de tres usuarios en los tres estados: viva, vencida y revocada. */
async function setup() {
  const tokens = createTokenGenerator();
  const tokenHash = (name) => tokens.hash(name);
  const sessions = createSessionRepository([
    // `user-1` con dos vivas: S7 lo impide hoy, pero el listado no puede depender de eso.
    buildSession({
      id: "session-old",
      userId: "user-1",
      // Emitidas antes del reloj de consulta (S9): una sesion no esta activa antes de su emision.
      issuedAt: at(-2),
      tokenHash: await tokenHash("old"),
    }),
    buildSession({
      id: "session-new",
      userId: "user-1",
      issuedAt: at(-1),
      absoluteExpiresAt: at(24 * 7 - 1),
      tokenHash: await tokenHash("new"),
    }),
    buildSession({
      id: "session-expired",
      userId: "user-1",
      issuedAt: at(-24),
      absoluteExpiresAt: at(24 * 6),
      tokenHash: await tokenHash("expired"),
    }),
    buildSession({
      id: "session-revoked",
      userId: "user-1",
      revokedAt: at(1),
      tokenHash: await tokenHash("revoked"),
    }),
    buildSession({ id: "session-other", userId: "user-2", tokenHash: await tokenHash("other") }),
  ]);

  return { clock: createClock(ISSUED_AT), sessions, unitOfWork: createUnitOfWork() };
}

function revoke(world, input) {
  return RevokeSession.execute(
    world.sessions,
    world.clock,
    { actorUserId: "user-1", ...input },
    undefined,
    undefined,
    world.unitOfWork,
  );
}

function revokeAll(world, input = {}) {
  return RevokeAllSessions.execute(
    world.sessions,
    world.clock,
    { userId: "user-1", ...input },
    undefined,
    world.unitOfWork,
  );
}

function list(world, input = {}) {
  return ListSessions.execute(world.sessions, world.clock, { userId: "user-1", ...input });
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof ApplicationError, `expected an ApplicationError, got ${error.name}`);
    assert.equal(error.name, name);
    return true;
  });
}

test("revokeSession writes through the narrowed revoke op (S3)", async () => {
  const world = await setup();

  await revoke(world, { sessionId: "session-old" });

  assert.equal(world.sessions.calls.revoke, 1);
  assert.equal(world.sessions.calls.rotate, 0);
});

test("revokeSession revokes one of the acting user's own sessions", async () => {
  const world = await setup();

  const result = await revoke(world, { sessionId: "session-old" });

  assert.deepEqual(Object.keys(result), ["session", "events"]);
  assert.equal(result.session.id, "session-old");
  assert.equal(result.session.status, "revoked");
  assert.equal(result.session.revokedAt, ISSUED_AT.toISOString());
  assert.equal(Object.hasOwn(result.session, "tokenHash"), false);
  assert.equal(world.sessions.byId("session-old").revokedAt.toISOString(), ISSUED_AT.toISOString());
  assert.equal(world.sessions.byId("session-new").revokedAt, undefined);
});

test("revokeSession refuses the session of another user (IDOR)", async () => {
  const world = await setup();

  await rejectsWith(revoke(world, { sessionId: "session-other" }), "SessionNotRevocableError");

  assert.equal(world.sessions.byId("session-other").revokedAt, undefined);
  assert.equal(world.sessions.calls.revoke, 0);
});

test("revokeSession answers a session that does not exist like one of another user", async () => {
  // Mismo nombre y mismo mensaje: distinguirlos diria que sesiones existen.
  const world = await setup();

  const other = await revoke(world, { sessionId: "session-other" }).catch((error) => error);
  const missing = await revoke(world, { sessionId: "session-nowhere" }).catch((error) => error);

  assert.equal(missing.name, other.name);
  assert.equal(missing.message, other.message);
});

test("revokeSession refuses a session of the actor that is already revoked or expired", async () => {
  const world = await setup();

  await rejectsWith(revoke(world, { sessionId: "session-revoked" }), "SessionNotRevocableError");
  await rejectsWith(revoke(world, { sessionId: "session-expired" }), "SessionNotRevocableError");
  assert.equal(world.sessions.calls.revoke, 0);
});

test("revokeSession reads only the sessions of the actor", async () => {
  const world = await setup();

  await revoke(world, { sessionId: "session-old" });

  assert.equal(world.sessions.calls.listRevocableByUser, 1);
  assert.equal(world.sessions.calls.findByTokenHash, 0);
});

test("revokeSession refuses a missing or invalid actor id through the domain", async () => {
  const world = await setup();

  for (const actorUserId of [undefined, null, "", "   "]) {
    await assert.rejects(revoke(world, { sessionId: "session-old", actorUserId }), UserIdError);
  }

  assert.equal(world.sessions.calls.listRevocableByUser, 0);
});

test("revokeSession refuses a missing or invalid session id", async () => {
  const world = await setup();

  for (const sessionId of [undefined, null, "", "   "]) {
    await assert.rejects(revoke(world, { sessionId }), (error) => {
      assert.equal(error.name, "InvalidSessionIdError");
      return true;
    });
  }

  assert.equal(world.sessions.calls.revoke, 0);
});

test("revokeAllSessions revokes every live session of the user and counts them", async () => {
  const world = await setup();

  const result = await revokeAll(world);

  assert.deepEqual(Object.keys(result), ["revokedSessions", "events"]);
  assert.equal(result.revokedSessions, 2);
  assert.equal(world.sessions.calls.revoke, 2);
  assert.equal(world.sessions.byId("session-old").revokedAt.toISOString(), ISSUED_AT.toISOString());
  assert.equal(world.sessions.byId("session-new").revokedAt.toISOString(), ISSUED_AT.toISOString());
});

test("revokeAllSessions leaves the other users' sessions and the dead ones alone", async () => {
  const world = await setup();

  await revokeAll(world);

  assert.equal(world.sessions.byId("session-other").revokedAt, undefined);
  assert.equal(world.sessions.byId("session-revoked").revokedAt.toISOString(), at(1).toISOString());
  assert.equal(world.sessions.byId("session-expired").revokedAt, undefined);
});

test("revokeAllSessions of a user with nothing live answers zero and writes nothing", async () => {
  const world = await setup();

  assert.equal((await revokeAll(world, { userId: "user-9" })).revokedSessions, 0);
  assert.equal(world.sessions.calls.revoke, 0);
});

test("revokeAllSessions refuses a missing or invalid user id", async () => {
  const world = await setup();

  for (const userId of [undefined, null, "", "   "]) {
    await assert.rejects(revokeAll(world, { userId }), UserIdError);
  }
});

test("listSessions answers only the live sessions of the user, newest first", async () => {
  const world = await setup();

  const result = await list(world);

  assert.deepEqual(Object.keys(result), ["sessions"]);
  assert.deepEqual(
    result.sessions.map((session) => session.id),
    ["session-new", "session-old"],
  );
  assert.equal(Object.hasOwn(result.sessions[0], "tokenHash"), false);
});

test("listSessions orders by the issue instant even if the repository answers unsorted", async () => {
  const world = await setup();
  world.sessions = createSessionRepository(world.sessions.all().toReversed());

  const result = await list(world);

  assert.deepEqual(
    result.sessions.map((session) => session.id),
    ["session-new", "session-old"],
  );
});

test("listSessions of a user with nothing live answers an empty list", async () => {
  const world = await setup();

  assert.deepEqual((await list(world, { userId: "user-9" })).sessions, []);
});

test("listSessions reads the instant from the port, not from the system clock", async () => {
  const world = await setup();
  // 10 h y media: la ventana de `session-old` (emitida en at(-2)) ya cerro y la de `session-new`
  // (emitida en at(-1)) sigue abierta.
  world.clock.set(new Date(at(10).getTime() + HOUR / 2));
  const result = await list(world);

  assert.deepEqual(
    result.sessions.map((session) => session.id),
    ["session-new"],
  );
});

test("listSessions refuses a missing or invalid user id", async () => {
  const world = await setup();

  for (const userId of [undefined, null, "", "   "]) {
    await assert.rejects(list(world, { userId }), UserIdError);
  }
});

// --- La escritura de una revocacion (S3) -------------------------------------------------------
//
// Revocar dejo de reescribir la fila entera: el puerto recibe el id y el instante, y la unica
// columna que se mueve es `revoked_at`. Los pines de abajo fijan las dos mitades del contrato: sin
// fila viva no se escribe nada, y cuando se escribe, todo lo demas queda igual. Lo que cierran es
// el bug de la resurreccion: una copia leida antes de la revocacion ya no puede des-revocar la
// sesion, porque no hay forma de mandar la copia.

test("revoke answers false for a session that does not exist", async () => {
  const world = await setup();

  assert.equal(await world.sessions.revoke(new SessionId("session-nowhere"), ISSUED_AT), false);
  assert.equal(world.sessions.size(), 5);
});

test("revoke answers false for a session that is already revoked and leaves it alone", async () => {
  const world = await setup();

  assert.equal(await world.sessions.revoke(new SessionId("session-revoked"), ISSUED_AT), false);
  assert.equal(world.sessions.byId("session-revoked").revokedAt.toISOString(), at(1).toISOString());
});

test("revoke answers false for a session whose window already closed", async () => {
  const world = await setup();

  assert.equal(await world.sessions.revoke(new SessionId("session-expired"), ISSUED_AT), false);
  assert.equal(world.sessions.byId("session-expired").revokedAt, undefined);
});

test("revoke answers false for a session that spent its absolute cap", async () => {
  // Ventana todavia abierta y tope gastado: el tope gana (S16), asi que la fila no esta viva y
  // anotarle una revocacion seria escribir un hecho que no ocurrio.
  const spent = buildSession({
    id: "session-past-cap",
    issuedAt: at(-169),
    expiresAt: at(12),
    absoluteExpiresAt: at(-1),
    tokenHash: await createTokenGenerator().hash("past-cap"),
  });
  const sessions = createSessionRepository([spent]);

  assert.equal(await sessions.revoke(new SessionId("session-past-cap"), ISSUED_AT), false);
  assert.equal(sessions.byId("session-past-cap").revokedAt, undefined);
});

test("revoke writes only revokedAt and keeps every other field of the stored row", async () => {
  const world = await setup();
  const before = world.sessions.byId("session-new");

  assert.equal(await world.sessions.revoke(new SessionId("session-new"), ISSUED_AT), true);

  const after = world.sessions.byId("session-new");
  assert.equal(after.revokedAt.toISOString(), ISSUED_AT.toISOString());
  assert.equal(after.tokenHash, before.tokenHash);
  assert.equal(after.userId.value, before.userId.value);
  assert.equal(after.companyId.value, before.companyId.value);
  assert.equal(after.issuedAt.toISOString(), before.issuedAt.toISOString());
  assert.equal(after.expiresAt.toISOString(), before.expiresAt.toISOString());
  assert.equal(after.absoluteExpiresAt.toISOString(), before.absoluteExpiresAt.toISOString());
});

test("the session repository no longer offers a blanket rewrite (S3)", async () => {
  // El pin de ausencia: sin `update` en el doble no hay forma de que un caso de uso reescriba la
  // fila entera, y un call site nuevo no puede compilar contra el puerto.
  const sessions = createSessionRepository([]);

  assert.equal(Object.hasOwn(sessions, "update"), false);
  assert.equal(Object.hasOwn(sessions.calls, "update"), false);
});

test("revokeSession answers notRevocable when the write no longer applies", async () => {
  // Otro request cerro la sesion entre la lectura y la escritura: el id dejo de ser una sesion viva
  // del actor, que es exactamente lo que el caso de uso ya rechaza al leer.
  const world = await setup();
  world.sessions = { ...world.sessions, revoke: async () => false };

  await rejectsWith(revoke(world, { sessionId: "session-old" }), "SessionNotRevocableError");
});

test("revokeAllSessions counts only the revocations it actually wrote", async () => {
  const world = await setup();
  const fake = world.sessions;
  let first = true;
  world.sessions = {
    ...fake,
    async revoke(sessionId, now) {
      if (!first) {
        return false;
      }

      first = false;

      return fake.revoke(sessionId, now);
    },
  };

  // Dos vivas, una sola escritura aplicada: la cuenta no puede incluir la que hizo otro.
  assert.equal((await revokeAll(world)).revokedSessions, 1);
  assert.equal(world.sessions.byId("session-new").revokedAt, undefined);
});
