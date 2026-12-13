import assert from "node:assert/strict";
import test from "node:test";

import {
  ApplicationError,
  EmailError,
  Login,
  SESSION_MAX_LIFETIME_MS,
  SESSION_TTL_MS,
  Session,
} from "../../dist/index.js";
import {
  buildCredential,
  buildSession,
  buildUser,
  createClock,
  createCredentialRepository,
  createIdGenerator,
  createPasswordHasher,
  createSessionRepository,
  createTokenGenerator,
  createUserRepository,
} from "./fakes.mjs";

const NOW = new Date("2024-05-01T00:00:00.000Z");
const PASSWORD = "correct horse";
const EMAIL = "ana@example.com";

/**
 * Mundo armado como lo arma el host: los puertos son los dobles y el reloj es de mentira (L11).
 *
 * El hasher de hoy y el viejo se crean por separado para poder probar la migracion perezosa de
 * D38: una credencial guardada con otros parametros se reconoce y se re-hashea al entrar.
 */
function setup({ users, credentials, sessions = [], clock = createClock(NOW), hasher } = {}) {
  const passwordHasher = hasher ?? createPasswordHasher();

  return {
    clock,
    hasher: passwordHasher,
    ids: createIdGenerator("session"),
    tokens: createTokenGenerator(),
    users: createUserRepository(users ?? [buildUser({ email: EMAIL })]),
    credentials: createCredentialRepository(
      credentials ?? [buildCredential({ passwordHash: passwordHasher.encode(PASSWORD) })],
    ),
    sessions: createSessionRepository(sessions),
  };
}

function login(world, input = {}) {
  return Login.execute(
    world.users,
    world.credentials,
    world.sessions,
    world.hasher,
    world.tokens,
    world.ids,
    world.clock,
    { email: EMAIL, password: PASSWORD, companyId: "company-1", ...input },
  );
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof ApplicationError, `expected an ApplicationError, got ${error.name}`);
    assert.equal(error.name, name);
    return true;
  });
}

test("login answers a session, the raw token and the active company", async () => {
  const world = setup();

  const result = await login(world);

  assert.ok(result.session instanceof Session);
  assert.equal(result.session.userId.value, "user-1");
  assert.equal(result.session.companyId.value, "company-1");
  assert.equal(result.session.revokedAt, undefined);
  assert.deepEqual(Object.keys(result), ["session", "token"]);
});

test("login opens a fresh window capped by the absolute lifetime of the chain", async () => {
  const world = setup();

  const { session } = await login(world);

  assert.equal(session.issuedAt.toISOString(), NOW.toISOString());
  assert.equal(session.expiresAt.getTime(), NOW.getTime() + SESSION_TTL_MS);
  assert.equal(session.absoluteExpiresAt.getTime(), NOW.getTime() + SESSION_MAX_LIFETIME_MS);
});

test("login returns the raw token to the host and persists only its hash", async () => {
  const world = setup();

  const { session, token } = await login(world);

  assert.equal(session.tokenHash, await world.tokens.hash(token));
  assert.notEqual(session.tokenHash, token);
  assert.equal(world.sessions.byId(session.id.value).tokenHash, session.tokenHash);
  assert.equal(world.sessions.calls.insert, 1);
});

test("login never puts the password or the raw token in anything but the token field", async () => {
  const world = setup();

  const result = await login(world);
  const { token, ...rest } = result;

  assert.ok(!JSON.stringify(rest).includes(PASSWORD));
  assert.ok(!JSON.stringify(rest).includes(token));
});

test("login with a wrong password and with an unknown email answer the same error", async () => {
  const wrongPassword = setup();
  const unknownEmail = setup({ users: [buildUser({ email: "other@example.com" })] });

  const wrong = await login(wrongPassword, { password: "not the password" }).catch(
    (error) => error,
  );
  const unknown = await login(unknownEmail).catch((error) => error);

  assert.ok(wrong instanceof ApplicationError);
  assert.equal(wrong.name, "InvalidCredentialsError");
  assert.equal(unknown.name, wrong.name);
  assert.equal(unknown.message, wrong.message);
});

test("login of an unknown email still pays for one password verification", async () => {
  const world = setup({ users: [buildUser({ email: "other@example.com" })] });

  await rejectsWith(login(world), "InvalidCredentialsError");

  // Un hash de relleno: sin esto, el tiempo delata que la cuenta no existe.
  assert.equal(world.hasher.calls.verify, 1);
  assert.equal(world.sessions.calls.insert, 0);
});

test("login refuses a suspended user with the same error and opens no session", async () => {
  const world = setup({ users: [buildUser({ email: EMAIL, status: "suspended" })] });

  await rejectsWith(login(world), "InvalidCredentialsError");

  assert.equal(world.sessions.calls.insert, 0);
  assert.equal(world.sessions.size(), 0);
});

test("login refuses a deleted user with the same error", async () => {
  const world = setup({ users: [buildUser({ email: EMAIL, status: "deleted" })] });

  await rejectsWith(login(world), "InvalidCredentialsError");
});

test("login of an inactive user pays for the password verification anyway", async () => {
  // Distinguir por tiempo "contrasena correcta pero suspendido" de "contrasena incorrecta" seria
  // entregar el estado de la cuenta: el chequeo de estado va despues de verificar.
  const world = setup({ users: [buildUser({ email: EMAIL, status: "suspended" })] });

  await rejectsWith(login(world), "InvalidCredentialsError");

  assert.equal(world.hasher.calls.verify, 1);
});

test("login without a credential row is refused like a wrong password", async () => {
  const world = setup({ credentials: [] });

  await rejectsWith(login(world), "InvalidCredentialsError");
});

test("login revokes the previous active session of the same user (S7)", async () => {
  const world = setup();
  const previous = buildSession({ id: "session-old", tokenHash: await world.tokens.hash("old") });
  world.sessions = createSessionRepository([previous]);

  const { session } = await login(world);

  const stored = world.sessions.byId("session-old");
  assert.notEqual(stored, null);
  assert.equal(stored.revokedAt.toISOString(), NOW.toISOString());
  assert.equal(world.sessions.calls.update, 1);
  assert.notEqual(session.id.value, previous.id.value);
  assert.equal(await world.sessions.findActiveByUser(session.userId, NOW), session);
});

test("login leaves the previous session of another user alive", async () => {
  const world = setup();
  world.sessions = createSessionRepository([
    buildSession({
      id: "session-other",
      userId: "user-2",
      tokenHash: await world.tokens.hash("other"),
    }),
  ]);

  await login(world);

  assert.equal(world.sessions.byId("session-other").revokedAt, undefined);
  assert.equal(world.sessions.calls.update, 0);
});

test("login does not try to revoke an expired previous session", async () => {
  const world = setup();
  const expired = buildSession({
    id: "session-expired",
    issuedAt: new Date(NOW.getTime() - 24 * 60 * 60 * 1000),
    tokenHash: await world.tokens.hash("expired"),
  });
  world.sessions = createSessionRepository([expired]);

  const { session } = await login(world);

  assert.equal(world.sessions.byId("session-expired").revokedAt, undefined);
  assert.equal(world.sessions.calls.update, 0);
  assert.equal(world.sessions.calls.insert, 1);
  assert.notEqual(session.id.value, "session-expired");
});

test("login re-hashes a stored credential that fell behind the current parameters (D38)", async () => {
  const stale = createPasswordHasher({ parameters: "N=16384,r=8,p=1" });
  const world = setup({
    credentials: [buildCredential({ passwordHash: stale.encode(PASSWORD) })],
  });

  await login(world);

  const stored = world.credentials.forUser("user-1");
  assert.equal(world.hasher.needsRehash(stale.encode(PASSWORD)), true);
  assert.equal(world.hasher.needsRehash(stored.passwordHash), false);
  assert.equal(stored.passwordHash, world.hasher.encode(PASSWORD));
  assert.equal(stored.algorithm, "scrypt");
  assert.equal(stored.updatedAt.toISOString(), NOW.toISOString());
});

test("login does not rewrite a credential that is already current", async () => {
  const world = setup();

  await login(world);

  assert.equal(world.credentials.calls.save, 0);
});

test("login rejects an absent password as missing, before asking a port", async () => {
  const world = setup();

  await rejectsWith(login(world, { password: undefined }), "MissingPasswordError");

  assert.equal(world.users.calls.findByEmail, 0);
  assert.equal(world.hasher.calls.verify, 0);
});

test("login rejects a password that arrived invalid, null included", async () => {
  for (const password of [null, "", "   ", 42, {}, ["correct"]]) {
    const world = setup();

    await rejectsWith(login(world, { password }), "InvalidPlainPasswordError");

    assert.equal(world.users.calls.findByEmail, 0);
  }
});

test("login rejects a malformed email through the domain, before asking a port", async () => {
  const world = setup();

  await assert.rejects(login(world, { email: "not-an-address" }), EmailError);

  assert.equal(world.users.calls.findByEmail, 0);
});

test("login rejects a missing or invalid company without opening a session", async () => {
  for (const companyId of [undefined, null, "", "   "]) {
    const world = setup();

    await assert.rejects(login(world, { companyId }), (error) => {
      assert.equal(error.name, "InvalidCompanyIdError");
      return true;
    });

    assert.equal(world.sessions.calls.insert, 0);
  }
});
