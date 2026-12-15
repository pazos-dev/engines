import assert from "node:assert/strict";
import test from "node:test";

import {
  DomainError,
  EmailError,
  RequestPasswordReset,
  RESET_PASSWORD_TTL_MS,
  ResetPassword,
  UserId,
} from "../../dist/index.js";
import { buildChallenge, createIdentityChallengeRepository } from "./challenge-fakes.mjs";
import {
  buildCredential,
  buildSession,
  buildUser,
  createClock,
  createCredentialRepository,
  createPasswordHasher,
  createSessionRepository,
  createTokenGenerator,
  createUnitOfWork,
  createUserRepository,
} from "./fakes.mjs";

const NOW = new Date("2024-05-01T00:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const TOKEN = "reset-token-abc";
const OLD_PASSWORD = "correct horse";
const NEW_PASSWORD = "battery staple";
const EXPIRES_AT = new Date(NOW.getTime() + RESET_PASSWORD_TTL_MS);

async function challengeRecord(tokens, options = {}) {
  const {
    token = TOKEN,
    userId = "user-1",
    purpose = "reset_password",
    expiresAt = EXPIRES_AT,
    consumedAt,
  } = options;

  return buildChallenge({
    userId,
    purpose,
    tokenHash: await tokens.hash(token),
    expiresAt,
    consumedAt,
  });
}

async function setup({
  at = NOW,
  users = [buildUser()],
  credentials,
  sessions = [],
  challenges,
} = {}) {
  const clock = createClock(at);
  const tokens = createTokenGenerator();
  const hasher = createPasswordHasher();
  const records = [];

  for (const options of challenges ?? [{}]) {
    records.push(await challengeRecord(tokens, options));
  }

  return {
    unitOfWork: createUnitOfWork(),
    clock,
    tokens,
    hasher,
    users: createUserRepository(users),
    credentials: createCredentialRepository(
      credentials ?? [
        buildCredential({
          passwordHash: hasher.encode(OLD_PASSWORD),
          updatedAt: new Date(NOW.getTime()),
        }),
      ],
    ),
    sessions: createSessionRepository(sessions),
    challenges: createIdentityChallengeRepository(records),
  };
}

function request(world, email = "ana@example.com") {
  return RequestPasswordReset.execute(
    world.unitOfWork,
    world.users,
    world.challenges,
    world.tokens,
    world.clock,
    { email },
  );
}

function reset(world, input = {}) {
  return ResetPassword.execute(
    world.unitOfWork,
    world.users,
    world.credentials,
    world.challenges,
    world.sessions,
    world.hasher,
    world.tokens,
    world.clock,
    { token: TOKEN, newPassword: NEW_PASSWORD, ...input },
  );
}

/** Dos sesiones vivas de `user-1` y una de otro usuario: D33 tiene que tumbar las dos. */
async function liveSessions(world) {
  const hash = (name) => world.tokens.hash(name);

  return [
    buildSession({ id: "session-a", tokenHash: await hash("a") }),
    buildSession({
      id: "session-b",
      // Emitida antes del reloj de consulta (S9): una sesion no esta activa antes de su emision.
      issuedAt: new Date(NOW.getTime() - HOUR),
      absoluteExpiresAt: new Date(NOW.getTime() + 7 * DAY - HOUR),
      tokenHash: await hash("b"),
    }),
    buildSession({ id: "session-c", userId: "user-2", tokenHash: await hash("c") }),
  ];
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof DomainError, `expected a DomainError, got ${error.name}`);
    assert.equal(error.name, name);
    return true;
  });
}

test("requestPasswordReset issues one reset_password challenge and answers the raw token", async () => {
  const world = await setup();

  const result = await request(world);

  assert.deepEqual(Object.keys(result), ["token"]);
  assert.equal(typeof result.token, "string");

  const stored = world.challenges.forUser("user-1", "reset_password");
  assert.equal(stored.length, 1);
  assert.equal(stored[0].challenge.tokenHash, await world.tokens.hash(result.token));
  assert.equal(stored[0].challenge.purpose, "reset_password");
  assert.equal(stored[0].challenge.expiresAt.toISOString(), EXPIRES_AT.toISOString());
  assert.equal(stored[0].challenge.consumedAt, undefined);
  assert.equal(world.challenges.calls.insert, 1);
});

test("requestPasswordReset answers an unknown email with the same shape and no token", async () => {
  const world = await setup({ users: [], challenges: [] });

  const result = await request(world);

  assert.deepEqual(Object.keys(result), ["token"]);
  assert.equal(result.token, null);
  assert.equal(world.challenges.size(), 0);
  assert.equal(world.challenges.calls.insert, 0);
  assert.equal(world.challenges.calls.deleteByUserAndPurpose, 0);
});

test("requestPasswordReset of an inactive account is not distinguishable from an unknown one", async () => {
  const unknown = await setup({ users: [], challenges: [] });
  const suspended = await setup({ users: [buildUser({ status: "suspended" })], challenges: [] });

  const first = await request(unknown);
  const second = await request(suspended);

  assert.deepEqual(second, first);
  assert.equal(suspended.challenges.size(), 0);
  assert.equal(suspended.challenges.calls.insert, 0);
});

test("requestPasswordReset does the same token work whether or not the account exists", async () => {
  const unknown = await setup({ users: [] });
  const known = await setup();

  await request(unknown);
  await request(known);

  assert.equal(unknown.tokens.calls.issue, known.tokens.calls.issue);
});

test("requestPasswordReset refuses a malformed email through the domain", async () => {
  const world = await setup();

  await assert.rejects(request(world, "not-an-email"), EmailError);

  assert.equal(world.users.calls.findByEmail, 0);
  assert.equal(world.tokens.calls.issue, 0);
});

test("a second requestPasswordReset leaves exactly one live challenge for the user", async () => {
  const world = await setup();

  const first = await request(world);
  const second = await request(world);

  const stored = world.challenges.forUser("user-1", "reset_password");
  assert.equal(stored.length, 1);
  assert.equal(stored[0].challenge.tokenHash, await world.tokens.hash(second.token));
  assert.equal(world.challenges.calls.deleteByUserAndPurpose, 2);

  // El enlace anterior ya no resuelve: no queda un segundo camino vivo.
  await rejectsWith(reset(world, { token: first.token }), "UnknownChallengeError");
  assert.equal(world.credentials.forUser("user-1").passwordHash, world.hasher.encode(OLD_PASSWORD));
});

test("requestPasswordReset touches only the reset challenges of that user", async () => {
  const world = await setup({
    challenges: [
      { purpose: "verify_email", token: "verify-token" },
      { purpose: "reset_password", token: "other-reset-token", userId: "user-2" },
    ],
  });

  await request(world);

  assert.equal(world.challenges.forUser("user-1", "verify_email").length, 1);
  assert.equal(world.challenges.forUser("user-2", "reset_password").length, 1);
  assert.equal(world.challenges.forUser("user-1", "reset_password").length, 1);
});

test("resetPassword stores the new hash and consumes the challenge", async () => {
  const world = await setup();

  const result = await reset(world);

  const stored = world.credentials.forUser("user-1");
  assert.equal(stored.passwordHash, world.hasher.encode(NEW_PASSWORD));
  assert.notEqual(stored.passwordHash, OLD_PASSWORD);
  assert.equal(stored.algorithm, "scrypt");
  assert.equal(stored.updatedAt.toISOString(), NOW.toISOString());
  assert.equal(world.hasher.calls.hash, 1);
  assert.equal(world.unitOfWork.calls.runLocked, 1);
  assert.deepEqual(world.unitOfWork.locked, ["user-1"]);
  assert.equal(world.challenges.calls.consumeOnce, 1);

  const challenge = world.challenges.forUser("user-1", "reset_password")[0];
  assert.equal(challenge.challenge.consumedAt.toISOString(), NOW.toISOString());
  assert.deepEqual(Object.keys(result), ["revokedSessions", "events"]);
});

test("resetPassword revokes every session of the user (D33)", async () => {
  const world = await setup();
  world.sessions = createSessionRepository(await liveSessions(world));

  const before = (await world.sessions.listActiveByUser(new UserId("user-1"), NOW)).length;
  const result = await reset(world);
  const after = (await world.sessions.listActiveByUser(new UserId("user-1"), NOW)).length;

  assert.equal(before, 2);
  assert.equal(after, 0);
  assert.equal(result.revokedSessions, 2);
  assert.equal(world.sessions.byId("session-a").revokedAt.toISOString(), NOW.toISOString());
  assert.equal(world.sessions.byId("session-b").revokedAt.toISOString(), NOW.toISOString());
  assert.equal(world.sessions.byId("session-c").revokedAt, undefined);
});

test("resetPassword writes a first credential for an account that had none", async () => {
  const world = await setup({ credentials: [] });

  await reset(world);

  assert.equal(world.credentials.forUser("user-1").passwordHash, world.hasher.encode(NEW_PASSWORD));
  assert.equal(world.credentials.forUser("user-1").algorithm, "scrypt");
});

test("resetPassword of an inactive account sets the password and still cannot enter", async () => {
  // No se mira el estado del usuario: la cuenta suspendida sigue afuera por `Login`, y negarse aca
  // solo impediria arreglar la contrasena de una cuenta que despues se reactiva.
  const world = await setup({ users: [buildUser({ status: "suspended" })] });

  await reset(world);

  assert.equal(world.credentials.forUser("user-1").passwordHash, world.hasher.encode(NEW_PASSWORD));
});

test("resetPassword accepts the challenge one millisecond before it expires", async () => {
  const at = new Date(EXPIRES_AT.getTime() - 1);
  const world = await setup({ at });

  await reset(world);

  assert.equal(world.credentials.forUser("user-1").passwordHash, world.hasher.encode(NEW_PASSWORD));
  assert.equal(world.challenges.calls.consumeOnce, 1);
});

test("resetPassword refuses the challenge at and after the expiry instant", async () => {
  for (const at of [EXPIRES_AT, new Date(EXPIRES_AT.getTime() + 1)]) {
    const world = await setup({ at });

    await rejectsWith(reset(world), "UnknownChallengeError");

    assert.equal(world.hasher.calls.hash, 1);
    assert.equal(world.credentials.calls.save, 0);
    assert.equal(world.sessions.calls.revoke, 0);
    assert.equal(world.challenges.calls.consumeOnce, 1);
  }
});

test("resetPassword refuses an already consumed challenge and changes nothing", async () => {
  const world = await setup({ challenges: [{ consumedAt: NOW }] });

  await rejectsWith(reset(world), "UnknownChallengeError");

  assert.equal(world.credentials.calls.save, 0);
  assert.equal(world.sessions.calls.revoke, 0);
  assert.equal(world.challenges.calls.consumeOnce, 1);
});

test("resetPassword refuses a verify_email token and leaves the sessions alone", async () => {
  const world = await setup({ challenges: [{ purpose: "verify_email" }] });
  world.sessions = createSessionRepository(await liveSessions(world));

  await rejectsWith(reset(world), "UnknownChallengeError");

  assert.equal(world.credentials.calls.save, 0);
  assert.equal(world.sessions.calls.revoke, 0);
  assert.equal(world.challenges.calls.consumeOnce, 0);
});

test("resetPassword answers an unknown token exactly like a token of another purpose", async () => {
  const wrongPurpose = await setup({ challenges: [{ purpose: "verify_email" }] });
  const unknown = await setup({ challenges: [] });

  const first = await reset(wrongPurpose).catch((error) => error);
  const second = await reset(unknown).catch((error) => error);

  assert.equal(first.name, second.name);
  assert.equal(first.message, second.message);
});

test("resetPassword refuses a challenge whose user no longer exists", async () => {
  const world = await setup({ users: [] });

  await rejectsWith(reset(world), "ChallengeUserNotFoundError");

  assert.equal(world.credentials.calls.save, 0);
  assert.equal(world.challenges.calls.consumeOnce, 0);
});

test("resetPassword rejects absent and invalid passwords with the shared rule (L13)", async () => {
  const world = await setup();

  await rejectsWith(reset(world, { newPassword: undefined }), "MissingPasswordError");

  for (const newPassword of [null, "", "   ", 42, {}, ["battery staple"]]) {
    await rejectsWith(reset(world, { newPassword }), "InvalidPlainPasswordError");
  }

  assert.equal(world.hasher.calls.hash, 0);
  assert.equal(world.credentials.calls.save, 0);
});

test("resetPassword rejects an absent token as missing and an invalid one as invalid (L13)", async () => {
  const world = await setup();

  await rejectsWith(reset(world, { token: undefined }), "MissingChallengeTokenError");

  for (const token of [null, "", "   ", 42, {}, ["token"]]) {
    await rejectsWith(reset(world, { token }), "InvalidChallengeTokenError");
  }

  assert.equal(world.challenges.calls.findByTokenHash, 0);
});

test("resetPassword never repeats the token, its hash or the password in an error", async () => {
  const world = await setup({ challenges: [{ purpose: "verify_email" }] });

  const error = await reset(world).catch((caught) => caught);

  assert.equal(error.name, "UnknownChallengeError");
  assert.ok(!error.message.includes(TOKEN));
  assert.ok(!error.message.includes(await world.tokens.hash(TOKEN)));
  assert.ok(!error.message.includes(NEW_PASSWORD));
  assert.ok(!error.message.includes(world.hasher.encode(NEW_PASSWORD)));
});

test("resetPassword results carry no secret", async () => {
  const world = await setup();

  const result = await reset(world);
  const serialized = JSON.stringify(result);

  assert.ok(!serialized.includes(TOKEN));
  assert.ok(!serialized.includes(NEW_PASSWORD));
  assert.ok(!serialized.includes(world.hasher.encode(NEW_PASSWORD)));
});
