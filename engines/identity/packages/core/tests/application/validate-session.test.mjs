import assert from "node:assert/strict";
import test from "node:test";

import { ApplicationError, ValidateSession } from "../../dist/index.js";
import {
  buildSession,
  buildUser,
  createClock,
  createSessionRepository,
  createTokenGenerator,
  createUserRepository,
} from "./fakes.mjs";

const HOUR = 60 * 60 * 1000;
const ISSUED_AT = new Date("2024-05-01T00:00:00.000Z");
const EXPIRES_AT = new Date(ISSUED_AT.getTime() + 12 * HOUR);

function setup({ session, users = [buildUser()] } = {}) {
  const clock = createClock(ISSUED_AT);
  const tokens = createTokenGenerator();
  const sessions = createSessionRepository(session === undefined ? [] : [session]);
  const userRepository = createUserRepository(users);

  return {
    clock,
    tokens,
    sessions,
    users: userRepository,
    validate: (token) =>
      ValidateSession.execute(sessions, userRepository, tokens, clock, { token }),
  };
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof ApplicationError, `expected an ApplicationError, got ${error.name}`);
    assert.equal(error.name, name);
    return true;
  });
}

test("validateSession answers the session behind the token", async () => {
  const tokens = createTokenGenerator();
  const raw = "raw-token-of-the-session";
  const tokenHash = await tokens.hash(raw);
  const world = setup({ session: buildSession({ tokenHash }) });

  world.clock.advance(HOUR);
  const result = await world.validate(raw);

  assert.equal(result.session.id, "session-1");
  assert.equal(result.session.status, "active");
  assert.equal(Object.hasOwn(result.session, "tokenHash"), false);
  assert.deepEqual(Object.keys(result), ["session"]);
});

test("validateSession looks the session up by the token hash and never by the token", async () => {
  const tokens = createTokenGenerator();
  const raw = "raw-token-of-the-session";
  const world = setup({ session: buildSession({ tokenHash: await tokens.hash(raw) }) });

  await world.validate(raw);

  assert.equal(world.sessions.calls.findByTokenHash, 1);
  assert.deepEqual(world.sessions.asked, [await world.tokens.hash(raw)]);
  assert.ok(!world.sessions.asked.includes(raw));
});

test("validateSession reads the time from the port and not from the system clock", async () => {
  const tokens = createTokenGenerator();
  // Sesion de mayo de 2024 con el reloj de mentira adentro de su ventana: si el caso de uso
  // mirara el reloj del sistema, la sesion estaria vencida hace meses.
  const world = setup({ session: buildSession({ tokenHash: await tokens.hash("raw") }) });

  const result = await world.validate("raw");

  assert.equal(result.session.issuedAt, ISSUED_AT.toISOString());
});

test("validateSession reads the user by id through the port", async () => {
  const tokens = createTokenGenerator();
  const world = setup({ session: buildSession({ tokenHash: await tokens.hash("raw") }) });

  await world.validate("raw");

  assert.equal(world.users.calls.findById, 1);
});

test("validateSession accepts the session one millisecond before its window ends", async () => {
  const tokens = createTokenGenerator();
  const world = setup({ session: buildSession({ tokenHash: await tokens.hash("raw") }) });

  world.clock.set(new Date(EXPIRES_AT.getTime() - 1));

  assert.equal((await world.validate("raw")).session.id, "session-1");
});

test("validateSession rejects the session at the exact instant its window ends", async () => {
  const tokens = createTokenGenerator();
  const world = setup({ session: buildSession({ tokenHash: await tokens.hash("raw") }) });

  world.clock.set(EXPIRES_AT);

  await rejectsWith(world.validate("raw"), "ExpiredSessionError");
});

test("validateSession rejects a session past the absolute cap even with the window open", async () => {
  const tokens = createTokenGenerator();
  const world = setup({
    session: buildSession({
      tokenHash: await tokens.hash("raw"),
      issuedAt: ISSUED_AT,
      expiresAt: EXPIRES_AT,
      absoluteExpiresAt: new Date(ISSUED_AT.getTime() + 2 * HOUR),
    }),
  });

  world.clock.set(new Date(ISSUED_AT.getTime() + 3 * HOUR));

  await rejectsWith(world.validate("raw"), "ExpiredSessionError");
});

test("validateSession rejects a revoked session even inside its window", async () => {
  const tokens = createTokenGenerator();
  const world = setup({
    session: buildSession({
      tokenHash: await tokens.hash("raw"),
      revokedAt: new Date(ISSUED_AT.getTime() + HOUR),
    }),
  });

  world.clock.advance(2 * HOUR);

  await rejectsWith(world.validate("raw"), "RevokedSessionError");
});

test("validateSession reports a revoked session as revoked even past its window", async () => {
  const tokens = createTokenGenerator();
  const world = setup({
    session: buildSession({
      tokenHash: await tokens.hash("raw"),
      revokedAt: new Date(ISSUED_AT.getTime() + HOUR),
    }),
  });

  world.clock.set(new Date(EXPIRES_AT.getTime() + HOUR));

  await rejectsWith(world.validate("raw"), "RevokedSessionError");
});

test("validateSession rejects a token that matches no session without repeating it", async () => {
  const world = setup();
  const raw = "a-token-nobody-issued";

  await assert.rejects(world.validate(raw), (error) => {
    assert.equal(error.name, "UnknownSessionError");
    assert.equal(error.message.includes(raw), false, "the message must not repeat a bearer secret");
    return true;
  });

  assert.equal(world.sessions.calls.findByTokenHash, 1);
  assert.equal(world.users.calls.findById, 0);
});

test("validateSession refuses a suspended user with a live session", async () => {
  const tokens = createTokenGenerator();
  const world = setup({
    session: buildSession({ tokenHash: await tokens.hash("raw") }),
    users: [buildUser({ status: "suspended" })],
  });

  world.clock.advance(HOUR);

  await rejectsWith(world.validate("raw"), "InactiveUserError");
});

test("validateSession refuses a deleted user with a live session", async () => {
  const tokens = createTokenGenerator();
  const world = setup({
    session: buildSession({ tokenHash: await tokens.hash("raw") }),
    users: [buildUser({ status: "deleted" })],
  });

  await rejectsWith(world.validate("raw"), "InactiveUserError");
});

test("validateSession refuses a session whose user row is gone", async () => {
  const tokens = createTokenGenerator();
  const world = setup({
    session: buildSession({ tokenHash: await tokens.hash("raw") }),
    users: [],
  });

  await rejectsWith(world.validate("raw"), "InactiveUserError");
});

test("validateSession checks the user only once the session itself is good", async () => {
  // Una sesion revocada de un usuario suspendido se informa como revocada: es el hecho que ocurrio.
  const tokens = createTokenGenerator();
  const world = setup({
    session: buildSession({
      tokenHash: await tokens.hash("raw"),
      revokedAt: new Date(ISSUED_AT.getTime() + HOUR),
    }),
    users: [buildUser({ status: "suspended" })],
  });

  await rejectsWith(world.validate("raw"), "RevokedSessionError");
  assert.equal(world.users.calls.findById, 0);
});

test("validateSession rejects an absent token as missing without asking a port", async () => {
  const world = setup();

  await rejectsWith(world.validate(undefined), "MissingSessionTokenError");

  assert.equal(world.tokens.calls.hash, 0);
  assert.equal(world.sessions.calls.findByTokenHash, 0);
});

test("validateSession rejects a token that arrived invalid, null included", async () => {
  for (const token of [null, "", "   ", 42, {}, ["raw"]]) {
    const world = setup();

    await rejectsWith(world.validate(token), "InvalidSessionTokenError");

    assert.equal(world.tokens.calls.hash, 0);
    assert.equal(world.sessions.calls.findByTokenHash, 0);
  }
});
