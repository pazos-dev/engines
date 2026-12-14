import assert from "node:assert/strict";
import test from "node:test";

import {
  ApplicationError,
  ListSessions,
  RevokeAllSessions,
  RevokeSession,
  UserIdError,
} from "../../dist/index.js";
import {
  buildSession,
  createClock,
  createSessionRepository,
  createTokenGenerator,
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

  return { clock: createClock(ISSUED_AT), sessions };
}

function revoke(world, input) {
  return RevokeSession.execute(world.sessions, world.clock, {
    actorUserId: "user-1",
    ...input,
  });
}

function revokeAll(world, input = {}) {
  return RevokeAllSessions.execute(world.sessions, world.clock, { userId: "user-1", ...input });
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

test("revokeSession revokes one of the acting user's own sessions", async () => {
  const world = await setup();

  const result = await revoke(world, { sessionId: "session-old" });

  assert.deepEqual(Object.keys(result), ["session"]);
  assert.equal(result.session.id.value, "session-old");
  assert.equal(result.session.revokedAt.toISOString(), ISSUED_AT.toISOString());
  assert.equal(world.sessions.byId("session-old").revokedAt.toISOString(), ISSUED_AT.toISOString());
  assert.equal(world.sessions.byId("session-new").revokedAt, undefined);
});

test("revokeSession refuses the session of another user (IDOR)", async () => {
  const world = await setup();

  await rejectsWith(revoke(world, { sessionId: "session-other" }), "SessionNotRevocableError");

  assert.equal(world.sessions.byId("session-other").revokedAt, undefined);
  assert.equal(world.sessions.calls.update, 0);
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
  assert.equal(world.sessions.calls.update, 0);
});

test("revokeSession reads only the sessions of the actor", async () => {
  const world = await setup();

  await revoke(world, { sessionId: "session-old" });

  assert.equal(world.sessions.calls.listActiveByUser, 1);
  assert.equal(world.sessions.calls.findByTokenHash, 0);
});

test("revokeSession refuses a missing or invalid actor id through the domain", async () => {
  const world = await setup();

  for (const actorUserId of [undefined, null, "", "   "]) {
    await assert.rejects(revoke(world, { sessionId: "session-old", actorUserId }), UserIdError);
  }

  assert.equal(world.sessions.calls.listActiveByUser, 0);
});

test("revokeSession refuses a missing or invalid session id", async () => {
  const world = await setup();

  for (const sessionId of [undefined, null, "", "   "]) {
    await assert.rejects(revoke(world, { sessionId }), (error) => {
      assert.equal(error.name, "InvalidSessionIdError");
      return true;
    });
  }

  assert.equal(world.sessions.calls.update, 0);
});

test("revokeAllSessions revokes every live session of the user and counts them", async () => {
  const world = await setup();

  const result = await revokeAll(world);

  assert.deepEqual(Object.keys(result), ["revokedSessions"]);
  assert.equal(result.revokedSessions, 2);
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
  assert.equal(world.sessions.calls.update, 0);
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
    result.sessions.map((session) => session.id.value),
    ["session-new", "session-old"],
  );
});

test("listSessions orders by the issue instant even if the repository answers unsorted", async () => {
  const world = await setup();
  world.sessions = createSessionRepository(world.sessions.all().toReversed());

  const result = await list(world);

  assert.deepEqual(
    result.sessions.map((session) => session.id.value),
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
    result.sessions.map((session) => session.id.value),
    ["session-new"],
  );
});

test("listSessions refuses a missing or invalid user id", async () => {
  const world = await setup();

  for (const userId of [undefined, null, "", "   "]) {
    await assert.rejects(list(world, { userId }), UserIdError);
  }
});
