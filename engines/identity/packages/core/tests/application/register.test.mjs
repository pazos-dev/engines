import assert from "node:assert/strict";
import test from "node:test";

import { ApplicationError, EmailError, Register, User } from "../../dist/index.js";
import {
  buildUser,
  createClock,
  createCredentialRepository,
  createIdGenerator,
  createPasswordHasher,
  createUserRepository,
} from "./fakes.mjs";

function setup(initialUsers = []) {
  return {
    clock: createClock(),
    ids: createIdGenerator("user"),
    hasher: createPasswordHasher(),
    users: createUserRepository(initialUsers),
    credentials: createCredentialRepository(),
  };
}

function register(world, input) {
  return Register.execute(
    world.users,
    world.credentials,
    world.hasher,
    world.ids,
    world.clock,
    input,
  );
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof ApplicationError, `expected an ApplicationError, got ${error.name}`);
    assert.equal(error.name, name);
    return true;
  });
}

test("register creates an active user with the email normalized", async () => {
  const world = setup();

  const result = await register(world, { email: "  Ana@Example.COM  ", password: "correct horse" });

  assert.ok(result.user instanceof User);
  assert.equal(result.user.email.value, "ana@example.com");
  assert.equal(result.user.status, "active");
  assert.equal(result.user.id.value, "user-1");
});

test("register stores the hash the hasher produced with its algorithm and the clock instant", async () => {
  const world = setup();

  const result = await register(world, { email: "ana@example.com", password: "correct horse" });
  const credential = world.credentials.forUser(result.user.id);

  assert.ok(credential !== null);
  assert.equal(credential.userId.value, result.user.id.value);
  assert.equal(credential.passwordHash, await world.hasher.hash("correct horse"));
  assert.equal(credential.algorithm, "scrypt");
  assert.equal(credential.updatedAt.toISOString(), world.clock.iso());
  assert.notEqual(credential.passwordHash, "correct horse");
});

test("register answers a result object that carries the user and no secret", async () => {
  const world = setup();

  const result = await register(world, { email: "ana@example.com", password: "correct horse" });

  assert.deepEqual(Object.keys(result), ["user"]);
  assert.ok(!JSON.stringify(result).includes("correct horse"));
});

test("register does not trim the password before hashing it", async () => {
  const world = setup();

  await register(world, { email: "ana@example.com", password: "  spaced  " });

  assert.equal(world.hasher.calls.hash, 1);
  assert.equal(world.hasher.calls.verify, 0);
  assert.equal(world.credentials.forUser("user-1").passwordHash, world.hasher.encode("  spaced  "));
});

test("register rejects an email that is already registered", async () => {
  const world = setup([buildUser({ email: "ana@example.com" })]);

  await rejectsWith(
    register(world, { email: "ana@example.com", password: "correct horse" }),
    "EmailAlreadyRegisteredError",
  );
});

test("register treats the same address in another case as already registered", async () => {
  const world = setup([buildUser({ email: "ana@example.com" })]);

  await rejectsWith(
    register(world, { email: "ANA@Example.com", password: "correct horse" }),
    "EmailAlreadyRegisteredError",
  );
});

test("register rejects the duplicate before paying for the hash or writing", async () => {
  const world = setup([buildUser({ email: "ana@example.com" })]);

  await rejectsWith(
    register(world, { email: "ana@example.com", password: "correct horse" }),
    "EmailAlreadyRegisteredError",
  );

  assert.equal(world.users.calls.findByEmail, 1);
  assert.equal(world.hasher.calls.hash, 0);
  assert.equal(world.users.calls.insert, 0);
  assert.equal(world.credentials.calls.save, 0);
});

test("register rejects with the same error when the unique key answers the race", async () => {
  const owner = buildUser({ email: "ana@example.com" });
  const world = setup();
  const racing = {
    findByEmail: async () => null,
    insert: async () => ({ status: "emailTaken", user: owner }),
  };

  await rejectsWith(
    register({ ...world, users: racing }, { email: "ana@example.com", password: "correct" }),
    "EmailAlreadyRegisteredError",
  );

  assert.equal(world.credentials.calls.save, 0);
});

test("register rejects an absent password as missing, before hashing or writing", async () => {
  const world = setup();

  await rejectsWith(
    register(world, { email: "ana@example.com", password: undefined }),
    "MissingPasswordError",
  );

  assert.equal(world.hasher.calls.hash, 0);
  assert.equal(world.users.calls.insert, 0);
  assert.equal(world.credentials.calls.save, 0);
});

test("register rejects a password that arrived invalid, null included", async () => {
  for (const password of [null, "", "   ", 42, {}, ["correct"]]) {
    const world = setup();

    await rejectsWith(
      register(world, { email: "ana@example.com", password }),
      "InvalidPlainPasswordError",
    );

    assert.equal(world.hasher.calls.hash, 0);
  }
});

test("register rejects a malformed email through the domain before asking a port", async () => {
  const world = setup();

  await assert.rejects(
    register(world, { email: "not-an-address", password: "correct horse" }),
    EmailError,
  );

  assert.equal(world.users.calls.findByEmail, 0);
  assert.equal(world.hasher.calls.hash, 0);
});
