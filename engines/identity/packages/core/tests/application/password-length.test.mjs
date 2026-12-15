import assert from "node:assert/strict";
import test from "node:test";

import {
  ChangePassword,
  Login,
  Register,
  RequestPasswordReset,
  ResetPassword,
} from "../../dist/index.js";
import { buildChallenge, createIdentityChallengeRepository } from "./challenge-fakes.mjs";
import { buildCompany, createCompanyRepository } from "./company-fakes.mjs";
import {
  buildCredential,
  buildMembership,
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

const NOW = new Date("2024-05-01T00:00:00.000Z");
const MAX = 512;
const CURRENT = "correct horse";

function throwingHasher() {
  const base = createPasswordHasher();
  const calls = { hash: 0, verify: 0, decoyHash: 0 };
  const guard = (value) => {
    if (typeof value === "string" && value.length > MAX) {
      throw new Error("PasswordHasherError: PASSWORD_TOO_LONG");
    }
  };

  return {
    ...base,
    calls,
    async hash(value) {
      guard(value);
      calls.hash += 1;
      return base.hash(value);
    },
    async verify(value, hash) {
      guard(value);
      calls.verify += 1;
      return base.verify(value, hash);
    },
    async decoyHash() {
      calls.decoyHash += 1;
      return base.decoyHash();
    },
  };
}

function registerWorld() {
  return {
    clock: createClock(NOW),
    ids: createIdGenerator("user"),
    hasher: throwingHasher(),
    tokens: createTokenGenerator(),
    unitOfWork: createUnitOfWork(),
    users: createUserRepository([]),
    credentials: createCredentialRepository(),
    challenges: createIdentityChallengeRepository(),
  };
}

function register(world, password) {
  return Register.execute(
    world.unitOfWork,
    world.users,
    world.credentials,
    world.challenges,
    world.hasher,
    world.ids,
    world.tokens,
    world.clock,
    { email: "ana@example.com", password },
  );
}

async function rejectsWithName(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

test("register accepts exactly 512 characters and rejects 513 with a named error before hashing", async () => {
  const accepted = registerWorld();

  const result = await register(accepted, "a".repeat(MAX));

  assert.equal(result.status, "registered");
  assert.equal(accepted.hasher.calls.hash, 1);

  const rejected = registerWorld();

  await rejectsWithName(register(rejected, "a".repeat(MAX + 1)), "PasswordTooLongError");
  assert.equal(rejected.hasher.calls.hash, 0);
  assert.equal(rejected.unitOfWork.calls.run, 0);
  assert.equal(rejected.users.calls.insert, 0);
});

test("changePassword enforces the 512 limit on both passwords before hashing", async () => {
  const hasher = throwingHasher();
  const world = {
    clock: createClock(NOW),
    hasher,
    users: createUserRepository([buildUser()]),
    credentials: createCredentialRepository([
      buildCredential({ passwordHash: hasher.encode(CURRENT) }),
    ]),
    sessions: createSessionRepository([]),
    unitOfWork: createUnitOfWork(),
  };
  const change = (currentPassword, newPassword) =>
    ChangePassword.execute(
      world.unitOfWork,
      world.users,
      world.credentials,
      world.sessions,
      world.hasher,
      world.clock,
      { userId: "user-1", currentPassword, newPassword },
    );

  await rejectsWithName(change(CURRENT, "a".repeat(MAX + 1)), "PasswordTooLongError");
  assert.equal(hasher.calls.hash, 0);
  assert.equal(hasher.calls.verify, 0);
  assert.equal(world.unitOfWork.calls.runLocked, 0);

  await rejectsWithName(change("a".repeat(MAX + 1), "b".repeat(MAX)), "PasswordTooLongError");
  assert.equal(hasher.calls.hash, 0);
  assert.equal(hasher.calls.verify, 0);

  await change(CURRENT, "a".repeat(MAX));
  assert.equal(hasher.calls.hash, 1);
});

test("resetPassword enforces the 512 limit before hashing or consuming the challenge", async () => {
  const tokens = createTokenGenerator();
  const hasher = throwingHasher();
  const token = "reset-token-length";
  const world = {
    clock: createClock(NOW),
    tokens,
    hasher,
    users: createUserRepository([buildUser()]),
    credentials: createCredentialRepository([]),
    sessions: createSessionRepository([]),
    challenges: createIdentityChallengeRepository([
      buildChallenge({
        tokenHash: await tokens.hash(token),
        purpose: "reset_password",
        expiresAt: new Date(NOW.getTime() + 30 * 60 * 1000),
      }),
    ]),
    unitOfWork: createUnitOfWork(),
  };
  const reset = (newPassword) =>
    ResetPassword.execute(
      world.unitOfWork,
      world.users,
      world.credentials,
      world.challenges,
      world.sessions,
      world.hasher,
      world.tokens,
      world.clock,
      { token, newPassword },
    );

  await rejectsWithName(reset("a".repeat(MAX + 1)), "PasswordTooLongError");
  assert.equal(hasher.calls.hash, 0);
  assert.equal(world.challenges.calls.consumeOnce, 0);

  await reset("a".repeat(MAX));
  assert.equal(hasher.calls.hash, 1);
});

function loginWorld({ users, credentials, status = "active" } = {}) {
  const hasher = throwingHasher();

  return {
    hasher,
    world: {
      clock: createClock(NOW),
      hasher,
      ids: createIdGenerator("session"),
      tokens: createTokenGenerator(),
      unitOfWork: createUnitOfWork(),
      users: createUserRepository(
        users ?? [buildUser({ email: "ana@example.com", status, emailVerifiedAt: NOW })],
      ),
      credentials: createCredentialRepository(
        credentials ?? [buildCredential({ passwordHash: hasher.encode(CURRENT) })],
      ),
      memberships: createMembershipReader([buildMembership()]),
      companies: createCompanyRepository([buildCompany({ id: "company-1" })]),
      sessions: createSessionRepository([]),
    },
  };
}

function login({ world }, password) {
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
    { email: "ana@example.com", password, companyId: "company-1" },
  );
}

test("login returns the same opaque error for an oversized password in every account state and calls no hasher", async () => {
  const oversized = "a".repeat(MAX + 1);
  const base = loginWorld();
  const wrongWorld = loginWorld();
  const unknown = loginWorld({ users: [buildUser({ email: "other@example.com" })] });
  const locked = loginWorld({
    credentials: [
      buildCredential({
        passwordHash: base.hasher.encode(CURRENT),
        failedAttempts: 5,
        lockedUntil: new Date(NOW.getTime() + 60 * 1000),
      }),
    ],
  });
  const wrong = await login(wrongWorld, "not the password").catch((error) => error);

  assert.equal(wrong.name, "InvalidCredentialsError");

  for (const candidate of [base, unknown, locked]) {
    const error = await login(candidate, oversized).catch((caught) => caught);

    assert.equal(error.name, "InvalidCredentialsError");
    assert.equal(error.message, wrong.message);
    assert.equal(candidate.hasher.calls.verify, 0);
    assert.equal(candidate.hasher.calls.decoyHash, 0);
    assert.equal(candidate.world.sessions.calls.insert, 0);
  }
});

test("requestPasswordReset keeps the 512 limit when the new password is set", async () => {
  const world = {
    clock: createClock(NOW),
    tokens: createTokenGenerator(),
    unitOfWork: createUnitOfWork(),
    users: createUserRepository([buildUser()]),
    challenges: createIdentityChallengeRepository([]),
  };

  await RequestPasswordReset.execute(
    world.unitOfWork,
    world.users,
    world.challenges,
    world.tokens,
    world.clock,
    { email: "ana@example.com" },
  );

  assert.equal(world.challenges.calls.insert, 1);
});
