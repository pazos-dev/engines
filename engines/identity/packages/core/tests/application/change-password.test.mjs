import assert from "node:assert/strict";
import test from "node:test";

import { ApplicationError, ChangePassword, UserIdError } from "../../dist/index.js";
import {
  buildCredential,
  buildSession,
  buildUser,
  createClock,
  createCredentialRepository,
  createPasswordHasher,
  createSessionRepository,
  createTokenGenerator,
  createUserRepository,
  createUserUnitOfWork,
} from "./fakes.mjs";

const NOW = new Date("2024-05-01T00:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const CURRENT = "correct horse";
const NEXT = "battery staple";

async function setup({
  credentials,
  sessions = [],
  users = [buildUser({ id: "user-1" })],
  clock = createClock(NOW),
} = {}) {
  const hasher = createPasswordHasher();
  const tokens = createTokenGenerator();
  const credentialRepository = createCredentialRepository(
    credentials ?? [
      buildCredential({
        passwordHash: hasher.encode(CURRENT),
        updatedAt: new Date(NOW.getTime()),
      }),
    ],
  );
  const sessionRepository = createSessionRepository(sessions);
  const userRepository = createUserRepository(users);

  return {
    clock,
    hasher,
    tokens,
    users: userRepository,
    credentials: credentialRepository,
    sessions: sessionRepository,
    unitOfWork: createUserUnitOfWork({
      resources: [userRepository, credentialRepository, sessionRepository],
    }),
  };
}

/** Tres sesiones vivas de `user-1` y una de otro usuario: D33 tiene que tumbar las tres. */
async function liveSessions(world) {
  const hash = (name) => world.tokens.hash(name);

  return [
    buildSession({ id: "session-a", tokenHash: await hash("a") }),
    buildSession({
      id: "session-b",
      // Emitida antes del reloj de consulta: desde S9 una sesion no esta activa antes de su
      // emision, y una sesion "viva" no puede vivir en el futuro.
      issuedAt: new Date(NOW.getTime() - HOUR),
      tokenHash: await hash("b"),
    }),
    buildSession({ id: "session-c", userId: "user-2", tokenHash: await hash("c") }),
  ];
}

function change(world, input = {}) {
  return ChangePassword.execute(
    world.unitOfWork,
    world.users,
    world.credentials,
    world.sessions,
    world.hasher,
    world.clock,
    {
      userId: "user-1",
      currentPassword: CURRENT,
      newPassword: NEXT,
      ...input,
    },
  );
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof ApplicationError, `expected an ApplicationError, got ${error.name}`);
    assert.equal(error.name, name);
    return true;
  });
}

test("changePassword stores the new hash with the hasher algorithm and the clock instant", async () => {
  const world = await setup();

  await change(world);

  const stored = world.credentials.forUser("user-1");
  assert.equal(world.hasher.calls.verify, 1);
  assert.equal(world.hasher.calls.hash, 1);
  assert.equal(stored.passwordHash, world.hasher.encode(NEXT));
  assert.equal(stored.algorithm, "scrypt");
  assert.equal(stored.updatedAt.toISOString(), NOW.toISOString());
  assert.notEqual(stored.passwordHash, NEXT);
});

test("changePassword answers only how many sessions it revoked", async () => {
  const world = await setup();
  world.sessions = createSessionRepository(await liveSessions(world));

  const result = await change(world);

  assert.deepEqual(Object.keys(result), ["revokedSessions", "events"]);
  assert.equal(result.revokedSessions, 2);
  assert.ok(!JSON.stringify(result).includes(NEXT));
  assert.ok(!JSON.stringify(result).includes(world.hasher.encode(NEXT)));
});

test("changePassword revokes every session of the user (D33)", async () => {
  const world = await setup();
  world.sessions = createSessionRepository(await liveSessions(world));

  await change(world);

  assert.equal(world.sessions.byId("session-a").revokedAt.toISOString(), NOW.toISOString());
  assert.equal(world.sessions.byId("session-b").revokedAt.toISOString(), NOW.toISOString());
  assert.equal(world.sessions.byId("session-c").revokedAt, undefined);
});

test("changePassword refuses a wrong current password and changes nothing", async () => {
  const world = await setup();
  world.sessions = createSessionRepository(await liveSessions(world));
  const before = world.credentials.forUser("user-1").passwordHash;

  await rejectsWith(change(world, { currentPassword: "not the password" }), "WrongPasswordError");

  assert.equal(world.credentials.forUser("user-1").passwordHash, before);
  assert.equal(world.credentials.calls.save, 0);
  assert.equal(world.hasher.calls.hash, 0);
  assert.equal(world.sessions.calls.revoke, 0);
});

test("changePassword of a user without a credential row cannot prove anything", async () => {
  const world = await setup({ credentials: [] });

  await rejectsWith(change(world), "WrongPasswordError");
  assert.equal(world.credentials.calls.save, 0);
});

test("changePassword rejects an absent current password as missing, before asking a port", async () => {
  const world = await setup();

  await rejectsWith(change(world, { currentPassword: undefined }), "MissingPasswordError");

  assert.equal(world.credentials.calls.findByUserId, 0);
  assert.equal(world.hasher.calls.verify, 0);
});

test("changePassword rejects an absent new password as missing, before asking a port", async () => {
  const world = await setup();

  await rejectsWith(change(world, { newPassword: undefined }), "MissingPasswordError");

  assert.equal(world.credentials.calls.findByUserId, 0);
});

test("changePassword rejects passwords that arrived invalid, null included", async () => {
  for (const password of [null, "", "   ", 42, {}, ["correct"]]) {
    const current = await setup();
    await rejectsWith(change(current, { currentPassword: password }), "InvalidPlainPasswordError");

    const next = await setup();
    await rejectsWith(change(next, { newPassword: password }), "InvalidPlainPasswordError");

    assert.equal(current.credentials.calls.findByUserId, 0);
    assert.equal(next.credentials.calls.findByUserId, 0);
  }
});

test("changePassword refuses a missing or invalid user id through the domain", async () => {
  const world = await setup();

  for (const userId of [undefined, null, "", "   "]) {
    await assert.rejects(change(world, { userId }), UserIdError);
  }

  assert.equal(world.credentials.calls.save, 0);
});

test("changePassword does not trim the new password before hashing it", async () => {
  const world = await setup();

  await change(world, { newPassword: "  spaced  " });

  assert.equal(world.credentials.forUser("user-1").passwordHash, world.hasher.encode("  spaced  "));
});

test("changePassword refuses a user with no live session without failing the change", async () => {
  const world = await setup();

  const result = await change(world);

  assert.equal(result.revokedSessions, 0);
  assert.equal(world.credentials.forUser("user-1").passwordHash, world.hasher.encode(NEXT));
});
