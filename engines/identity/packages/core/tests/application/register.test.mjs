import assert from "node:assert/strict";
import test from "node:test";

import {
  ApplicationError,
  EmailError,
  Register,
  RegistrationError,
  User,
} from "../../dist/index.js";
import { createIdentityChallengeRepository } from "./challenge-fakes.mjs";
import {
  buildUser,
  createClock,
  createCredentialRepository,
  createIdGenerator,
  createPasswordHasher,
  createTokenGenerator,
  createUnitOfWork,
  createUserRepository,
} from "./fakes.mjs";

function setup(initialUsers = []) {
  return {
    unitOfWork: createUnitOfWork(),
    clock: createClock(),
    ids: createIdGenerator("user"),
    hasher: createPasswordHasher(),
    tokens: createTokenGenerator(),
    users: createUserRepository(initialUsers),
    credentials: createCredentialRepository(),
    challenges: createIdentityChallengeRepository(),
  };
}

function register(world, input) {
  return Register.execute(
    world.unitOfWork,
    world.users,
    world.credentials,
    world.challenges,
    world.hasher,
    world.ids,
    world.tokens,
    world.clock,
    input,
  );
}

/** Envuelve los puertos para anotar la profundidad de la unidad de trabajo en cada llamada. */
function recordDepths(world) {
  const depths = { hash: null, findByEmail: null, insert: null, save: null };

  return {
    depths,
    ...world,
    hasher: {
      ...world.hasher,
      hash: async (plainPassword) => {
        depths.hash = world.unitOfWork.depth();
        return world.hasher.hash(plainPassword);
      },
    },
    users: {
      ...world.users,
      findByEmail: async (email) => {
        depths.findByEmail = world.unitOfWork.depth();
        return world.users.findByEmail(email);
      },
      insert: async (user) => {
        depths.insert = world.unitOfWork.depth();
        return world.users.insert(user);
      },
    },
    credentials: {
      ...world.credentials,
      save: async (credential) => {
        depths.save = world.unitOfWork.depth();
        return world.credentials.save(credential);
      },
    },
  };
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

  assert.equal(result.status, "registered");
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

test("register answers a result object that carries the status, the user and no secret", async () => {
  const world = setup();

  const result = await register(world, { email: "ana@example.com", password: "correct horse" });

  assert.deepEqual(Object.keys(result), ["status", "user", "verificationToken", "events"]);
  assert.equal(typeof result.verificationToken, "string");
  assert.ok(!JSON.stringify(result).includes("correct horse"));
  const challenge = world.challenges.forUser(result.user.id, "verify_email")[0];
  assert.equal(challenge.challenge.tokenHash, await world.tokens.hash(result.verificationToken));
});

test("register does not trim the password before hashing it", async () => {
  const world = setup();

  await register(world, { email: "ana@example.com", password: "  spaced  " });

  assert.equal(world.hasher.calls.hash, 1);
  assert.equal(world.hasher.calls.verify, 0);
  assert.equal(world.credentials.forUser("user-1").passwordHash, world.hasher.encode("  spaced  "));
});

test("register answers alreadyRegistered for an email that is already registered (S12)", async () => {
  const world = setup([buildUser({ email: "ana@example.com" })]);

  const result = await register(world, { email: "ana@example.com", password: "correct horse" });

  assert.deepEqual(Object.keys(result), ["status"]);
  assert.equal(result.status, "alreadyRegistered");
  assert.equal(world.tokens.calls.issue, 0);
  assert.equal(world.challenges.calls.insert, 0);
});

test("register treats the same address in another case as already registered", async () => {
  const world = setup([buildUser({ email: "ana@example.com" })]);

  const result = await register(world, { email: "ANA@Example.com", password: "correct horse" });

  assert.equal(result.status, "alreadyRegistered");
});

test("register pays the hash before asking whether the email is taken (S12)", async () => {
  const world = setup([buildUser({ email: "ana@example.com" })]);
  const observed = recordDepths(world);

  const result = await register(observed, { email: "ana@example.com", password: "correct horse" });

  // La paridad de tiempo es el contrato: la consulta de existencia corre despues del hash, asi que
  // un correo con dueno cuesta lo mismo que uno libre. El resultado no dice cual de los dos fue.
  assert.equal(result.status, "alreadyRegistered");
  assert.equal(world.hasher.calls.hash, 1);
  assert.equal(observed.depths.hash, 0);
  assert.equal(observed.depths.findByEmail, 1);
  assert.equal(world.users.calls.insert, 0);
  assert.equal(world.credentials.calls.save, 0);
});

test("register answers alreadyRegistered when the unique key answers the race (S12)", async () => {
  const owner = buildUser({ email: "ana@example.com" });
  const world = setup();
  const racing = {
    findByEmail: async () => null,
    insert: async () => ({ status: "emailTaken", user: owner }),
  };

  const result = await register(
    { ...world, users: racing },
    { email: "ana@example.com", password: "correct" },
  );

  assert.equal(result.status, "alreadyRegistered");
  assert.equal(world.credentials.calls.save, 0);
});

test("register writes the user and the credential inside one unit of work (S11)", async () => {
  const world = setup();
  const observed = recordDepths(world);

  const result = await register(observed, { email: "ana@example.com", password: "correct horse" });

  assert.equal(result.status, "registered");
  assert.equal(world.unitOfWork.calls.run, 1);
  assert.equal(observed.depths.findByEmail, 1);
  assert.equal(observed.depths.insert, 1);
  assert.equal(observed.depths.save, 1);
  assert.equal(world.unitOfWork.depth(), 0);
});

test("register hashes outside the unit of work so scrypt does not run inside it (S11, L11)", async () => {
  const world = setup();
  const observed = recordDepths(world);

  await register(observed, { email: "ana@example.com", password: "correct horse" });

  assert.equal(observed.depths.hash, 0);
});

test("register opens the unit of work once and writes nothing for an existing email (S11)", async () => {
  const world = setup([buildUser({ email: "ana@example.com" })]);

  await register(world, { email: "ana@example.com", password: "correct horse" });

  assert.equal(world.unitOfWork.calls.run, 1);
  assert.equal(world.credentials.calls.save, 0);
});

test("register lets a failure inside the unit of work escape instead of half a registration", async () => {
  const world = setup();
  const credentials = {
    ...world.credentials,
    save: async () => {
      throw new Error("the connection died mid transaction");
    },
  };

  await assert.rejects(
    register({ ...world, credentials }, { email: "ana@example.com", password: "correct horse" }),
    /the connection died mid transaction/,
  );

  assert.equal(world.unitOfWork.calls.run, 1);
});

test("register has no error that names an existing email (S12)", () => {
  // El catalogo de errores del alta queda para lo que no se puede ni empezar: un correo con dueno es
  // un resultado, y un error con el correo adentro seria el oraculo que S12 saca del motor.
  assert.equal(typeof RegistrationError.emailTaken, "undefined");
});

test("register rejects an absent password as missing, before hashing or writing", async () => {
  const world = setup();

  await rejectsWith(
    register(world, { email: "ana@example.com", password: undefined }),
    "MissingPasswordError",
  );

  assert.equal(world.hasher.calls.hash, 0);
  assert.equal(world.unitOfWork.calls.run, 0);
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
    assert.equal(world.unitOfWork.calls.run, 0);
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
  assert.equal(world.unitOfWork.calls.run, 0);
});
