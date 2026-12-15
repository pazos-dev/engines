import assert from "node:assert/strict";

import { DEFAULT_LOCKOUT_POLICY, Login } from "@pazos-dev/identity-core";
import { Pool } from "pg";

import { PgCredentialRepository, PgDatabase } from "../dist/index.js";
import { PASSWORD, adapterOf } from "./helpers/adapter.mjs";
import { connectionStringFor, integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  T0,
  at,
  countRows,
  fakeHasher,
  fixedClock,
  seedCompany,
  seedCredential,
  seedUser,
  userIdOf,
} from "./helpers/identity.mjs";

// D34 contra PostgreSQL real. El contador y el bloqueo son de la fila `credential` y la atomicidad no
// se puede probar con un almacenamiento en memoria: lo que garantiza que dos intentos simultaneos no se
// pisen es el `update ... returning` de una sola sentencia, no el codigo del core.
//
// La formula que el adaptador escribe en SQL es la misma que `LockoutRules` aplica en el dominio, asi
// que estas pruebas afirman los instantes exactos: 60 s, 120 s, 240 s y el tope de una hora.

const MINUTE = 60 * 1000;

/** Politica corta: tres intentos alcanzan para bloquear y el tope queda lejos. */
const POLICY = { maxFailedAttempts: 3, baseDelayMs: MINUTE, maxDelayMs: 60 * MINUTE };

function repositoryOf(pool) {
  return new PgCredentialRepository(new PgDatabase(pool));
}

async function lockoutRow(pool, userId) {
  const { rows } = await pool.query(
    "select failed_attempts, locked_until from credential where user_id = $1",
    [userId],
  );

  return rows[0];
}

/** Un hasher con la forma del real que cuenta cuantas veces se paga el KDF. */
function countingHasher() {
  const calls = { verify: 0 };
  const hasher = fakeHasher();

  return {
    calls,
    ...hasher,
    verify: async (plainPassword, storedHash) => {
      calls.verify += 1;
      return hasher.verify(plainPassword, storedHash);
    },
  };
}

function loginIn(adapter, hasher, companyId, email, password = PASSWORD, policy = undefined) {
  return Login.execute(
    adapter.userWork,
    adapter.users,
    adapter.credentials,
    adapter.memberships,
    adapter.companies,
    adapter.sessions,
    hasher,
    adapter.tokens,
    adapter.ids,
    fixedClock(T0),
    { email, password, companyId },
    policy,
  );
}

integrationTest(
  "a failed attempt increments the credential counter and returns the state",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const user = await seedUser(pool);
      const credentials = repositoryOf(pool);
      const userId = userIdOf(user.id);

      await seedCredential(pool, { userId: user.id });

      const state = await credentials.recordFailedAttempt(userId, T0, DEFAULT_LOCKOUT_POLICY);

      assert.equal(state.failedAttempts, 1);
      assert.equal(state.lockedUntil, undefined, "un intento no bloquea todavia");

      const stored = await credentials.findByUserId(userId);

      assert.equal(stored.failedAttempts, 1, "el estado se lee por la credencial, no por la fila");
      assert.equal(stored.lockedUntil, undefined);
      assert.equal((await lockoutRow(pool, user.id)).failed_attempts, 1);
    });
  },
);

integrationTest(
  "the lock appears at the threshold and an attempt while locked does not extend it",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const user = await seedUser(pool);
      const credentials = repositoryOf(pool);
      const userId = userIdOf(user.id);

      await seedCredential(pool, { userId: user.id });

      await credentials.recordFailedAttempt(userId, T0, POLICY);
      await credentials.recordFailedAttempt(userId, T0, POLICY);
      const third = await credentials.recordFailedAttempt(userId, T0, POLICY);

      assert.equal(third.failedAttempts, 3);
      assert.equal(
        third.lockedUntil.getTime(),
        at(MINUTE).getTime(),
        "el umbral bloquea el retraso base",
      );

      // A mitad del bloqueo: el intento cuenta, pero el instante del bloqueo no se mueve (S4).
      const during = await credentials.recordFailedAttempt(userId, at(MINUTE / 2), POLICY);

      assert.equal(during.failedAttempts, 4);
      assert.equal(during.lockedUntil.getTime(), at(MINUTE).getTime());
      assert.equal((await lockoutRow(pool, user.id)).locked_until.getTime(), at(MINUTE).getTime());
    });
  },
);

integrationTest(
  "the delay doubles from one lock period to the next until the cap (D34)",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const user = await seedUser(pool);
      const credentials = repositoryOf(pool);
      const userId = userIdOf(user.id);

      await seedCredential(pool, { userId: user.id });

      await credentials.recordFailedAttempt(userId, T0, POLICY);
      await credentials.recordFailedAttempt(userId, T0, POLICY);
      await credentials.recordFailedAttempt(userId, T0, POLICY);

      // Vencido el bloqueo, el intento siguiente cuenta contra un contador mas alto: el retraso crece.
      const fourthAt = at(MINUTE + 1);
      const fourth = await credentials.recordFailedAttempt(userId, fourthAt, POLICY);

      assert.equal(fourth.failedAttempts, 4);
      assert.equal(fourth.lockedUntil.getTime(), fourthAt.getTime() + 2 * MINUTE);

      const fifthAt = new Date(fourth.lockedUntil.getTime() + 1);
      const fifth = await credentials.recordFailedAttempt(userId, fifthAt, POLICY);

      assert.equal(fifth.failedAttempts, 5);
      assert.equal(fifth.lockedUntil.getTime(), fifthAt.getTime() + 4 * MINUTE);

      // 3 + 6 = 9 intentos: 60 s * 2^6 = 3840 s, que el tope recorta a una hora.
      await pool.query(
        "update credential set failed_attempts = 8, locked_until = null where user_id = $1",
        [user.id],
      );

      const capped = await credentials.recordFailedAttempt(userId, T0, POLICY);

      assert.equal(capped.failedAttempts, 9);
      assert.equal(
        capped.lockedUntil.getTime(),
        at(60 * MINUTE).getTime(),
        "el tope de la politica gana sobre el crecimiento exponencial",
      );
    });
  },
);

integrationTest("resetLockout clears the counter and the lock", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const user = await seedUser(pool);
    const credentials = repositoryOf(pool);
    const userId = userIdOf(user.id);

    await seedCredential(pool, { userId: user.id });
    await credentials.recordFailedAttempt(userId, T0, POLICY);
    await credentials.recordFailedAttempt(userId, T0, POLICY);
    await credentials.recordFailedAttempt(userId, T0, POLICY);

    await credentials.resetLockout(userId);

    const stored = await credentials.findByUserId(userId);

    assert.equal(stored.failedAttempts, 0);
    assert.equal(stored.lockedUntil, undefined);
    assert.deepEqual(
      { failed_attempts: (await lockoutRow(pool, user.id)).failed_attempts },
      { failed_attempts: 0 },
    );

    // Es idempotente: reiniciar lo que ya esta en cero no falla ni inventa una fila.
    await credentials.resetLockout(userId);
    await credentials.resetLockout(userIdOf(user.id));
  });
});

integrationTest(
  "concurrent failures from two connections do not lose increments (S4)",
  async () => {
    await withAdapterDatabase(async ({ pool, name }) => {
      const user = await seedUser(pool);
      const userId = userIdOf(user.id);
      const second = new Pool({ connectionString: connectionStringFor(name) });

      try {
        await seedCredential(pool, { userId: user.id });

        const first = repositoryOf(pool);
        const other = new PgCredentialRepository(new PgDatabase(second));

        // Diez intentos a la vez desde dos instancias del backend: dos lecturas y diez escrituras
        // perderian incrementos; una sola sentencia por intento no pierde ninguno.
        for (let round = 0; round < 5; round += 1) {
          await Promise.all([
            first.recordFailedAttempt(userId, T0, DEFAULT_LOCKOUT_POLICY),
            other.recordFailedAttempt(userId, T0, DEFAULT_LOCKOUT_POLICY),
          ]);
        }
      } finally {
        await second.end().catch(() => {});
      }

      const row = await lockoutRow(pool, user.id);

      assert.equal(row.failed_attempts, 10, "ningun incremento se perdio en la carrera");
      assert.equal(
        row.locked_until.getTime(),
        at(MINUTE).getTime(),
        "el que cruzo el umbral fijo el bloqueo y los demas no lo extendieron",
      );
    });
  },
);

integrationTest(
  "recording a failure on a credential that is not there fails instead of creating one",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const user = await seedUser(pool);
      const credentials = repositoryOf(pool);

      await assert.rejects(
        credentials.recordFailedAttempt(userIdOf(user.id), T0, DEFAULT_LOCKOUT_POLICY),
        (error) => {
          assert.equal(error.name, "RecordVanishedError");
          assert.equal(error.code, "RECORD_VANISHED");
          return true;
        },
      );

      assert.equal(await countRows(pool, "credential"), 0, "un update por id no crea filas");
    });
  },
);

integrationTest(
  "a locked credential is refused before the password goes through the KDF (S4)",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { companyId: company.id });
      const adapter = adapterOf(pool);
      const hasher = countingHasher();

      await seedCredential(pool, { userId: user.id });
      await pool.query(
        "update credential set failed_attempts = 5, locked_until = $2 where user_id = $1",
        [user.id, at(MINUTE)],
      );

      // La contrasena es la correcta: el bloqueo gana igual y no se paga scrypt (S4).
      await assert.rejects(loginIn(adapter, hasher, company.id, user.email), (error) => {
        assert.equal(error.name, "InvalidCredentialsError");
        return true;
      });

      assert.equal(hasher.calls.verify, 0, "un bloqueo vigente no se paga con el KDF");
      assert.equal(await countRows(pool, "session"), 0);

      const row = await lockoutRow(pool, user.id);

      assert.equal(row.failed_attempts, 5, "el intento bloqueado no toca el contador");
      assert.equal(row.locked_until.getTime(), at(MINUTE).getTime(), "ni extiende el bloqueo");
    });
  },
);

integrationTest(
  "login records the wrong password and clears the counter on success (S4, D34)",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { companyId: company.id });
      const adapter = adapterOf(pool);

      await seedCredential(pool, { userId: user.id });

      await assert.rejects(
        loginIn(adapter, fakeHasher(), company.id, user.email, "not the password"),
        (error) => {
          assert.equal(error.name, "InvalidCredentialsError");
          return true;
        },
      );

      assert.equal((await lockoutRow(pool, user.id)).failed_attempts, 1);
      assert.equal(await countRows(pool, "session"), 0);

      await loginIn(adapter, fakeHasher(), company.id, user.email);

      const row = await lockoutRow(pool, user.id);

      assert.equal(row.failed_attempts, 0, "un login completo reinicia el contador");
      assert.equal(row.locked_until, null);
      assert.equal(await countRows(pool, "session"), 1);
    });
  },
);
