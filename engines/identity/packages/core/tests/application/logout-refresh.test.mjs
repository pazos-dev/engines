import assert from "node:assert/strict";
import test from "node:test";

import {
  ApplicationError,
  Logout,
  Refresh,
  SESSION_TTL_MS,
  ValidateSession,
} from "../../dist/index.js";
import {
  buildSession,
  buildUser,
  createClock,
  createSessionRepository,
  createTokenGenerator,
  createUnitOfWork,
  createUserRepository,
} from "./fakes.mjs";

const HOUR = 60 * 60 * 1000;
const ISSUED_AT = new Date("2024-05-01T00:00:00.000Z");
const EXPIRES_AT = new Date(ISSUED_AT.getTime() + 12 * HOUR);
const CAP = new Date(ISSUED_AT.getTime() + 7 * 24 * HOUR);
const RAW = "raw-token-of-the-session";

/** Mundo con una sesion viva de `user-1`, que es lo que hay despues de un login. */
async function setupWithSession({ user = buildUser(), clock = createClock(ISSUED_AT) } = {}) {
  const tokens = createTokenGenerator();
  const session = buildSession({ tokenHash: await tokens.hash(RAW) });

  return {
    clock,
    tokens,
    session,
    users: createUserRepository([user]),
    sessions: createSessionRepository([session]),
    unitOfWork: createUnitOfWork(),
  };
}

function refresh(world, input = {}) {
  return Refresh.execute(world.sessions, world.users, world.tokens, world.clock, {
    token: RAW,
    ...input,
  });
}

function logout(world, input = {}) {
  return Logout.execute(
    world.sessions,
    world.tokens,
    world.clock,
    { token: RAW, ...input },
    undefined,
    world.unitOfWork,
  );
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof ApplicationError, `expected an ApplicationError, got ${error.name}`);
    assert.equal(error.name, name);
    return true;
  });
}

test("refresh rotates the token and keeps the session id, the user and the cap", async () => {
  const world = await setupWithSession();

  world.clock.advance(HOUR);
  const result = await refresh(world);

  assert.deepEqual(Object.keys(result), ["session", "token"]);
  assert.equal(result.session.id, "session-1");
  assert.equal(result.session.userId, "user-1");
  assert.equal(result.session.absoluteExpiresAt, CAP.toISOString());
  assert.notEqual(result.token, RAW);
  assert.equal(Object.hasOwn(result.session, "tokenHash"), false);
  assert.equal(world.sessions.byId("session-1").tokenHash, await world.tokens.hash(result.token));
  assert.equal(world.sessions.calls.rotate, 1);
});

test("refresh opens a new window from the rotation instant", async () => {
  const world = await setupWithSession();

  world.clock.advance(HOUR);
  const { session } = await refresh(world);

  assert.equal(session.issuedAt, new Date(ISSUED_AT.getTime() + HOUR).toISOString());
  assert.equal(
    session.expiresAt,
    new Date(ISSUED_AT.getTime() + HOUR + SESSION_TTL_MS).toISOString(),
  );
});

test("refresh stores the rotated session under the same id and stops answering the old token", async () => {
  const world = await setupWithSession();
  const previousHash = world.session.tokenHash;

  const { token } = await refresh(world);
  const currentHash = await world.tokens.hash(token);

  assert.equal(world.sessions.size(), 1);
  assert.equal(world.sessions.byId("session-1").tokenHash, currentHash);
  assert.equal(await world.sessions.findByTokenHash(previousHash), null);
  assert.equal((await world.sessions.findByTokenHash(currentHash)).id.value, "session-1");
});

test("refresh never pushes the window past the absolute cap", async () => {
  const world = await setupWithSession();
  const cap = new Date(ISSUED_AT.getTime() + 2 * HOUR);
  world.sessions = createSessionRepository([
    buildSession({ tokenHash: await world.tokens.hash(RAW), absoluteExpiresAt: cap }),
  ]);

  world.clock.set(new Date(cap.getTime() - 30 * 60 * 1000));
  const { session } = await refresh(world);

  assert.equal(session.expiresAt, cap.toISOString());
  assert.equal(session.absoluteExpiresAt, cap.toISOString());
});

test("refresh works one millisecond before the absolute cap", async () => {
  const world = await setupWithSession();
  // Ventana abierta hasta el tope: lo unico que decide a las 7 dias es el tope absoluto.
  world.sessions = createSessionRepository([
    buildSession({
      tokenHash: await world.tokens.hash(RAW),
      issuedAt: new Date(CAP.getTime() - HOUR),
      expiresAt: new Date(CAP.getTime() + HOUR),
      absoluteExpiresAt: CAP,
    }),
  ]);
  world.clock.set(new Date(CAP.getTime() - 1));

  const { session } = await refresh(world);

  assert.equal(session.id, "session-1");
  assert.equal(session.expiresAt, CAP.toISOString());
});

test("refresh refuses the session at the exact instant of the absolute cap", async () => {
  const world = await setupWithSession();
  world.sessions = createSessionRepository([
    buildSession({
      tokenHash: await world.tokens.hash(RAW),
      issuedAt: new Date(CAP.getTime() - HOUR),
      expiresAt: new Date(CAP.getTime() + HOUR),
      absoluteExpiresAt: CAP,
    }),
  ]);
  world.clock.set(CAP);

  await rejectsWith(refresh(world), "ExpiredSessionError");
});

test("refresh works one millisecond before the window ends and not at its end", async () => {
  const world = await setupWithSession();

  world.clock.set(new Date(EXPIRES_AT.getTime() - 1));
  assert.equal((await refresh(world)).session.id, "session-1");

  const other = await setupWithSession();
  other.clock.set(EXPIRES_AT);
  await rejectsWith(refresh(other), "ExpiredSessionError");
});

test("refresh refuses a revoked session even inside its window", async () => {
  const world = await setupWithSession();
  const revoked = buildSession({
    tokenHash: await world.tokens.hash(RAW),
    revokedAt: new Date(ISSUED_AT.getTime() + HOUR),
  });
  world.sessions = createSessionRepository([revoked]);
  world.clock.advance(2 * HOUR);

  await rejectsWith(refresh(world), "RevokedSessionError");
  assert.equal(world.sessions.calls.rotate, 0);
});

test("refresh reports a revoked session as revoked even past its window", async () => {
  const world = await setupWithSession();
  world.sessions = createSessionRepository([
    buildSession({
      tokenHash: await world.tokens.hash(RAW),
      revokedAt: new Date(ISSUED_AT.getTime() + HOUR),
    }),
  ]);
  world.clock.set(new Date(EXPIRES_AT.getTime() + HOUR));

  await rejectsWith(refresh(world), "RevokedSessionError");
});

test("refresh refuses to extend the session of a suspended user", async () => {
  const world = await setupWithSession({ user: buildUser({ status: "suspended" }) });

  await rejectsWith(refresh(world), "InactiveUserError");
  assert.equal(world.tokens.calls.issue, 0);
  assert.equal(world.sessions.calls.rotate, 0);
});

test("refresh refuses a session whose user row is gone", async () => {
  const world = await setupWithSession();
  world.users = createUserRepository([]);

  await rejectsWith(refresh(world), "InactiveUserError");
});

test("refresh refuses a token that matches no session without repeating it", async () => {
  const world = await setupWithSession();

  await assert.rejects(refresh(world, { token: "a-token-nobody-issued" }), (error) => {
    assert.equal(error.name, "UnknownSessionError");
    assert.equal(error.message.includes("a-token-nobody-issued"), false);
    return true;
  });
});

test("refresh rejects an absent token as missing and a bad one as invalid", async () => {
  const world = await setupWithSession();

  await rejectsWith(refresh(world, { token: undefined }), "MissingSessionTokenError");

  for (const token of [null, "", "   ", 42, {}, ["raw"]]) {
    await rejectsWith(refresh(world, { token }), "InvalidSessionTokenError");
  }

  assert.equal(world.tokens.calls.hash, 1);
});

test("logout revokes the session that owns the token", async () => {
  const world = await setupWithSession();
  world.clock.advance(HOUR);

  const result = await logout(world);

  assert.deepEqual(Object.keys(result), ["session", "events"]);
  assert.equal(result.session.revokedAt, new Date(ISSUED_AT.getTime() + HOUR).toISOString());
  assert.equal(result.session.status, "revoked");
  assert.equal(Object.hasOwn(result.session, "tokenHash"), false);
  assert.equal(world.sessions.byId("session-1").revokedAt.getTime(), ISSUED_AT.getTime() + HOUR);
  assert.equal(world.sessions.calls.revoke, 1);
  assert.equal(world.sessions.calls.rotate, 0);
});

test("logout makes the token stop validating", async () => {
  const world = await setupWithSession();

  await logout(world);

  world.clock.advance(HOUR);
  await assert.rejects(
    ValidateSession.execute(world.sessions, world.users, world.tokens, world.clock, { token: RAW }),
    (error) => {
      assert.equal(error.name, "RevokedSessionError");
      return true;
    },
  );
});

test("logout refuses a token that matches no session", async () => {
  const world = await setupWithSession();

  await rejectsWith(logout(world, { token: "a-token-nobody-issued" }), "UnknownSessionError");
});

test("logout of an already revoked session is refused", async () => {
  const world = await setupWithSession();
  world.sessions = createSessionRepository([
    buildSession({
      tokenHash: await world.tokens.hash(RAW),
      revokedAt: new Date(ISSUED_AT.getTime() + HOUR),
    }),
  ]);

  await rejectsWith(logout(world), "RevokedSessionError");
  assert.equal(world.sessions.calls.revoke, 0);
});

test("logout of an expired session is refused instead of writing a revocation", async () => {
  const world = await setupWithSession();
  world.clock.set(EXPIRES_AT);

  await rejectsWith(logout(world), "ExpiredSessionError");
  assert.equal(world.sessions.byId("session-1").revokedAt, undefined);
});

test("logout revokes the session of a suspended user too", async () => {
  const world = await setupWithSession({ user: buildUser({ status: "suspended" }) });

  const result = await logout(world);

  assert.notEqual(result.session.revokedAt, undefined);
  assert.equal(result.session.status, "revoked");
});

test("logout rejects an absent token as missing and a bad one as invalid", async () => {
  const world = await setupWithSession();

  await rejectsWith(logout(world, { token: undefined }), "MissingSessionTokenError");

  for (const token of [null, "", "   ", 42, {}, ["raw"]]) {
    await rejectsWith(logout(world, { token }), "InvalidSessionTokenError");
  }

  assert.equal(world.tokens.calls.hash, 1);
  assert.equal(world.sessions.calls.findByTokenHash, 0);
});

// --- El puerto de rotacion (S3) ----------------------------------------------------------------
//
// Rotar escribe tres columnas —el hash del token nuevo, la emision y la ventana— y solo si la fila
// sigue viva y sigue teniendo **el token esperado**. El segundo requisito es el que cierra la
// carrera: dos refresh del mismo token no pueden ganar los dos, y el que pierde no puede dejar
// guardado un token que el portador no tiene.

async function rotatedCopy(world, previous, hashName, hours) {
  return previous.rotate(
    await world.tokens.hash(hashName),
    new Date(ISSUED_AT.getTime() + hours * HOUR),
  );
}

test("rotate stores the new token and window and leaves the rest of the row alone", async () => {
  const world = await setupWithSession();
  const previous = world.sessions.byId("session-1");
  const rotated = await rotatedCopy(world, previous, "rotated", 1);

  assert.equal(await world.sessions.rotate(previous.tokenHash, rotated), true);

  const after = world.sessions.byId("session-1");
  assert.equal(after.tokenHash, rotated.tokenHash);
  assert.equal(after.issuedAt.toISOString(), rotated.issuedAt.toISOString());
  assert.equal(after.expiresAt.toISOString(), rotated.expiresAt.toISOString());
  assert.equal(after.userId.value, previous.userId.value);
  assert.equal(after.companyId.value, previous.companyId.value);
  assert.equal(after.absoluteExpiresAt.toISOString(), previous.absoluteExpiresAt.toISOString());
  assert.equal(after.revokedAt, undefined);
});

test("rotate answers false when the stored token is no longer the expected one", async () => {
  const world = await setupWithSession();
  const previous = world.sessions.byId("session-1");
  const rotated = await rotatedCopy(world, previous, "rotated", 1);

  assert.equal(
    await world.sessions.rotate(await world.tokens.hash("another-token"), rotated),
    false,
  );

  const after = world.sessions.byId("session-1");
  assert.equal(after.tokenHash, previous.tokenHash);
  assert.equal(after.issuedAt.toISOString(), previous.issuedAt.toISOString());
});

test("rotate answers false on a session another request already rotated", async () => {
  const world = await setupWithSession();
  const previous = world.sessions.byId("session-1");
  const first = await rotatedCopy(world, previous, "first", 1);
  const second = await rotatedCopy(world, previous, "second", 2);

  assert.equal(await world.sessions.rotate(previous.tokenHash, first), true);
  assert.equal(await world.sessions.rotate(previous.tokenHash, second), false);
  assert.equal(world.sessions.byId("session-1").tokenHash, first.tokenHash);
});

test("rotate answers false on a revoked session and on one that is gone", async () => {
  const world = await setupWithSession();
  const live = world.sessions.byId("session-1");
  const rotated = await rotatedCopy(world, live, "rotated", 2);
  // La copia se arma antes de la revocacion: el agregado no deja rotar lo revocado.
  const revoked = live.revoke(new Date(ISSUED_AT.getTime() + HOUR));
  world.sessions = createSessionRepository([revoked]);

  assert.equal(await world.sessions.rotate(revoked.tokenHash, rotated), false);
  assert.equal(world.sessions.byId("session-1").tokenHash, revoked.tokenHash);
  assert.equal(
    world.sessions.byId("session-1").revokedAt.toISOString(),
    new Date(ISSUED_AT.getTime() + HOUR).toISOString(),
  );

  world.sessions = createSessionRepository([]);
  assert.equal(await world.sessions.rotate(revoked.tokenHash, rotated), false);
});

test("refresh reports a rotation another request took instead of a token it did not store", async () => {
  // Carrera real: entre la lectura y la escritura la fila cambio. El caso de uso no puede contestar
  // el token nuevo como si estuviera guardado (S3).
  const world = await setupWithSession();
  world.sessions = { ...world.sessions, rotate: async () => false };

  await rejectsWith(refresh(world), "StaleSessionError");
});

test("logout reports a session another request closed first instead of answering it revoked", async () => {
  const world = await setupWithSession();
  world.sessions = { ...world.sessions, revoke: async () => false };

  await rejectsWith(logout(world), "StaleSessionError");
});
