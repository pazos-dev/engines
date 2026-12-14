import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

const NOW = new Date("2024-05-01T00:00:00.000Z");
const PASSWORD = "correct horse";
const EMAIL = "ana@example.com";

/**
 * Mundo armado como lo arma el host: los puertos son los dobles y el reloj es de mentira (L11).
 *
 * El hasher de hoy y el viejo se crean por separado para poder probar la migracion perezosa de
 * D38: una credencial guardada con otros parametros se reconoce y se re-hashea al entrar.
 */
function setup({
  users,
  credentials,
  memberships = [buildMembership()],
  sessions = [],
  clock = createClock(NOW),
  hasher,
} = {}) {
  const passwordHasher = hasher ?? createPasswordHasher();

  return {
    clock,
    hasher: passwordHasher,
    ids: createIdGenerator("session"),
    tokens: createTokenGenerator(),
    unitOfWork: createUnitOfWork(),
    users: createUserRepository(users ?? [buildUser({ email: EMAIL, emailVerifiedAt: NOW })]),
    credentials: createCredentialRepository(
      credentials ?? [buildCredential({ passwordHash: passwordHasher.encode(PASSWORD) })],
    ),
    memberships: createMembershipReader(memberships),
    sessions: createSessionRepository(sessions),
  };
}

function login(world, input = {}) {
  return Login.execute(
    world.unitOfWork,
    world.users,
    world.credentials,
    world.memberships,
    world.sessions,
    world.hasher,
    world.tokens,
    world.ids,
    world.clock,
    { email: EMAIL, password: PASSWORD, companyId: "company-1", ...input },
  );
}

/** Envuelve los puertos para anotar a que profundidad de la unidad de trabajo corre cada llamada. */
function recordDepths(world) {
  const depths = { verify: [], findByUserId: [], save: [], insert: [] };

  return {
    depths,
    ...world,
    hasher: {
      ...world.hasher,
      verify: async (plainPassword, storedHash) => {
        depths.verify.push(world.unitOfWork.depth());
        return world.hasher.verify(plainPassword, storedHash);
      },
    },
    credentials: {
      ...world.credentials,
      findByUserId: async (userId) => {
        depths.findByUserId.push(world.unitOfWork.depth());
        return world.credentials.findByUserId(userId);
      },
      save: async (credential) => {
        depths.save.push(world.unitOfWork.depth());
        return world.credentials.save(credential);
      },
    },
    sessions: {
      ...world.sessions,
      insert: async (session) => {
        depths.insert.push(world.unitOfWork.depth());
        return world.sessions.insert(session);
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

test("login answers a session, the raw token and the active company", async () => {
  const world = setup();

  const result = await login(world);

  assert.ok(result.session instanceof Session);
  assert.equal(result.session.userId.value, "user-1");
  assert.equal(result.session.companyId.value, "company-1");
  assert.equal(result.session.revokedAt, undefined);
  assert.deepEqual(Object.keys(result), ["session", "token", "events"]);
});

test("login opens a fresh window capped by the absolute lifetime of the chain", async () => {
  const world = setup();

  const { session } = await login(world);

  assert.equal(session.issuedAt.toISOString(), NOW.toISOString());
  assert.equal(session.expiresAt.getTime(), NOW.getTime() + SESSION_TTL_MS);
  assert.equal(session.absoluteExpiresAt.getTime(), NOW.getTime() + SESSION_MAX_LIFETIME_MS);
});

test("login reopens the previous chain under its original cap instead of starting one (S16)", async () => {
  const world = setup();
  const cap = new Date(NOW.getTime() + 60 * 60 * 1000);
  const previous = buildSession({
    id: "session-old",
    issuedAt: new Date(NOW.getTime() - 60 * 60 * 1000),
    expiresAt: cap,
    absoluteExpiresAt: cap,
    tokenHash: await world.tokens.hash("old"),
  });
  world.sessions = createSessionRepository([previous]);

  const { session } = await login(world);

  // La ventana nueva son 12 horas, pero el tope de la cadena no se mueve: se recorta al cap que ya
  // tenia la sesion anterior. Un login no regala siete dias nuevos mientras la cadena vive (D13).
  assert.equal(session.issuedAt.toISOString(), NOW.toISOString());
  assert.equal(session.expiresAt.getTime(), cap.getTime());
  assert.equal(session.absoluteExpiresAt.getTime(), cap.getTime());
});

test("login opens the session in the requested company and still keeps the chain cap (S2, S16)", async () => {
  const world = setup({
    memberships: [
      buildMembership(),
      buildMembership({ id: "membership-2", companyId: "company-2" }),
    ],
  });
  const cap = new Date(NOW.getTime() + 3 * 60 * 60 * 1000);
  world.sessions = createSessionRepository([
    buildSession({
      id: "session-old",
      issuedAt: new Date(NOW.getTime() - 60 * 60 * 1000),
      expiresAt: cap,
      absoluteExpiresAt: cap,
      tokenHash: await world.tokens.hash("old"),
    }),
  ]);

  const { session } = await login(world, { companyId: "company-2" });

  // La sesion es de la compania con la que se entra; lo que se hereda es el tope de la cadena.
  assert.equal(session.companyId.value, "company-2");
  assert.equal(session.absoluteExpiresAt.getTime(), cap.getTime());
  assert.equal(world.sessions.byId("session-old").revokedAt.toISOString(), NOW.toISOString());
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

test("login refuses an unverified email after proving the password", async () => {
  const world = setup({ users: [buildUser({ email: EMAIL })] });

  await rejectsWith(login(world), "EmailNotVerifiedError");

  assert.equal(world.hasher.calls.verify, 1);
  assert.equal(world.memberships.calls.findByUserAndCompany, 0);
  assert.equal(world.sessions.calls.insert, 0);
});

test("login of an unknown email still pays for one password verification", async () => {
  const world = setup({ users: [buildUser({ email: "other@example.com" })] });

  await rejectsWith(login(world), "InvalidCredentialsError");

  // Un hash de relleno: sin esto, el tiempo delata que la cuenta no existe.
  assert.equal(world.hasher.calls.verify, 1);
  assert.equal(world.sessions.calls.insert, 0);
});

test("login without an account pays the decoy hash through the port (S15)", async () => {
  const world = setup({ users: [buildUser({ email: "other@example.com" })] });

  await rejectsWith(login(world), "InvalidCredentialsError");

  // El relleno sale del puerto, que es el unico que conoce el algoritmo y los parametros de hoy:
  // un literal en el core queda viejo el dia que los parametros cambien (S15).
  assert.equal(world.hasher.calls.decoyHash, 1);
  assert.equal(world.hasher.calls.verify, 1);
});

test("login without a credential row pays the decoy hash through the port (S15)", async () => {
  const world = setup({ credentials: [] });

  await rejectsWith(login(world), "InvalidCredentialsError");

  assert.equal(world.hasher.calls.decoyHash, 1);
  assert.equal(world.hasher.calls.verify, 1);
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
  assert.equal(world.sessions.calls.revoke, 1);
  assert.equal(world.sessions.calls.rotate, 0);
  // Viva y dentro de sus plazos: se revoca, no se barre. El barrido es solo para lo que ya murio.
  assert.equal(world.sessions.calls.closeExpiredByUser, 1);
  assert.deepEqual(world.sessions.closed, []);
  assert.deepEqual(world.sessions.journal, ["revoke", "closeExpiredByUser", "insert"]);
  assert.notEqual(session.id.value, previous.id.value);
  assert.equal(await world.sessions.findActiveByUser(session.userId, NOW), session);
});

test("login's revocation of the previous session moves only its revokedAt (S3)", async () => {
  const world = setup();
  const previous = buildSession({
    id: "session-old",
    companyId: "company-old",
    tokenHash: await world.tokens.hash("old"),
    issuedAt: new Date(NOW.getTime() - 60 * 60 * 1000),
    revokedAt: undefined,
  });
  world.sessions = createSessionRepository([previous]);

  await login(world);

  const stored = world.sessions.byId("session-old");
  assert.equal(stored.revokedAt.toISOString(), NOW.toISOString());
  assert.equal(stored.companyId.value, "company-old");
  assert.equal(stored.tokenHash, previous.tokenHash);
  assert.equal(stored.issuedAt.toISOString(), previous.issuedAt.toISOString());
  assert.equal(stored.expiresAt.toISOString(), previous.expiresAt.toISOString());
  assert.equal(stored.absoluteExpiresAt.toISOString(), previous.absoluteExpiresAt.toISOString());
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
  assert.equal(world.sessions.calls.revoke, 0);
});

test("login closes the session that expired without being revoked, before inserting (L32)", async () => {
  const world = setup();
  const expired = buildSession({
    id: "session-expired",
    issuedAt: new Date(NOW.getTime() - 24 * 60 * 60 * 1000),
    tokenHash: await world.tokens.hash("expired"),
  });
  world.sessions = createSessionRepository([expired]);

  const { session } = await login(world);

  // La fila sigue ahi, pero ya no ocupa el unico de S7: quedo cerrada en el instante en que de verdad
  // termino —su plazo—, no en el instante en que el login paso a limpiarla.
  const stored = world.sessions.byId("session-expired");
  assert.ok(stored !== null);
  assert.equal(stored.revokedAt.getTime(), expired.expiresAt.getTime());
  assert.notEqual(stored.revokedAt.getTime(), NOW.getTime());
  assert.equal(world.sessions.calls.revoke, 0, "una vencida no se revoca: se cierra");
  assert.deepEqual(world.sessions.closed, ["session-expired"]);
  assert.deepEqual(
    world.sessions.journal,
    ["closeExpiredByUser", "insert"],
    "el lugar se libera antes del alta, no despues",
  );
  assert.equal(world.sessions.calls.insert, 1);
  assert.notEqual(session.id.value, "session-expired");
  assert.equal(await world.sessions.findActiveByUser(session.userId, NOW), session);
});

test("login sweeps unconditionally, even with nothing to close", async () => {
  const world = setup();

  await login(world);

  // Una llamada, sin condicional: preguntar antes seria una lectura de mas y una carrera entre la
  // lectura y la escritura. El barrido es idempotente y no cuesta nada cuando no hay nada que cerrar.
  assert.equal(world.sessions.calls.closeExpiredByUser, 1);
  assert.deepEqual(world.sessions.closed, []);
  assert.deepEqual(world.sessions.journal, ["closeExpiredByUser", "insert"]);
});

test("the sweep boundary: one millisecond before the deadline the session is still revoked", async () => {
  const deadline = new Date(NOW.getTime());

  for (const [label, instant, swept] of [
    ["t-1", new Date(deadline.getTime() - 1), false],
    ["t", deadline, true],
    ["t+1", new Date(deadline.getTime() + 1), true],
  ]) {
    const world = setup();
    const previous = buildSession({
      id: "session-previous",
      issuedAt: new Date(deadline.getTime() - 12 * 60 * 60 * 1000),
      expiresAt: deadline,
      absoluteExpiresAt: new Date(deadline.getTime() + 7 * 24 * 60 * 60 * 1000),
      tokenHash: await world.tokens.hash(`previous-${label}`),
    });
    world.sessions = createSessionRepository([previous]);
    world.clock.set(instant);

    await login(world);

    assert.equal(world.sessions.calls.closeExpiredByUser, 1, `el barrido corre en ${label}`);
    assert.deepEqual(
      world.sessions.closed,
      swept ? ["session-previous"] : [],
      `en ${label} el barrido ${swept ? "cierra" : "deja en paz"} la sesion`,
    );
    assert.equal(world.sessions.calls.revoke, swept ? 0 : 1, `en ${label} la viva se revoca`);
    assert.equal(
      world.sessions.byId("session-previous").revokedAt.getTime(),
      swept ? deadline.getTime() : instant.getTime(),
      swept
        ? `en ${label} se anota el plazo, no el instante del barrido`
        : `en ${label} la revocacion anota el instante del login`,
    );
  }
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

test("login refuses a credential that changed before the lock and writes nothing from it (S4)", async () => {
  const world = setup();
  world.credentials = createCredentialRepository(
    [buildCredential({ passwordHash: world.hasher.encode(PASSWORD) })],
    {
      // La contrasena se cambio en otro lado entre la lectura de afuera y la de adentro del bloqueo.
      swapAfterFirstRead: () =>
        buildCredential({ passwordHash: world.hasher.encode("rotated elsewhere") }),
    },
  );

  await rejectsWith(login(world), "InvalidCredentialsError");

  // Dos lecturas: la de afuera del bloqueo y la de adentro; ninguna escritura sale de la copia vieja.
  assert.equal(world.credentials.calls.findByUserId, 2);
  assert.equal(world.credentials.calls.save, 0);
  assert.equal(world.sessions.calls.insert, 0);
  assert.equal(world.sessions.size(), 0);
});

test("login verifies outside the lock and reads and writes inside it (S4, L11)", async () => {
  const world = setup();
  const observed = recordDepths(world);

  await login(observed);

  assert.equal(world.unitOfWork.calls.runLocked, 1);
  assert.deepEqual(world.unitOfWork.locked, ["user-1"]);
  // scrypt una sola vez y afuera (L11); la lectura que decide y la escritura de la sesion adentro.
  assert.deepEqual(observed.depths.verify, [0]);
  assert.deepEqual(observed.depths.findByUserId, [0, 1]);
  assert.deepEqual(observed.depths.insert, [1]);
  assert.equal(world.unitOfWork.depth(), 0);
});

test("login re-hashes the stale credential inside the lock, from the copy it re-read (D38, S4)", async () => {
  const stale = createPasswordHasher({ parameters: "N=16384,r=8,p=1" });
  const world = setup({
    credentials: [buildCredential({ passwordHash: stale.encode(PASSWORD) })],
  });
  const observed = recordDepths(world);

  await login(observed);

  assert.equal(world.credentials.calls.save, 1);
  assert.deepEqual(observed.depths.save, [1]);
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

test("login admits a member of the requested company (S14)", async () => {
  const world = setup();

  const { session } = await login(world);

  assert.equal(session.companyId.value, "company-1");
  assert.equal(world.memberships.calls.findByUserAndCompany, 1);
  assert.deepEqual(world.memberships.asked, ["company-1/user-1"]);
});

test("login refuses a user with no membership in the requested company (S14)", async () => {
  const world = setup({ memberships: [] });

  await rejectsWith(login(world), "NotAMemberOfCompanyError");

  assert.equal(world.sessions.calls.insert, 0);
  assert.equal(world.sessions.size(), 0);
});

test("login refuses a suspended membership with the membership error (S14)", async () => {
  const world = setup({ memberships: [buildMembership({ status: "suspended" })] });

  await rejectsWith(login(world), "NotAMemberOfCompanyError");

  assert.equal(world.sessions.calls.insert, 0);
});

test("login refuses a membership that belongs to another company (S14)", async () => {
  const world = setup({
    memberships: [buildMembership({ id: "membership-2", companyId: "company-2" })],
  });

  await rejectsWith(login(world), "NotAMemberOfCompanyError");

  assert.equal(world.sessions.calls.insert, 0);
});

test("the membership refusal is distinguishable from a wrong password (S14)", async () => {
  const nonMember = await login(setup({ memberships: [] })).catch((error) => error);
  const wrongPassword = await login(setup(), { password: "not the password" }).catch(
    (error) => error,
  );

  assert.equal(wrongPassword.name, "InvalidCredentialsError");
  assert.notEqual(nonMember.name, wrongPassword.name);
  assert.notEqual(nonMember.message, wrongPassword.message);
});

test("login proves the password before it says anything about membership (S14)", async () => {
  const world = setup({ memberships: [] });

  // El error de membresia dice que la cuenta existe y que la contrasena era correcta: solo se puede
  // responder despues de probar la contrasena, o seria un oraculo de pertenencia para cualquiera.
  await rejectsWith(login(world, { password: "not the password" }), "InvalidCredentialsError");

  assert.equal(world.memberships.calls.findByUserAndCompany, 0);
});

test("login carries no hash literal of its own (S15)", () => {
  // El relleno es del puerto: el archivo compilado no puede volver a traer un hash escrito a mano,
  // ni siquiera uno con la forma del real, porque ese literal no sigue a los parametros de D13.
  const built = readFileSync(
    new URL("../../dist/application/identity/login.js", import.meta.url),
    "utf8",
  );

  assert.ok(!/scrypt\$/.test(built));
});
