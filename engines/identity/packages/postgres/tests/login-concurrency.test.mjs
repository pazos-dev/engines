import assert from "node:assert/strict";
import test from "node:test";

import { CompanyId, Login, Session, SessionId, UserId } from "@pazos-dev/identity-core";
import { Pool } from "pg";

import {
  PgCompanyRepository,
  PgCredentialRepository,
  PgDatabase,
  PgMembershipRepository,
  PgSessionRepository,
  PgUserRepository,
  PgUserUnitOfWork,
  USER_LOCK_SQL,
} from "../dist/index.js";
import {
  PG_ERROR,
  connectionStringFor,
  expectCode,
  integrationTest,
  withAdapterDatabase,
} from "./helpers/database.mjs";
import {
  SESSION_MAX_LIFETIME_MS,
  SESSION_TTL_MS,
  T0,
  at,
  countRows,
  countWhere,
  deferred,
  fakeHasher,
  fakeTokens,
  fixedClock,
  seedCompany,
  seedCredential,
  seedUser,
  settlesWithin,
  userIdOf,
  uuid,
  uuidGenerator,
} from "./helpers/identity.mjs";

// S7 con dos logins a la vez. El unico parcial de la base garantiza "una sola sesion viva", pero por si
// solo convierte la carrera en un 23505 crudo para el que pierde (L33). Lo que serializa es el bloqueo de
// la fila del usuario: el que llega segundo espera, ve la sesion que el primero dejo y la revoca, que es
// la secuencia que el login ya sabe hacer. Sin ese bloqueo, este archivo es el que se pone rojo.

const PASSWORD = "correct horse battery staple";

function adapterOf(pool) {
  const database = new PgDatabase(pool);

  return {
    usersWork: new PgUserUnitOfWork(database),
    users: new PgUserRepository(database),
    credentials: new PgCredentialRepository(database),
    memberships: new PgMembershipRepository(database),
    companies: new PgCompanyRepository(database),
    sessions: new PgSessionRepository(database),
  };
}

function loginIn(adapter, companyId, email, sessionPolicy = undefined) {
  return Login.execute(
    adapter.usersWork,
    adapter.users,
    adapter.credentials,
    adapter.memberships,
    adapter.companies,
    adapter.sessions,
    fakeHasher(),
    fakeTokens(),
    uuidGenerator(),
    fixedClock(T0),
    { email, password: PASSWORD, companyId },
    undefined,
    undefined,
    sessionPolicy,
  );
}

function endedSession({ userId, companyId, tokenHash }) {
  return new Session({
    id: new SessionId(uuid()),
    userId: new UserId(userId),
    companyId: new CompanyId(companyId),
    tokenHash,
    issuedAt: at(-2 * SESSION_TTL_MS),
    expiresAt: at(-SESSION_TTL_MS),
    absoluteExpiresAt: at(SESSION_MAX_LIFETIME_MS - 2 * SESSION_TTL_MS),
  });
}

test("USER_LOCK_SQL is the statement that serialises two logins of the same user", () => {
  assert.equal(
    USER_LOCK_SQL.replaceAll(/\s+/g, " ").trim(),
    'select id from "user" where id = $1 for no key update',
    "el bloqueo es de la fila del usuario y de nadie mas: un `lock table` frenaria a todos",
  );
});

integrationTest("runLocked holds the user row before the work runs", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const user = await seedUser(pool);
    const adapter = adapterOf(pool);

    await adapter.usersWork.runLocked(userIdOf(user.id), async () => {
      const other = await pool.connect();

      try {
        // `nowait` convierte "estaria esperando" en un codigo: si el login no tuviera la fila del usuario
        // bloqueada, esta sentencia pasaria y el bloqueo no existiria.
        await expectCode(
          other.query(`select id from "user" where id = $1 for update nowait`, [user.id]),
          PG_ERROR.LOCK_NOT_AVAILABLE,
          "el login corre con la fila del usuario bloqueada (S7)",
        );
      } finally {
        other.release();
      }
    });
  });
});

integrationTest("the user lock is per user: it does not stop another user's login", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const mine = await seedUser(pool);
    const other = await seedUser(pool, { email: "beto@example.com" });
    const adapter = adapterOf(pool);
    const holding = deferred();
    const release = deferred();

    const locked = adapter.usersWork.runLocked(userIdOf(mine.id), async () => {
      holding.resolve();
      await release.promise;
    });

    await holding.promise;

    try {
      const entered = adapter.usersWork.runLocked(userIdOf(other.id), async () => "entered");

      assert.equal(
        await settlesWithin(entered),
        true,
        "el bloqueo es de la fila del usuario: S7 no frena el login de los demas",
      );
    } finally {
      release.resolve();
    }

    await locked;
  });
});

integrationTest(
  "runLocked on a user that is not there fails instead of running unlocked",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      let ran = false;

      await assert.rejects(
        () =>
          adapter.usersWork.runLocked(userIdOf(uuid()), async () => {
            ran = true;
          }),
        (error) => {
          assert.equal(error.code, "USER_NOT_LOCKABLE");
          assert.equal(error.name, "UserNotLockableError");
          return true;
        },
        "un FOR UPDATE que no bloqueo nada no puede pasar en silencio",
      );

      assert.equal(ran, false, "el trabajo no corre sin bloqueo");
    });
  },
);

integrationTest(
  "two concurrent logins of the same user both succeed and the one that waited survives",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { companyId: company.id });

      await seedCredential(pool, { userId: user.id });

      // Antes de este bloqueo, el que perdia recibia `duplicate key value violates unique constraint
      // "session_single_live_uk"` (L33). Ahora espera y revoca como cualquier otro login.
      const settled = [];
      const attempt = () =>
        loginIn(adapter, company.id, user.email).then((result) => {
          settled.push(result);
          return result;
        });

      await Promise.all([attempt(), attempt()]);

      assert.equal(settled.length, 2, "los dos logins entraron: ninguno se cayo");
      assert.equal(await countRows(pool, "session"), 2, "las dos filas quedan guardadas");

      const [loser, survivor] = settled;
      const live = await adapter.sessions.listActiveByUser(userIdOf(user.id), at(1000));

      assert.notEqual(survivor.session.id, loser.session.id);
      assert.deepEqual(
        live.map((session) => session.id.value),
        [survivor.session.id],
        "la unica viva es la del login que entro ultimo",
      );

      const { rows } = await pool.query("select id, revoked_at, closed_at from session");
      const rowOf = (sessionId) => rows.find((row) => row.id === sessionId);

      assert.equal(rowOf(survivor.session.id).revoked_at, null);
      assert.equal(rowOf(survivor.session.id).closed_at, null);
      assert.ok(
        rowOf(loser.session.id).revoked_at instanceof Date,
        "la que perdio fue revocada por la que gano",
      );
      assert.equal(
        rowOf(loser.session.id).revoked_at.getTime(),
        T0.getTime(),
        "y la revocacion lleva el instante que el core decidio",
      );
      assert.equal(
        rowOf(loser.session.id).closed_at,
        null,
        "revocada, no cerrada por vencimiento: son dos finales distintos (L33)",
      );
      assert.equal(
        await countWhere(pool, "session", "revoked_at is not null", []),
        1,
        "exactamente una revocacion: la del que perdio el turno",
      );

      // El token del que sobrevivio sigue sirviendo, y el del que perdio ya no es la sesion viva.
      assert.equal(Object.hasOwn(survivor.session, "tokenHash"), false);
      const tokens = fakeTokens();
      const survivorHash = await tokens.hash(survivor.token);
      const loserHash = await tokens.hash(loser.token);

      assert.equal(
        (await adapter.sessions.findByTokenHash(survivorHash))?.id.value,
        survivor.session.id,
      );
      assert.equal(
        (await adapter.sessions.findByTokenHash(loserHash)).revokedAt.getTime(),
        T0.getTime(),
        "la fila del que perdio sigue ahi y revocada: revocar no borra (D39)",
      );
    });
  },
);

integrationTest(
  "a login still works after two concurrent ones, so the lock leaves nothing stuck",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { companyId: company.id });

      await seedCredential(pool, { userId: user.id });

      await Promise.all([
        loginIn(adapter, company.id, user.email),
        loginIn(adapter, company.id, user.email),
      ]);

      const third = await loginIn(adapter, company.id, user.email);
      const live = await adapter.sessions.listActiveByUser(userIdOf(user.id), at(1000));

      assert.deepEqual(
        live.map((session) => session.id.value),
        [third.session.id],
        "la tercera tambien entra y queda como la unica viva",
      );
      assert.equal(await countRows(pool, "session"), 3);
      assert.equal(
        await countWhere(pool, "session", "closed_at is null and revoked_at is null", []),
        1,
        "una sola fila viva, y ninguna quedo a medio cerrar",
      );
      assert.equal(await countWhere(pool, "session", "closed_at is not null", []), 0);
    });
  },
);

integrationTest(
  "a login of a user whose session expired is not blocked by the old row",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { companyId: company.id });
      const stale = endedSession({
        userId: user.id,
        companyId: company.id,
        tokenHash: "sha256:" + "a".repeat(64),
      });

      await seedCredential(pool, { userId: user.id });
      await adapter.sessions.insert(stale);

      const result = await loginIn(adapter, company.id, user.email);
      const { rows } = await pool.query("select closed_at, revoked_at from session where id = $1", [
        stale.id.value,
      ]);
      const closed = rows[0];

      assert.ok(closed.closed_at instanceof Date, "la vieja quedo cerrada por el barrido");
      assert.equal(closed.revoked_at, null, "y no revocada: cerrar no es revocar (L33)");
      assert.equal(
        (await adapter.sessions.findActiveByUser(userIdOf(user.id), at(1000)))?.id.value,
        result.session.id,
      );
    });
  },
);

integrationTest(
  "two concurrent logins from two connections with max two both succeed and keep both live",
  async () => {
    await withAdapterDatabase(async ({ pool, name }) => {
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { companyId: company.id });
      await seedCredential(pool, { userId: user.id });

      const secondPool = new Pool({ connectionString: connectionStringFor(name), max: 2 });
      const policy = { maxActiveSessionsPerUser: 2, onLimit: "revoke-oldest" };

      try {
        const first = adapterOf(pool);
        const second = adapterOf(secondPool);
        const results = await Promise.all([
          loginIn(first, company.id, user.email, policy),
          loginIn(second, company.id, user.email, policy),
        ]);

        assert.notEqual(results[0].session.id, results[1].session.id);
        assert.notEqual(results[0].token, results[1].token);
        assert.equal(await countRows(pool, "session"), 2);
        assert.equal(
          await countWhere(pool, "session", "revoked_at is null and closed_at is null", []),
          2,
          "con tope dos, los dos logins concurrentes quedan vivos",
        );
        assert.deepEqual(
          (await first.sessions.listActiveByUser(userIdOf(user.id), at(1000)))
            .map((session) => session.id.value)
            .toSorted(),
          results.map((result) => result.session.id).toSorted(),
        );
      } finally {
        await secondPool.end();
      }
    });
  },
);

integrationTest(
  "concurrent logins at the cap never exceed it and revoke-oldest keeps the newest survivors",
  async () => {
    await withAdapterDatabase(async ({ pool, name }) => {
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { companyId: company.id });
      await seedCredential(pool, { userId: user.id });

      const secondPool = new Pool({ connectionString: connectionStringFor(name), max: 2 });
      const policy = { maxActiveSessionsPerUser: 2, onLimit: "revoke-oldest" };

      try {
        const adapters = [adapterOf(pool), adapterOf(secondPool), adapterOf(pool)];
        const results = await Promise.all(
          adapters.map((adapter) => loginIn(adapter, company.id, user.email, policy)),
        );

        assert.equal(results.length, 3);
        assert.equal(await countRows(pool, "session"), 3);
        assert.equal(
          await countWhere(pool, "session", "revoked_at is null and closed_at is null", []),
          2,
          "con tope dos y tres logins concurrentes quedan exactamente dos vivas",
        );
        assert.equal(
          await countWhere(pool, "session", "revoked_at is not null", []),
          1,
          "el mas viejo se revoca para hacer lugar",
        );
        assert.equal(await countWhere(pool, "session", "closed_at is not null", []), 0);
      } finally {
        await secondPool.end();
      }
    });
  },
);

integrationTest(
  "concurrent logins from two connections with max one keep a single survivor",
  async () => {
    await withAdapterDatabase(async ({ pool, name }) => {
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { companyId: company.id });
      await seedCredential(pool, { userId: user.id });

      const secondPool = new Pool({ connectionString: connectionStringFor(name), max: 2 });
      const policy = { maxActiveSessionsPerUser: 1, onLimit: "revoke-oldest" };

      try {
        const results = await Promise.all([
          loginIn(adapterOf(pool), company.id, user.email, policy),
          loginIn(adapterOf(secondPool), company.id, user.email, policy),
        ]);

        assert.equal(results.length, 2);
        assert.equal(await countRows(pool, "session"), 2);
        assert.equal(
          await countWhere(pool, "session", "revoked_at is null and closed_at is null", []),
          1,
          "con tope uno, de dos logins concurrentes sobrevive exactamente uno",
        );
        assert.equal(await countWhere(pool, "session", "revoked_at is not null", []), 1);
      } finally {
        await secondPool.end();
      }
    });
  },
);
