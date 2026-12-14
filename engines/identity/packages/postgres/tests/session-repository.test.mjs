import assert from "node:assert/strict";

import { Login, Session } from "@pazos-dev/identity-core";

import {
  PgCredentialRepository,
  PgDatabase,
  PgSessionRepository,
  PgUserRepository,
} from "../dist/index.js";
import { PG_ERROR, expectCode, integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  PASSWORD_HASH,
  SESSION_MAX_LIFETIME_MS,
  SESSION_TTL_MS,
  T0,
  at,
  countRows,
  countWhere,
  fakeHasher,
  fakeTokens,
  fixedClock,
  seedCompany,
  seedCredential,
  seedUser,
  sessionOf,
  userIdOf,
  uuid,
  uuidGenerator,
} from "./helpers/identity.mjs";

// S7 en la base: `session_single_live_uk` es un unico parcial sobre `(user_id) where revoked_at is null`.
// Lo que estas pruebas fijan es la relacion entre esa restriccion y el repositorio: la secuencia honesta
// —revocar la viva y despues insertar— se puede escribir, y la secuencia ingenua falla en el motor en vez
// de quedar tapada por un `catch`. El unico no mira las fechas, asi que una sesion vencida y sin revocar
// ocupa el lugar igual: `closeExpiredByUser` es el barrido que la cierra anotando cuando murio.

const SESSION_A = "sha256:" + "1".repeat(64);
const SESSION_B = "sha256:" + "2".repeat(64);

integrationTest("a session round-trips through insert and findByTokenHash", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const sessions = new PgSessionRepository(new PgDatabase(pool));
    const company = await seedCompany(pool);
    const user = await seedUser(pool);
    const session = sessionOf({
      userId: user.id,
      companyId: company.id,
      tokenHash: SESSION_A,
    });

    await sessions.insert(session);

    const stored = await sessions.findByTokenHash(SESSION_A);

    assert.ok(stored instanceof Session);
    assert.equal(stored.id.value, session.id.value);
    assert.equal(stored.userId.value, user.id);
    assert.equal(stored.companyId.value, company.id);
    assert.equal(stored.issuedAt.getTime(), T0.getTime());
    assert.equal(stored.expiresAt.getTime(), session.expiresAt.getTime());
    assert.equal(stored.absoluteExpiresAt.getTime(), session.absoluteExpiresAt.getTime());
    assert.equal(stored.revokedAt, undefined);
    assert.equal(await sessions.findByTokenHash("sha256:" + "0".repeat(64)), null);
  });
});

integrationTest(
  "a second live session is refused, so the honest sequence revokes first",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const sessions = new PgSessionRepository(new PgDatabase(pool));
      const company = await seedCompany(pool);
      const user = await seedUser(pool);
      const userId = userIdOf(user.id);
      const first = sessionOf({ userId: user.id, companyId: company.id, tokenHash: SESSION_A });
      const second = sessionOf({ userId: user.id, companyId: company.id, tokenHash: SESSION_B });

      await sessions.insert(first);

      // La secuencia ingenua: dos logins simultaneos que no revocan nada. El unico parcial de la base la
      // rechaza, y el repositorio **no** captura ese error: esconderlo convertiria S7 en una sugerencia.
      await expectCode(
        sessions.insert(second),
        PG_ERROR.UNIQUE_VIOLATION,
        "un usuario no puede tener dos sesiones vivas (S7)",
      );

      // La secuencia honesta, que es la del login: leer la viva, revocarla, insertar la nueva.
      const live = await sessions.findActiveByUser(userId, at(60_000));

      assert.ok(live !== null);
      assert.equal(live.id.value, first.id.value);

      await sessions.update(live.revoke(at(60_000)));
      await sessions.insert(second);

      const alive = await sessions.listActiveByUser(userId, at(120_000));

      assert.deepEqual(
        alive.map((session) => session.id.value),
        [second.id.value],
        "queda una sola sesion viva, la nueva",
      );
      assert.equal(await countWhere(pool, "session", "user_id = $1", [user.id]), 2);
    });
  },
);

integrationTest(
  "an expired session that was never revoked still holds the single-live slot",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const sessions = new PgSessionRepository(new PgDatabase(pool));
      const company = await seedCompany(pool);
      const user = await seedUser(pool);
      const stale = sessionOf({
        userId: user.id,
        companyId: company.id,
        tokenHash: SESSION_A,
        issuedAt: at(-2 * SESSION_TTL_MS),
        expiresAt: at(-SESSION_TTL_MS),
        absoluteExpiresAt: at(SESSION_MAX_LIFETIME_MS),
      });

      await sessions.insert(stale);

      // Vencida y sin revocar: `findActiveByUser` no la devuelve porque no esta viva, y el agregado no deja
      // revocarla (`Session.revoke` rechaza una sesion vencida). El unico parcial no mira las fechas, asi
      // que la fila ocupa el lugar igual y el alta choca.
      assert.equal(await sessions.findActiveByUser(userIdOf(user.id), at(0)), null);

      await expectCode(
        sessions.insert(
          sessionOf({ userId: user.id, companyId: company.id, tokenHash: SESSION_B }),
        ),
        PG_ERROR.UNIQUE_VIOLATION,
        "una sesion vencida y sin revocar sigue ocupando el unico de S7",
      );

      await assert.rejects(
        async () => stale.revoke(at(0)),
        (error) => {
          assert.equal(error.name, "SessionExpiredError");
          return true;
        },
        "el agregado sigue negandose a revocar una vencida: cerrarla no es revocarla",
      );
    });
  },
);

integrationTest(
  "closeExpiredByUser closes at the deadline, not one millisecond before",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const sessions = new PgSessionRepository(new PgDatabase(pool));
      const company = await seedCompany(pool);
      const users = [
        await seedUser(pool, { email: "before@example.com" }),
        await seedUser(pool, { email: "at@example.com" }),
        await seedUser(pool, { email: "after@example.com" }),
      ];

      for (const [index, user] of users.entries()) {
        await sessions.insert(
          sessionOf({
            userId: user.id,
            companyId: company.id,
            tokenHash: `sha256:${"0123456789abcdef"[index].repeat(64)}`,
          }),
        );
      }

      const [before, exact, after] = users.map((user) => userIdOf(user.id));

      // El borde es el de `Session.isExpiredAt`: en el plazo exacto la sesion ya no vale, y el barrido
      // tiene que decir lo mismo que el agregado o los dos van a discrepar sobre la misma fila.
      assert.equal(await sessions.closeExpiredByUser(before, at(SESSION_TTL_MS - 1)), 0);
      assert.equal(await sessions.closeExpiredByUser(exact, at(SESSION_TTL_MS)), 1);
      assert.equal(await sessions.closeExpiredByUser(after, at(SESSION_TTL_MS + 1)), 1);

      const closed = async (userId) => {
        const { rows } = await pool.query(
          "select revoked_at, expires_at from session where user_id = $1",
          [userId.value],
        );

        return rows[0];
      };

      assert.equal((await closed(before)).revoked_at, null, "un milisegundo antes sigue viva");
      // El instante escrito es el plazo, no el `now` del barrido: la fila dice cuando murio la sesion.
      assert.equal(
        (await closed(exact)).revoked_at.getTime(),
        at(SESSION_TTL_MS).getTime(),
        "en el plazo exacto se cierra anotando el plazo",
      );
      assert.equal(
        (await closed(after)).revoked_at.getTime(),
        at(SESSION_TTL_MS).getTime(),
        "un milisegundo despues se anota el plazo, no el instante del barrido",
      );
    });
  },
);

integrationTest("the sweep is idempotent and leaves other users alone", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const sessions = new PgSessionRepository(new PgDatabase(pool));
    const company = await seedCompany(pool);
    const mine = await seedUser(pool);
    const other = await seedUser(pool, { email: "beto@example.com" });
    const expired = {
      issuedAt: at(-2 * SESSION_TTL_MS),
      expiresAt: at(-SESSION_TTL_MS),
      absoluteExpiresAt: at(SESSION_MAX_LIFETIME_MS),
    };

    await sessions.insert(
      sessionOf({ userId: mine.id, companyId: company.id, tokenHash: SESSION_A, ...expired }),
    );
    await sessions.insert(
      sessionOf({ userId: other.id, companyId: company.id, tokenHash: SESSION_B, ...expired }),
    );

    assert.equal(await sessions.closeExpiredByUser(userIdOf(mine.id), at(0)), 1);
    assert.equal(
      await sessions.closeExpiredByUser(userIdOf(mine.id), at(0)),
      0,
      "la segunda pasada no encuentra nada que cerrar",
    );
    assert.equal(
      await countWhere(pool, "session", "user_id = $1 and revoked_at is null", [other.id]),
      1,
      "el barrido es de un usuario, no de la tabla",
    );
  });
});

integrationTest(
  "Login works after a session expired without being revoked, because the sweep frees the slot",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const database = new PgDatabase(pool);
      const sessions = new PgSessionRepository(database);
      const company = await seedCompany(pool);
      const user = await seedUser(pool);
      const stale = sessionOf({
        userId: user.id,
        companyId: company.id,
        tokenHash: SESSION_A,
        issuedAt: at(-2 * SESSION_TTL_MS),
        expiresAt: at(-SESSION_TTL_MS),
        absoluteExpiresAt: at(SESSION_MAX_LIFETIME_MS),
      });

      await seedCredential(pool, { userId: user.id, passwordHash: PASSWORD_HASH });
      await sessions.insert(stale);

      // La prueba de arriba fija el defecto: sin barrido, este login muere en el 23505. Aca entra.
      const { session } = await Login.execute(
        new PgUserRepository(database),
        new PgCredentialRepository(database),
        sessions,
        fakeHasher(),
        fakeTokens(),
        uuidGenerator(),
        fixedClock(T0),
        { email: user.email, password: "correct horse battery staple", companyId: company.id },
      );

      const alive = await sessions.listActiveByUser(userIdOf(user.id), at(0));

      assert.deepEqual(
        alive.map((live) => live.id.value),
        [session.id.value],
        "la unica sesion viva es la nueva",
      );
      assert.equal(await countRows(pool, "session"), 2, "la vieja sigue guardada, cerrada");

      const { rows } = await pool.query(
        "select revoked_at, expires_at from session where id = $1",
        [stale.id.value],
      );

      assert.equal(
        rows[0].revoked_at.getTime(),
        stale.expiresAt.getTime(),
        "se anota el instante en que de verdad termino",
      );
      assert.ok(rows[0].revoked_at.getTime() < T0.getTime(), "nunca el instante del login");
    });
  },
);

integrationTest("the live reads compare against the instant the core passes", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const sessions = new PgSessionRepository(new PgDatabase(pool));
    const company = await seedCompany(pool);
    const user = await seedUser(pool);
    const other = await seedUser(pool, { email: "beto@example.com" });
    const userId = userIdOf(user.id);
    const session = sessionOf({ userId: user.id, companyId: company.id, tokenHash: SESSION_A });

    await sessions.insert(session);

    assert.equal(
      (await sessions.findActiveByUser(userId, at(SESSION_TTL_MS - 1)))?.id.value,
      session.id.value,
      "un milisegundo antes del vencimiento la sesion sigue viva",
    );
    assert.equal(
      await sessions.findActiveByUser(userId, at(SESSION_TTL_MS)),
      null,
      "en el instante exacto del vencimiento ya no vale",
    );

    const revoked = sessionOf({ userId: other.id, companyId: company.id, tokenHash: SESSION_B });

    await sessions.insert(revoked);
    await sessions.update(revoked.revoke(at(1000)));

    assert.deepEqual(await sessions.listActiveByUser(userIdOf(other.id), at(2000)), []);
    assert.equal(await sessions.findActiveByUser(userIdOf(other.id), at(2000)), null);
  });
});

integrationTest("update refuses a session that is not stored", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const sessions = new PgSessionRepository(new PgDatabase(pool));
    const company = await seedCompany(pool);
    const user = await seedUser(pool);
    const missing = sessionOf({
      id: uuid(),
      userId: user.id,
      companyId: company.id,
      tokenHash: SESSION_A,
    });

    await assert.rejects(
      () => sessions.update(missing.revoke(at(1000))),
      (error) => {
        assert.equal(error.code, "RECORD_VANISHED");
        return true;
      },
      "rotar o revocar una sesion que no existe no es un no-op",
    );
  });
});
