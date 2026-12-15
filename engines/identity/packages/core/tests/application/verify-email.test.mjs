import assert from "node:assert/strict";
import test from "node:test";

import { DomainError, User, VERIFY_EMAIL_TTL_MS, VerifyEmail } from "../../dist/index.js";
import { buildChallenge, createIdentityChallengeRepository } from "./challenge-fakes.mjs";
import {
  buildUser,
  createClock,
  createTokenGenerator,
  createUserRepository,
  createUserUnitOfWork,
} from "./fakes.mjs";

const NOW = new Date("2024-05-01T00:00:00.000Z");
const TOKEN = "verify-token-abc";
const EXPIRES_AT = new Date(NOW.getTime() + VERIFY_EMAIL_TTL_MS);

/** Un desafio guardado con el hash del token que va a presentar el test. */
async function challengeRecord(tokens, options = {}) {
  const {
    token = TOKEN,
    userId = "user-1",
    purpose = "verify_email",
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

/**
 * Un mundo con reloj, generador de tokens y repositorios en memoria. `challenges` por defecto es un
 * unico desafio del token del test; `[]` es un token desconocido.
 */
async function setup({ at = NOW, users = [buildUser()], challenges } = {}) {
  const tokens = createTokenGenerator();
  const records = [];

  for (const options of challenges ?? [{}]) {
    records.push(await challengeRecord(tokens, options));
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

function verify(world, token) {
  return VerifyEmail.execute(
    world.unitOfWork,
    world.users,
    world.challenges,
    world.tokens,
    world.clock,
    { token },
  );
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof DomainError, `expected a DomainError, got ${error.name}`);
    assert.equal(error.name, name);
    return true;
  });
}

test("verifyEmail consumes the challenge and verifies the email at the clock instant", async () => {
  const world = await setup();
  const hashesBefore = world.tokens.calls.hash;

  const result = await verify(world, TOKEN);

  assert.ok(result.user instanceof User);
  assert.equal(result.user.isEmailVerified, true);
  assert.equal(result.user.emailVerifiedAt.toISOString(), NOW.toISOString());
  assert.equal(world.users.byId("user-1").isEmailVerified, true);
  assert.equal(world.users.calls.update, 1);
  assert.equal(world.users.calls.insert, 0);
  assert.equal(world.tokens.calls.hash - hashesBefore, 1);

  const stored = world.challenges.forToken(await world.tokens.hash(TOKEN), "verify_email");
  assert.equal(stored.challenge.consumedAt.toISOString(), NOW.toISOString());
  assert.equal(world.challenges.calls.consumeOnce, 1);
});

test("verifyEmail answers a result that carries the user and never the token", async () => {
  const world = await setup();

  const result = await verify(world, TOKEN);
  const serialized = JSON.stringify(result);

  assert.deepEqual(Object.keys(result), ["user"]);
  assert.ok(!serialized.includes(TOKEN));
  assert.ok(!serialized.includes(await world.tokens.hash(TOKEN)));
});

test("verifyEmail accepts the challenge one millisecond before it expires", async () => {
  const at = new Date(EXPIRES_AT.getTime() - 1);
  const world = await setup({ at });

  const result = await verify(world, TOKEN);

  assert.equal(result.user.emailVerifiedAt.toISOString(), at.toISOString());
});

test("verifyEmail refuses the challenge at and after the expiry instant", async () => {
  for (const at of [EXPIRES_AT, new Date(EXPIRES_AT.getTime() + 1)]) {
    const world = await setup({ at });

    await rejectsWith(verify(world, TOKEN), "UnknownChallengeError");

    assert.equal(world.users.calls.update, 0);
    assert.equal(world.challenges.calls.consumeOnce, 1);
  }
});

test("verifyEmail refuses an already consumed challenge and changes nothing", async () => {
  const world = await setup({ challenges: [{ consumedAt: NOW }] });

  await rejectsWith(verify(world, TOKEN), "UnknownChallengeError");

  assert.equal(world.users.calls.update, 0);
  assert.equal(world.challenges.calls.consumeOnce, 1);
});

test("verifyEmail refuses a token issued for another purpose, which stays unconsumed", async () => {
  const world = await setup({ challenges: [{ purpose: "reset_password" }] });

  await rejectsWith(verify(world, TOKEN), "UnknownChallengeError");

  const stored = world.challenges.forToken(await world.tokens.hash(TOKEN), "reset_password");
  assert.equal(stored.challenge.isConsumed, false);
  assert.equal(world.users.calls.update, 0);
  assert.equal(world.challenges.calls.consumeOnce, 0);
});

test("verifyEmail answers an unknown token exactly like a token of another purpose", async () => {
  const wrongPurpose = await setup({ challenges: [{ purpose: "reset_password" }] });
  const unknown = await setup({ challenges: [] });

  const first = await verify(wrongPurpose, TOKEN).catch((error) => error);
  const second = await verify(unknown, TOKEN).catch((error) => error);

  assert.equal(first.name, second.name);
  assert.equal(first.message, second.message);
  assert.ok(!first.message.includes(TOKEN));
});

test("verifyEmail refuses a challenge whose user no longer exists", async () => {
  const world = await setup({ users: [] });

  await rejectsWith(verify(world, TOKEN), "ChallengeUserNotFoundError");

  assert.equal(world.users.calls.update, 0);
  assert.equal(world.challenges.calls.consumeOnce, 0);
});

test("verifyEmail refuses an email that was already verified", async () => {
  const world = await setup({ users: [buildUser({ emailVerifiedAt: NOW })] });

  await rejectsWith(verify(world, TOKEN), "EmailAlreadyVerifiedError");

  assert.equal(world.users.calls.update, 0);
});

test("verifyEmail refuses a deleted user through the aggregate", async () => {
  const world = await setup({ users: [buildUser({ status: "deleted" })] });

  await rejectsWith(verify(world, TOKEN), "DeletedUserCannotVerifyError");

  assert.equal(world.users.calls.update, 0);
});

test("verifyEmail rejects an absent token as missing and an invalid one as invalid (L13)", async () => {
  const world = await setup();
  const hashesBefore = world.tokens.calls.hash;

  await rejectsWith(verify(world, undefined), "MissingChallengeTokenError");

  for (const token of [null, "", "   ", 42, {}, ["token"]]) {
    await rejectsWith(verify(world, token), "InvalidChallengeTokenError");
  }

  assert.equal(world.tokens.calls.hash, hashesBefore);
  assert.equal(world.challenges.calls.findByTokenHash, 0);
});

test("verifyEmail does not trim the token before hashing it", async () => {
  const world = await setup({ challenges: [{ token: "  spaced  " }] });

  await verify(world, "  spaced  ");

  assert.equal(world.challenges.asked[0], `verify_email:${await world.tokens.hash("  spaced  ")}`);
});
