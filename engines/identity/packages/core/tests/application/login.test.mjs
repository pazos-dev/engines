import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  ApplicationError,
  DEFAULT_LOCKOUT_POLICY,
  EmailError,
  Login,
  SESSION_MAX_LIFETIME_MS,
  SESSION_TTL_MS,
} from "../../dist/index.js";
import { buildCompany, createCompanyRepository } from "./company-fakes.mjs";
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
  companies = [
    buildCompany({ id: "company-1" }),
    buildCompany({ id: "company-2", name: "Otra Compania", slug: "otra" }),
  ],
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
    companies: createCompanyRepository(companies),
    sessions: createSessionRepository(sessions),
  };
}

function login(world, input = {}, policy = undefined) {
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
    { email: EMAIL, password: PASSWORD, companyId: "company-1", ...input },
    policy,
  );
}

/** Envuelve los puertos para anotar a que profundidad de la unidad de trabajo corre cada llamada. */
function recordDepths(world) {
  const depths = {
    verify: [],
    findByUserId: [],
    save: [],
    insert: [],
    recordFailedAttempt: [],
    resetLockout: [],
  };

  return {
    depths,
    ...world,
    companies: {
      ...world.companies,
      findById: async (companyId) => {
        depths.companyFindById ??= [];
        depths.companyFindById.push(world.unitOfWork.depth());
        return world.companies.findById(companyId);
      },
    },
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
      recordFailedAttempt: async (userId, now, policy) => {
        depths.recordFailedAttempt.push(world.unitOfWork.depth());
        return world.credentials.recordFailedAttempt(userId, now, policy);
      },
      resetLockout: async (userId) => {
        depths.resetLockout.push(world.unitOfWork.depth());
        return world.credentials.resetLockout(userId);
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

  assert.equal(Object.hasOwn(result.session, "tokenHash"), false);
  assert.equal(result.session.id, "session-1");
  assert.equal(result.session.userId, "user-1");
  assert.equal(result.session.companyId, "company-1");
  assert.equal(result.session.status, "active");
  assert.equal(result.session.revokedAt, undefined);
  assert.deepEqual(Object.keys(result), ["session", "token", "events"]);
});

test("login opens a fresh window capped by the absolute lifetime of the chain", async () => {
  const world = setup();

  const { session } = await login(world);

  assert.equal(session.issuedAt, NOW.toISOString());
  assert.equal(session.expiresAt, new Date(NOW.getTime() + SESSION_TTL_MS).toISOString());
  assert.equal(
    session.absoluteExpiresAt,
    new Date(NOW.getTime() + SESSION_MAX_LIFETIME_MS).toISOString(),
  );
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
  assert.equal(session.issuedAt, NOW.toISOString());
  assert.equal(session.expiresAt, cap.toISOString());
  assert.equal(session.absoluteExpiresAt, cap.toISOString());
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
  assert.equal(session.companyId, "company-2");
  assert.equal(session.absoluteExpiresAt, cap.toISOString());
  assert.equal(world.sessions.byId("session-old").revokedAt.toISOString(), NOW.toISOString());
});

test("login returns the raw token to the host and persists only its hash", async () => {
  const world = setup();

  const { session, token } = await login(world);

  assert.equal(Object.hasOwn(session, "tokenHash"), false);
  const stored = world.sessions.byId(session.id);
  assert.equal(stored.tokenHash, await world.tokens.hash(token));
  assert.notEqual(stored.tokenHash, token);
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
  assert.deepEqual(world.sessions.journal, ["closeExpiredByUser", "revoke", "insert"]);
  assert.notEqual(session.id, previous.id.value);
  const storedNew = world.sessions.byId(session.id);
  assert.ok(storedNew !== null);
  assert.equal(storedNew.isActiveAt(NOW), true);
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
  assert.equal(stored.revokedAt, undefined, "el barrido no revoca: cierra");
  assert.equal(world.sessions.calls.revoke, 0, "una vencida no se revoca: se cierra");
  assert.deepEqual(world.sessions.closed, ["session-expired"]);
  assert.deepEqual(
    world.sessions.journal,
    ["closeExpiredByUser", "insert"],
    "el lugar se libera antes del alta, no despues",
  );
  assert.equal(world.sessions.calls.insert, 1);
  assert.notEqual(session.id, "session-expired");
  const storedNew = world.sessions.byId(session.id);
  assert.ok(storedNew !== null);
  assert.equal(storedNew.isActiveAt(NOW), true);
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
      absoluteExpiresAt: new Date(
        deadline.getTime() + 6 * 24 * 60 * 60 * 1000 + 12 * 60 * 60 * 1000,
      ),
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
      world.sessions.byId("session-previous").revokedAt?.getTime(),
      swept ? undefined : instant.getTime(),
      swept
        ? `en ${label} se cierra, no se revoca: la fila no lleva revokedAt (L33)`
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

  assert.equal(session.companyId, "company-1");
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

/**
 * D34/A5: una politica corta para que las pruebas de umbral no gasten diez intentos.
 *
 * El host elige los tres numeros; el motor solo aplica la formula y persiste el resultado.
 */
const LOCKOUT = { maxFailedAttempts: 3, baseDelayMs: 60 * 1000, maxDelayMs: 10 * 60 * 1000 };

const WRONG = "not the password";

function lockedUntil(offsetMs = 60 * 1000) {
  return new Date(NOW.getTime() + offsetMs);
}

function lockedWorld({ failedAttempts = 3, lockedUntil: until = lockedUntil() } = {}) {
  const hasher = createPasswordHasher();

  return setup({
    hasher,
    credentials: [
      buildCredential({
        passwordHash: hasher.encode(PASSWORD),
        failedAttempts,
        lockedUntil: until,
      }),
    ],
  });
}

test("login records a failed attempt inside the user lock (S4, D34)", async () => {
  const world = setup();
  const observed = recordDepths(world);

  await rejectsWith(login(observed, { password: WRONG }, LOCKOUT), "InvalidCredentialsError");

  assert.equal(world.credentials.calls.recordFailedAttempt, 1);
  assert.equal(world.unitOfWork.calls.runLocked, 1);
  assert.deepEqual(world.unitOfWork.locked, ["user-1"]);
  // El contador se escribe adentro del bloqueo de la persona, no afuera (S4).
  assert.deepEqual(observed.depths.recordFailedAttempt, [1]);
  assert.deepEqual(world.credentials.lockoutOf("user-1"), {
    failedAttempts: 1,
    lockedUntil: undefined,
  });
  assert.deepEqual(world.credentials.policies, [LOCKOUT], "la politica del host viaja al puerto");
  assert.equal(world.sessions.calls.insert, 0);
  assert.equal(world.sessions.size(), 0);
});

test("login applies the documented defaults when the host passes no policy (S4)", async () => {
  const world = setup();

  for (let attempt = 0; attempt < 4; attempt += 1) {
    await rejectsWith(login(world, { password: WRONG }), "InvalidCredentialsError");
  }

  assert.equal(
    world.credentials.lockoutOf("user-1").lockedUntil,
    undefined,
    "cuatro intentos todavia no bloquean con la politica por defecto",
  );

  await rejectsWith(login(world, { password: WRONG }), "InvalidCredentialsError");

  assert.equal(
    world.credentials.lockoutOf("user-1").lockedUntil.getTime(),
    lockedUntil(60 * 1000).getTime(),
  );
  assert.deepEqual(world.credentials.policies[0], DEFAULT_LOCKOUT_POLICY);
});

test("login locks the credential once the threshold is reached and then refuses without paying scrypt (S4)", async () => {
  const world = setup();

  for (let attempt = 0; attempt < 3; attempt += 1) {
    await rejectsWith(login(world, { password: WRONG }, LOCKOUT), "InvalidCredentialsError");
  }

  assert.deepEqual(world.credentials.lockoutOf("user-1"), {
    failedAttempts: 3,
    lockedUntil: lockedUntil(),
  });
  assert.equal(world.hasher.calls.verify, 3);

  // La contrasena correcta tampoco entra: la cuenta esta bloqueada (S4).
  await rejectsWith(login(world, { password: PASSWORD }, LOCKOUT), "InvalidCredentialsError");

  assert.equal(world.hasher.calls.verify, 3, "un bloqueo vigente no paga scrypt: DoS de hashing");
  assert.equal(
    world.credentials.calls.recordFailedAttempt,
    3,
    "un intento durante el bloqueo no toca el contador ni lo extiende",
  );
  assert.deepEqual(world.credentials.lockoutOf("user-1"), {
    failedAttempts: 3,
    lockedUntil: lockedUntil(),
  });
  assert.equal(
    world.unitOfWork.calls.runLocked,
    3,
    "el rechazo por bloqueo no toma el bloqueo del usuario",
  );
  assert.equal(world.sessions.calls.insert, 0);
});

test("the locked answer is exactly the wrong-password answer (S4)", async () => {
  const locked = await login(lockedWorld(), { password: PASSWORD }, LOCKOUT).catch(
    (error) => error,
  );
  const wrong = await login(setup(), { password: WRONG }, LOCKOUT).catch((error) => error);

  assert.equal(locked.name, "InvalidCredentialsError");
  assert.equal(locked.name, wrong.name);
  assert.equal(
    locked.message,
    wrong.message,
    "nada distingue una cuenta bloqueada de una contrasena mala",
  );
});

test("login re-checks the lock inside the user lock and drops a credential locked meanwhile (S4)", async () => {
  const world = setup();
  world.credentials = createCredentialRepository(
    [buildCredential({ passwordHash: world.hasher.encode(PASSWORD) })],
    {
      // Otro backend bloqueo la credencial entre la lectura de afuera y la de adentro del bloqueo.
      swapAfterFirstRead: (current) =>
        current.withLockoutState({ failedAttempts: 3, lockedUntil: lockedUntil() }),
    },
  );

  await rejectsWith(login(world, {}, LOCKOUT), "InvalidCredentialsError");

  assert.equal(world.hasher.calls.verify, 1);
  assert.equal(world.credentials.calls.findByUserId, 2);
  assert.equal(world.credentials.calls.resetLockout, 0);
  assert.equal(
    world.memberships.calls.findByUserAndCompany,
    0,
    "el bloqueo se mira antes de la membresia",
  );
  assert.equal(world.sessions.calls.insert, 0);
  assert.equal(world.sessions.size(), 0);
});

test("a successful login clears the counter and the lock (S4)", async () => {
  const observed = recordDepths(lockedWorld({ lockedUntil: lockedUntil(-1) }));

  await login(observed, {}, LOCKOUT);

  assert.deepEqual(observed.depths.resetLockout, [1], "el reinicio corre adentro del bloqueo");
  assert.deepEqual(observed.credentials.lockoutOf("user-1"), {
    failedAttempts: 0,
    lockedUntil: undefined,
  });
  assert.equal(observed.sessions.calls.insert, 1);
});

test("a successful login with a clean counter does not write a reset", async () => {
  const world = setup();

  await login(world, {}, LOCKOUT);

  assert.equal(world.credentials.calls.resetLockout, 0);
  assert.deepEqual(world.credentials.lockoutOf("user-1"), {
    failedAttempts: 0,
    lockedUntil: undefined,
  });
});

test("login does not reset the counter when the login does not complete (S4)", async () => {
  const hasher = createPasswordHasher();
  const world = setup({
    hasher,
    memberships: [],
    credentials: [buildCredential({ passwordHash: hasher.encode(PASSWORD), failedAttempts: 2 })],
  });

  await rejectsWith(login(world, {}, LOCKOUT), "NotAMemberOfCompanyError");

  assert.equal(world.credentials.calls.resetLockout, 0);
  assert.equal(world.credentials.lockoutOf("user-1").failedAttempts, 2);
});

test("login without an account records no failure: there is no counter to move (S4)", async () => {
  const world = setup({ users: [buildUser({ email: "other@example.com" })] });

  await rejectsWith(login(world, {}, LOCKOUT), "InvalidCredentialsError");

  assert.equal(world.credentials.calls.recordFailedAttempt, 0);
  assert.equal(world.hasher.calls.decoyHash, 1);
  assert.equal(world.unitOfWork.calls.runLocked, 0);
});

test("login without a credential row records no failure either (S4)", async () => {
  const world = setup({ credentials: [] });

  await rejectsWith(login(world, {}, LOCKOUT), "InvalidCredentialsError");

  assert.equal(world.credentials.calls.recordFailedAttempt, 0);
  assert.equal(world.hasher.calls.decoyHash, 1);
});

test("login rejects a lockout policy the host cannot mean before asking a port (S4)", async () => {
  const world = setup();

  for (const policy of [
    null,
    { maxFailedAttempts: 0, baseDelayMs: 60 * 1000, maxDelayMs: 60 * 1000 },
    { maxFailedAttempts: 5, baseDelayMs: 120 * 1000, maxDelayMs: 60 * 1000 },
  ]) {
    await assert.rejects(login(world, {}, policy), (error) => {
      assert.equal(error.name, "InvalidLockoutPolicyError");
      return true;
    });
  }

  assert.equal(world.users.calls.findByEmail, 0);
  assert.equal(world.hasher.calls.verify, 0);
});

test("login refuses a suspended company with its own named error and opens no session", async () => {
  const world = setup({
    companies: [buildCompany({ id: "company-1", status: "suspended" })],
  });

  await rejectsWith(login(world), "InactiveCompanyError");

  assert.equal(world.companies.calls.findById, 1);
  assert.equal(world.sessions.calls.insert, 0);
  assert.equal(world.sessions.size(), 0);
});

test("login refuses an archived company with the same named error", async () => {
  const world = setup({
    companies: [buildCompany({ id: "company-1", status: "archived" })],
  });

  await rejectsWith(login(world), "InactiveCompanyError");
  assert.equal(world.sessions.calls.insert, 0);
});

test("login refuses a company row that is not there after the membership check", async () => {
  const world = setup({ companies: [] });

  await rejectsWith(login(world), "InactiveCompanyError");

  assert.equal(world.memberships.calls.findByUserAndCompany, 1);
  assert.equal(world.companies.calls.findById, 1);
  assert.equal(world.sessions.calls.insert, 0);
});

test("login checks membership before company state and company state inside the user lock", async () => {
  const world = setup({
    memberships: [buildMembership({ status: "suspended" })],
    companies: [buildCompany({ id: "company-1", status: "suspended" })],
  });

  await rejectsWith(login(world), "NotAMemberOfCompanyError");
  assert.equal(world.companies.calls.findById, 0);

  const active = setup({
    companies: [buildCompany({ id: "company-1", status: "suspended" })],
  });
  const observed = recordDepths(active);

  await rejectsWith(login(observed), "InactiveCompanyError");
  assert.deepEqual(observed.depths.companyFindById, [1]);
});

test("login re-checks the user state inside the lock and drops a concurrent suspension", async () => {
  const world = setup();
  const original = world.users.findById;

  world.users = {
    ...world.users,
    async findById(userId) {
      const found = await original(userId);
      return found === null
        ? null
        : buildUser({ id: found.id.value, email: found.email.value, status: "suspended" });
    },
  };

  await rejectsWith(login(world), "InvalidCredentialsError");
  assert.equal(world.sessions.calls.insert, 0);
  assert.equal(world.sessions.size(), 0);
});
