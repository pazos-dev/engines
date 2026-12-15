import assert from "node:assert/strict";
import test from "node:test";

import {
  ChangePassword,
  RESET_PASSWORD_TTL_MS,
  ResetPassword,
  VerifyEmail,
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
  createUserUnitOfWork,
} from "./fakes.mjs";

const NOW = new Date("2024-05-01T00:00:00.000Z");
const CURRENT = "correct horse";
const NEXT = "battery staple";
const VERIFY_TOKEN = "verify-token-atomic";
const RESET_TOKEN = "reset-token-atomic";

async function setupChange({
  credentials,
  sessions = [],
  users = [buildUser({ id: "user-1" })],
  clock = createClock(NOW),
} = {}) {
  const hasher = createPasswordHasher();
  const tokens = createTokenGenerator();
  const journal = [];
  const credentialRepository = createCredentialRepository(
    credentials ?? [buildCredential({ passwordHash: hasher.encode(CURRENT), updatedAt: NOW })],
  );
  const sessionRepository = createSessionRepository(sessions, journal);
  const userRepository = createUserRepository(users);

  return {
    clock,
    hasher,
    tokens,
    journal,
    users: userRepository,
    credentials: credentialRepository,
    sessions: sessionRepository,
    unitOfWork: createUserUnitOfWork({
      journal,
      resources: [userRepository, credentialRepository, sessionRepository],
    }),
  };
}

async function liveSessions() {
  const tokens = createTokenGenerator();

  return [
    buildSession({ id: "session-a", tokenHash: await tokens.hash("a") }),
    buildSession({ id: "session-b", tokenHash: await tokens.hash("b") }),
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

async function setupVerify({ at = NOW, users = [buildUser()], challenges } = {}) {
  const tokens = createTokenGenerator();
  const records = [];

  for (const options of challenges ?? [{}]) {
    const {
      token = VERIFY_TOKEN,
      userId = "user-1",
      purpose = "verify_email",
      expiresAt = new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
      consumedAt,
    } = options;

    records.push(
      buildChallenge({
        userId,
        purpose,
        tokenHash: await tokens.hash(token),
        expiresAt,
        consumedAt,
      }),
    );
  }

  const userRepository = createUserRepository(users);
  const challengeRepository = createIdentityChallengeRepository(records);

  return {
    tokens,
    clock: createClock(at),
    users: userRepository,
    challenges: challengeRepository,
    unitOfWork: createUserUnitOfWork({
      resources: [userRepository, challengeRepository],
    }),
  };
}

function verify(world) {
  return VerifyEmail.execute(
    world.unitOfWork,
    world.users,
    world.challenges,
    world.tokens,
    world.clock,
    { token: VERIFY_TOKEN },
  );
}

async function setupReset({ at = NOW } = {}) {
  const clock = createClock(at);
  const tokens = createTokenGenerator();
  const hasher = createPasswordHasher();
  const challengeRepository = createIdentityChallengeRepository([
    buildChallenge({
      userId: "user-1",
      purpose: "reset_password",
      tokenHash: await tokens.hash(RESET_TOKEN),
      expiresAt: new Date(NOW.getTime() + RESET_PASSWORD_TTL_MS),
    }),
  ]);

  return {
    clock,
    tokens,
    hasher,
    users: createUserRepository([buildUser()]),
    credentials: createCredentialRepository([
      buildCredential({ passwordHash: hasher.encode(CURRENT), updatedAt: NOW }),
    ]),
    sessions: createSessionRepository([]),
    challenges: challengeRepository,
    unitOfWork: createUnitOfWork(),
  };
}

test("changePassword runs the credential save and revocations inside the user lock", async () => {
  const world = await setupChange({ sessions: await liveSessions() });

  const result = await change(world);

  assert.equal(result.revokedSessions, 2);
  assert.equal(world.unitOfWork.calls.runLocked, 1);
  assert.deepEqual(world.unitOfWork.locks, ["user-1"]);
  assert.equal(world.journal[0], "lock:user-1");
  assert.equal(world.journal.at(-1), "unlock:user-1");
  assert.equal(world.journal.includes("revoke"), true);
});

test("changePassword rolls back the credential and the revocations when revoking fails", async () => {
  const world = await setupChange({ sessions: await liveSessions() });
  const originalHash = world.credentials.forUser("user-1").passwordHash;
  const live = world.sessions;
  let revocations = 0;
  const flaky = {
    ...live,
    async revoke(sessionId, now) {
      revocations += 1;

      if (revocations === 2) {
        throw new Error("revoke failed");
      }

      return live.revoke(sessionId, now);
    },
  };

  world.sessions = flaky;
  world.unitOfWork = createUserUnitOfWork({
    resources: [world.users, world.credentials, world.sessions],
  });

  await assert.rejects(() => change(world), /revoke failed/);

  assert.equal(revocations, 2);
  assert.equal(world.credentials.forUser("user-1").passwordHash, originalHash);
  assert.equal(world.sessions.byId("session-a").revokedAt, undefined);
  assert.equal(world.sessions.byId("session-b").revokedAt, undefined);
});

test("changePassword rechecks the verified credential under the lock and refuses if it changed", async () => {
  const world = await setupChange();
  const changedHash = world.hasher.encode("another password");
  world.credentials = createCredentialRepository(
    [
      buildCredential({
        passwordHash: world.hasher.encode(CURRENT),
        updatedAt: NOW,
      }),
    ],
    {
      swapAfterFirstRead: () => buildCredential({ passwordHash: changedHash, updatedAt: NOW }),
    },
  );
  world.unitOfWork = createUserUnitOfWork({
    resources: [world.users, world.credentials, world.sessions],
  });

  await assert.rejects(
    () => change(world),
    (error) => {
      assert.equal(error.name, "WrongPasswordError");
      return true;
    },
  );

  assert.equal(world.credentials.forUser("user-1").passwordHash, changedHash);
  assert.equal(world.credentials.calls.save, 0);
  assert.equal(world.sessions.calls.revoke, 0);
});

test("verifyEmail leaves the challenge unconsumed when saving the user fails", async () => {
  const world = await setupVerify();
  const savedUsers = world.users;
  world.users = {
    ...savedUsers,
    async update() {
      throw new Error("user save failed");
    },
  };
  world.unitOfWork = createUserUnitOfWork({
    resources: [world.users, world.challenges],
  });

  await assert.rejects(() => verify(world), /user save failed/);

  const stored = world.challenges.forToken(await world.tokens.hash(VERIFY_TOKEN), "verify_email");
  assert.equal(stored.challenge.isConsumed, false);
  assert.equal(world.challenges.calls.consumeOnce, 1);
  assert.equal(savedUsers.byId("user-1").isEmailVerified, false);
});

test("verifyEmail claims the challenge only once when two requests race", async () => {
  const world = await setupVerify();

  const results = await Promise.allSettled([verify(world), verify(world)]);
  const fulfilled = results.filter((result) => result.status === "fulfilled");
  const rejected = results.filter((result) => result.status === "rejected");

  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.name, "UnknownChallengeError");
  assert.equal(world.users.calls.update, 1);
  assert.equal(world.challenges.calls.consumeOnce, 2);
  assert.equal(world.unitOfWork.calls.runLocked, 2);
  assert.deepEqual(world.unitOfWork.locks, ["user-1", "user-1"]);

  const stored = world.challenges.forToken(await world.tokens.hash(VERIFY_TOKEN), "verify_email");
  assert.equal(stored.challenge.isConsumed, true);
});

test("resetPassword reads the clock inside the lock so an expired challenge is refused", async () => {
  const world = await setupReset({ at: new Date(NOW.getTime() + RESET_PASSWORD_TTL_MS - 1) });
  const base = world.unitOfWork;
  const expiresAt = new Date(NOW.getTime() + RESET_PASSWORD_TTL_MS);
  const unitOfWork = {
    ...base,
    async runLocked(userId, work) {
      world.clock.set(expiresAt);
      return base.runLocked(userId, work);
    },
  };

  await assert.rejects(
    () =>
      ResetPassword.execute(
        unitOfWork,
        world.users,
        world.credentials,
        world.challenges,
        world.sessions,
        world.hasher,
        world.tokens,
        world.clock,
        { token: RESET_TOKEN, newPassword: NEXT },
      ),
    (error) => {
      assert.equal(error.name, "UnknownChallengeError");
      return true;
    },
  );

  assert.equal(world.credentials.forUser("user-1").passwordHash, world.hasher.encode(CURRENT));
  assert.equal(world.credentials.calls.save, 0);
  assert.equal(world.challenges.calls.consumeOnce, 1);
});
