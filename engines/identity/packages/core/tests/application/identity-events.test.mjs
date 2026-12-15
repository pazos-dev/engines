import assert from "node:assert/strict";
import test from "node:test";

import {
  ChangePassword,
  Login,
  Logout,
  ResetPassword,
  Register,
  RevokeAllSessions,
  RevokeSession,
} from "../../dist/index.js";
import { buildChallenge, createIdentityChallengeRepository } from "./challenge-fakes.mjs";
import { buildCompany, createCompanyRepository } from "./company-fakes.mjs";
import {
  assertCarriesNoSecret,
  assertFrozenEvents,
  eventTypes,
  onlyEvent,
} from "./event-assertions.mjs";
import {
  buildCredential,
  buildMembership,
  buildSession,
  buildUser,
  createClock,
  createCredentialRepository,
  createIdGenerator,
  createMembershipReader,
  createPasswordHasher,
  createSessionRepository,
  createTokenGenerator,
  createUnitOfWork,
  createUserRepository,
} from "./fakes.mjs";

/**
 * Los eventos de la mitad de identidad y sesion (T13, D36).
 *
 * Cada prueba afirma dos cosas que D36 exige juntas: que el caso de uso devuelva **el** evento que le
 * corresponde, como dato, y que ese dato no lleve ni el token, ni el hash, ni la contrasena que el
 * caso de uso tuvo en la mano para producirlo.
 */

const NOW = new Date("2024-05-01T00:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const PASSWORD = "correct horse";
const NEXT_PASSWORD = "battery staple";
const EMAIL = "ana@example.com";
const TOKEN = "session-token-sentinel";
const RESET_TOKEN = "reset-token-sentinel";

function setup({ sessions = [], users } = {}) {
  const clock = createClock(NOW);
  const hasher = createPasswordHasher();
  const tokens = createTokenGenerator();

  return {
    clock,
    hasher,
    tokens,
    ids: createIdGenerator("user"),
    users: createUserRepository(users ?? [buildUser({ email: EMAIL, emailVerifiedAt: NOW })]),
    credentials: createCredentialRepository([
      buildCredential({ passwordHash: hasher.encode(PASSWORD), updatedAt: NOW }),
    ]),
    sessions: createSessionRepository(sessions),
    memberships: createMembershipReader([buildMembership()]),
    companies: createCompanyRepository([buildCompany({ id: "company-1" })]),
    unitOfWork: createUnitOfWork(),
    challenges: createIdentityChallengeRepository(),
  };
}

/** Una sesion guardada con el hash del token crudo, como la deja el adaptador (D39). */
async function withSession(world, id, token) {
  return buildSession({ id, tokenHash: await world.tokens.hash(token) });
}

function register(world) {
  return Register.execute(
    world.unitOfWork,
    world.users,
    world.credentials,
    world.challenges,
    world.hasher,
    world.ids,
    world.tokens,
    world.clock,
    { email: EMAIL, password: PASSWORD },
  );
}

function login(world, password = PASSWORD) {
  return Login.execute(
    world.unitOfWork,
    world.users,
    world.credentials,
    world.memberships,
    world.companies,
    world.sessions,
    world.hasher,
    world.tokens,
    world.ids,
    world.clock,
    { email: EMAIL, password, companyId: "company-1" },
  );
}

function changePassword(world, currentPassword = PASSWORD) {
  return ChangePassword.execute(
    world.unitOfWork,
    world.users,
    world.credentials,
    world.sessions,
    world.hasher,
    world.clock,
    {
      userId: "user-1",
      currentPassword,
      newPassword: NEXT_PASSWORD,
    },
  );
}

test("register returns a UserRegistered event with the user id and the clock instant", async () => {
  const world = setup({ users: [] });

  const { user, events } = await register(world);
  const event = onlyEvent(events);

  assert.equal(event.type, "UserRegistered");
  assert.equal(event.userId, user.id.value);
  assert.equal(event.occurredAt, NOW.getTime());
  assert.deepEqual(Object.keys(event).toSorted(), ["occurredAt", "type", "userId"]);
});

test("the register event carries neither the email nor the password", async () => {
  const world = setup({ users: [] });

  const { events } = await register(world);

  assertCarriesNoSecret(events, [EMAIL, PASSWORD, world.hasher.encode(PASSWORD)]);
});

test("login returns a SessionRevoked event when it replaces the live session (S7)", async () => {
  const world = setup();
  await world.sessions.insert(await withSession(world, "session-old", TOKEN));

  const { events } = await login(world);
  const event = onlyEvent(events);

  assert.equal(event.type, "SessionRevoked");
  assert.equal(event.sessionId, "session-old");
  assert.equal(event.userId, "user-1");
  assert.equal(event.companyId, "company-1");
  assert.equal(event.occurredAt, NOW.getTime());
});

test("login returns an empty frozen list when there was no session to replace", async () => {
  const world = setup();

  const { events } = await login(world);

  assertFrozenEvents(events);
  assert.deepEqual(events, []);
});

test("login never puts the raw token in the event it returns", async () => {
  const world = setup();
  await world.sessions.insert(await withSession(world, "session-old", TOKEN));

  const result = await login(world);

  assertCarriesNoSecret(result.events, [result.token, await world.tokens.hash(result.token)]);
});

test("logout returns a SessionRevoked event for the session the token identified", async () => {
  const world = setup();
  await world.sessions.insert(await withSession(world, "session-1", TOKEN));

  const { session, events } = await Logout.execute(
    world.sessions,
    world.tokens,
    world.clock,
    { token: TOKEN },
    undefined,
    world.unitOfWork,
  );
  const event = onlyEvent(events);

  assert.equal(event.type, "SessionRevoked");
  assert.equal(event.sessionId, session.id);
  assert.equal(event.userId, session.userId);
  assert.equal(event.companyId, session.companyId);
  assertCarriesNoSecret(events, [TOKEN, await world.tokens.hash(TOKEN)]);
});

test("revokeSession returns a SessionRevoked event for the actor's own session", async () => {
  const world = setup();
  await world.sessions.insert(await withSession(world, "session-1", TOKEN));

  const { session, events } = await RevokeSession.execute(
    world.sessions,
    world.clock,
    { actorUserId: "user-1", sessionId: "session-1" },
    undefined,
    undefined,
    world.unitOfWork,
  );
  const event = onlyEvent(events);

  assert.equal(event.type, "SessionRevoked");
  assert.equal(event.sessionId, session.id);
  assert.equal(event.occurredAt, NOW.getTime());
});

test("revokeAllSessions returns one SessionRevoked per session it revoked and none when there was nothing", async () => {
  const world = setup();
  await world.sessions.insert(await withSession(world, "session-a", "token-a"));
  await world.sessions.insert(await withSession(world, "session-b", "token-b"));
  await world.sessions.insert(
    buildSession({ id: "session-other", userId: "user-2", tokenHash: "e".repeat(64) }),
  );

  const { revokedSessions, events } = await RevokeAllSessions.execute(
    world.sessions,
    world.clock,
    { userId: "user-1" },
    undefined,
    world.unitOfWork,
  );

  assert.equal(revokedSessions, 2);
  assert.deepEqual(eventTypes(events), ["SessionRevoked", "SessionRevoked"]);
  assert.deepEqual(events.map((event) => event.sessionId).toSorted(), ["session-a", "session-b"]);

  const empty = await RevokeAllSessions.execute(
    world.sessions,
    world.clock,
    { userId: "user-9" },
    undefined,
    world.unitOfWork,
  );

  assert.equal(empty.revokedSessions, 0);
  assert.deepEqual(empty.events, []);
});

test("changePassword forwards the SessionRevoked events of D33", async () => {
  const world = setup();
  await world.sessions.insert(await withSession(world, "session-a", "token-a"));
  await world.sessions.insert(await withSession(world, "session-b", "token-b"));

  const { revokedSessions, events } = await changePassword(world);

  assert.equal(revokedSessions, 2);
  assert.deepEqual(eventTypes(events), ["SessionRevoked", "SessionRevoked"]);
  assertCarriesNoSecret(events, [PASSWORD, NEXT_PASSWORD, world.hasher.encode(NEXT_PASSWORD)]);
});

test("resetPassword forwards the SessionRevoked events of D33 and never the token or the password", async () => {
  const world = setup();
  await world.sessions.insert(await withSession(world, "session-a", "token-a"));

  await world.challenges.insert(
    buildChallenge({
      userId: "user-1",
      purpose: "reset_password",
      tokenHash: await world.tokens.hash(RESET_TOKEN),
      expiresAt: new Date(NOW.getTime() + HOUR),
    }),
  );

  const result = await ResetPassword.execute(
    world.unitOfWork,
    world.users,
    world.credentials,
    world.challenges,
    world.sessions,
    world.hasher,
    world.tokens,
    world.clock,
    { token: RESET_TOKEN, newPassword: NEXT_PASSWORD },
  );

  assert.equal(result.revokedSessions, 1);
  assert.deepEqual(eventTypes(result.events), ["SessionRevoked"]);
  assertCarriesNoSecret(result.events, [
    RESET_TOKEN,
    await world.tokens.hash(RESET_TOKEN),
    NEXT_PASSWORD,
  ]);
});

test("a rejected case carries no events and writes nothing to undo", async () => {
  const world = setup();
  await world.sessions.insert(await withSession(world, "session-a", "token-a"));

  const error = await changePassword(world, "wrong password").catch((caught) => caught);

  assert.equal(error.name, "WrongPasswordError");
  assert.ok(!("events" in error), "a rejection must not carry events");
  assert.equal(world.sessions.calls.revoke, 0);
  assert.equal(world.sessions.byId("session-a").revokedAt, undefined);
});
