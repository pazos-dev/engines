import assert from "node:assert/strict";

import { Login, Session, SessionId } from "@pazos-dev/identity-core";

import {
  PgCompanyRepository,
  PgCredentialRepository,
  PgDatabase,
  PgMembershipRepository,
  PgSessionRepository,
  PgUserRepository,
  PgUserUnitOfWork,
} from "../dist/index.js";
import { PG_ERROR, expectCode, integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  PASSWORD_HASH,
  SESSION_MAX_LIFETIME_MS,
  SESSION_TTL_MS,
  T0,
  at,
  companyIdOf,
  countRows,
  countWhere,
  fakeHasher,
  fakeTokens,
  fixedClock,
  seedCompany,
  seedCredential,
  seedMembership,
  seedUser,
  sessionOf,
  userIdOf,
  uuid,
  uuidGenerator,
} from "./helpers/identity.mjs";

// S22/A16 en la base: el indice vivo es parcial pero no unico, asi que un usuario puede tener varias
// sesiones vivas y la politica del host decide el tope. El repositorio cuenta las vivas con
// `countLiveByUser` y expone la etiqueta opcional de dispositivo. Cerrar y revocar siguen siendo dos
// finales distintos que la fila distingue: `revoked_at` es que alguien la revoco, `closed_at` es que
// vencio y el barrido la cerro.

const SESSION_A = "sha256:" + "1".repeat(64);
const SESSION_B = "sha256:" + "2".repeat(64);

integrationTest("a session round-trips through insert and findByTokenHash", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const sessions = new PgSessionRepository(new PgDatabase(pool));
    const company = await seedCompany(pool);
    const user = await seedUser(pool, { companyId: company.id });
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
  "the live index is not unique, so several live sessions coexist for one user",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const sessions = new PgSessionRepository(new PgDatabase(pool));
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { companyId: company.id });
      const userId = userIdOf(user.id);
      const first = sessionOf({ userId: user.id, companyId: company.id, tokenHash: SESSION_A });
      const second = sessionOf({ userId: user.id, companyId: company.id, tokenHash: SESSION_B });

      await sessions.insert(first);
      await sessions.insert(second);

      const alive = await sessions.listActiveByUser(userId, at(60_000));

      assert.deepEqual(
        alive.map((session) => session.id.value).toSorted(),
        [first.id.value, second.id.value].toSorted(),
        "el indice parcial no unico acepta las dos sesiones vivas (S22)",
      );
      assert.equal(await sessions.countLiveByUser(userId, at(60_000)), 2);
      assert.equal(await countWhere(pool, "session", "user_id = $1", [user.id]), 2);
    });
  },
);

integrationTest(
  "an expired session is not live and does not block a new live session",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const sessions = new PgSessionRepository(new PgDatabase(pool));
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { companyId: company.id });
      const userId = userIdOf(user.id);
      const stale = sessionOf({
        userId: user.id,
        companyId: company.id,
        tokenHash: SESSION_A,
        issuedAt: at(-2 * SESSION_TTL_MS),
        expiresAt: at(-SESSION_TTL_MS),
        absoluteExpiresAt: at(SESSION_MAX_LIFETIME_MS - 2 * SESSION_TTL_MS),
      });
      const fresh = sessionOf({ userId: user.id, companyId: company.id, tokenHash: SESSION_B });

      await sessions.insert(stale);

      assert.equal(await sessions.findActiveByUser(userId, at(0)), null);
      assert.equal(await sessions.countLiveByUser(userId, at(0)), 0);

      await sessions.insert(fresh);

      assert.equal(await sessions.countLiveByUser(userId, at(0)), 1);
      assert.deepEqual(
        (await sessions.listActiveByUser(userId, at(0))).map((session) => session.id.value),
        [fresh.id.value],
      );
      assert.equal(await sessions.closeExpiredByUser(userId, at(0)), 1);

      const { rows } = await pool.query("select closed_at, revoked_at from session where id = $1", [
        stale.id.value,
      ]);

      assert.ok(rows[0].closed_at instanceof Date, "el barrido cierra la vencida");
      assert.equal(rows[0].revoked_at, null, "cerrarla no es revocarla");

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
  "countLiveByUser counts only live sessions of the user at the instant the core passes",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const sessions = new PgSessionRepository(new PgDatabase(pool));
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { companyId: company.id });
      const other = await seedUser(pool, { companyId: company.id, email: "beto@example.com" });
      const first = sessionOf({ userId: user.id, companyId: company.id, tokenHash: SESSION_A });
      const second = sessionOf({ userId: user.id, companyId: company.id, tokenHash: SESSION_B });
      const foreign = sessionOf({
        userId: other.id,
        companyId: company.id,
        tokenHash: "sha256:" + "3".repeat(64),
      });

      await sessions.insert(first);
      await sessions.insert(second);
      await sessions.insert(foreign);
      assert.equal(await sessions.revoke(second.id, at(1000)), true);

      assert.equal(await sessions.countLiveByUser(userIdOf(user.id), at(2000)), 1);
      assert.equal(
        await sessions.countLiveByUser(userIdOf(user.id), at(SESSION_TTL_MS)),
        0,
        "en el vencimiento exacto ya no cuenta",
      );
      assert.equal(await sessions.countLiveByUser(userIdOf(other.id), at(2000)), 1);
    });
  },
);

integrationTest("the optional device label round-trips and is returned by live reads", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const sessions = new PgSessionRepository(new PgDatabase(pool));
    const company = await seedCompany(pool);
    const user = await seedUser(pool, { companyId: company.id });
    const userId = userIdOf(user.id);
    const phone = sessionOf({
      userId: user.id,
      companyId: company.id,
      tokenHash: SESSION_A,
      deviceLabel: "phone",
    });
    const laptop = sessionOf({
      userId: user.id,
      companyId: company.id,
      tokenHash: SESSION_B,
      deviceLabel: "laptop",
    });

    await sessions.insert(phone);
    await sessions.insert(laptop);

    const stored = await sessions.findByTokenHash(SESSION_A);

    assert.equal(stored?.deviceLabel, "phone");
    assert.deepEqual(
      (await sessions.listActiveByUser(userId, at(1000)))
        .map((session) => [session.tokenHash, session.deviceLabel])
        .toSorted(),
      [
        [SESSION_A, "phone"],
        [SESSION_B, "laptop"],
      ].toSorted(),
    );

    await expectCode(
      pool.query("update session set device_label = '   ' where id = $1", [phone.id.value]),
      PG_ERROR.CHECK_VIOLATION,
      "la etiqueta no puede ser texto vacio",
    );
    await expectCode(
      pool.query("update session set device_label = $2 where id = $1", [
        phone.id.value,
        "x".repeat(101),
      ]),
      PG_ERROR.CHECK_VIOLATION,
      "la etiqueta tiene tope de largo",
    );
  });
});

integrationTest(
  "closeExpiredByUser closes at the deadline, not one millisecond before",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const sessions = new PgSessionRepository(new PgDatabase(pool));
      const company = await seedCompany(pool);
      const users = [
        await seedUser(pool, { companyId: company.id, email: "before@example.com" }),
        await seedUser(pool, { companyId: company.id, email: "at@example.com" }),
        await seedUser(pool, { companyId: company.id, email: "after@example.com" }),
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
          "select closed_at, revoked_at, expires_at from session where user_id = $1",
          [userId.value],
        );

        return rows[0];
      };

      assert.equal((await closed(before)).closed_at, null, "un milisegundo antes sigue viva");
      // El instante escrito es el plazo, no el `now` del barrido: la fila dice cuando murio la sesion.
      assert.equal(
        (await closed(exact)).closed_at.getTime(),
        at(SESSION_TTL_MS).getTime(),
        "en el plazo exacto se cierra anotando el plazo",
      );
      assert.equal(
        (await closed(after)).closed_at.getTime(),
        at(SESSION_TTL_MS).getTime(),
        "un milisegundo despues se anota el plazo, no el instante del barrido",
      );
      assert.equal(
        (await closed(after)).revoked_at,
        null,
        "cerrar no es revocar: nadie decidio terminar esa sesion, se termino (L33)",
      );
    });
  },
);

integrationTest("the sweep is idempotent and leaves other users alone", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const sessions = new PgSessionRepository(new PgDatabase(pool));
    const company = await seedCompany(pool);
    const mine = await seedUser(pool, { companyId: company.id });
    const other = await seedUser(pool, { companyId: company.id, email: "beto@example.com" });
    const expired = {
      issuedAt: at(-2 * SESSION_TTL_MS),
      expiresAt: at(-SESSION_TTL_MS),
      absoluteExpiresAt: at(SESSION_MAX_LIFETIME_MS - 2 * SESSION_TTL_MS),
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
      await countWhere(
        pool,
        "session",
        "user_id = $1 and closed_at is null and revoked_at is null",
        [other.id],
      ),
      1,
      "el barrido es de un usuario, no de la tabla",
    );
  });
});

integrationTest("the sweep frees the single-live slot without revoking", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const sessions = new PgSessionRepository(new PgDatabase(pool));
    const company = await seedCompany(pool);
    const user = await seedUser(pool, { companyId: company.id });
    const stale = sessionOf({
      userId: user.id,
      companyId: company.id,
      tokenHash: SESSION_A,
      issuedAt: at(-2 * SESSION_TTL_MS),
      expiresAt: at(-SESSION_TTL_MS),
      absoluteExpiresAt: at(SESSION_MAX_LIFETIME_MS - 2 * SESSION_TTL_MS),
    });
    const fresh = sessionOf({
      userId: user.id,
      companyId: company.id,
      tokenHash: SESSION_B,
    });

    await sessions.insert(stale);
    assert.equal(await sessions.closeExpiredByUser(userIdOf(user.id), at(0)), 1);

    // Con el unico parcial mirando las dos columnas, la fila cerrada ya no ocupa el lugar: el alta pasa sin
    // revocar nada. Antes de L33 esta misma insercion moria en el 23505.
    await sessions.insert(fresh);

    assert.deepEqual(
      (await sessions.listActiveByUser(userIdOf(user.id), at(0))).map(
        (session) => session.id.value,
      ),
      [fresh.id.value],
      "la unica viva es la nueva",
    );
    assert.equal(await countRows(pool, "session"), 2, "la cerrada sigue guardada");
  });
});

integrationTest(
  "revoking and closing are different endings and the row tells them apart",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const sessions = new PgSessionRepository(new PgDatabase(pool));
      const company = await seedCompany(pool);
      const revoked = await seedUser(pool, { companyId: company.id });
      const swept = await seedUser(pool, { companyId: company.id, email: "beto@example.com" });

      const byHand = sessionOf({
        userId: revoked.id,
        companyId: company.id,
        tokenHash: SESSION_A,
      });

      await sessions.insert(byHand);
      assert.equal(await sessions.revoke(byHand.id, at(1000)), true);

      await sessions.insert(
        sessionOf({
          userId: swept.id,
          companyId: company.id,
          tokenHash: SESSION_B,
          issuedAt: at(-2 * SESSION_TTL_MS),
          expiresAt: at(-SESSION_TTL_MS),
          absoluteExpiresAt: at(SESSION_MAX_LIFETIME_MS - 2 * SESSION_TTL_MS),
        }),
      );

      assert.equal(await sessions.closeExpiredByUser(userIdOf(swept.id), at(0)), 1);

      const { rows } = await pool.query(
        "select user_id, revoked_at, closed_at from session order by user_id",
      );
      const endingOf = (userId) => rows.find((row) => row.user_id === userId);

      assert.ok(endingOf(revoked.id).revoked_at instanceof Date, "la revocada lleva revoked_at");
      assert.equal(endingOf(revoked.id).closed_at, null, "y no lleva closed_at");
      assert.ok(endingOf(swept.id).closed_at instanceof Date, "la barrida lleva closed_at");
      assert.equal(endingOf(swept.id).revoked_at, null, "y no lleva revoked_at");

      // La restriccion de la fila lo dice tambien: una sesion no se puede revocar y cerrar a la vez.
      await expectCode(
        pool.query("update session set revoked_at = $1, closed_at = $2 where user_id = $3", [
          at(1000),
          at(2000),
          revoked.id,
        ]),
        PG_ERROR.CHECK_VIOLATION,
        "una fila termina de una sola forma",
      );

      // Y el barrido no toca lo que ya esta revocado: no hay nada que cerrar.
      assert.equal(
        await sessions.closeExpiredByUser(userIdOf(revoked.id), at(10 * SESSION_TTL_MS)),
        0,
        "lo revocado no se barre",
      );
    });
  },
);

integrationTest(
  "Login works after a session expired without being revoked, because the sweep frees the slot",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const database = new PgDatabase(pool);
      const sessions = new PgSessionRepository(database);
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { companyId: company.id });
      const stale = sessionOf({
        userId: user.id,
        companyId: company.id,
        tokenHash: SESSION_A,
        issuedAt: at(-2 * SESSION_TTL_MS),
        expiresAt: at(-SESSION_TTL_MS),
        absoluteExpiresAt: at(SESSION_MAX_LIFETIME_MS - 2 * SESSION_TTL_MS),
      });

      await seedCredential(pool, { userId: user.id, passwordHash: PASSWORD_HASH });
      await sessions.insert(stale);

      // La prueba de arriba fija el defecto: sin barrido, este login muere en el 23505. Aca entra.
      const { session } = await Login.execute(
        new PgUserUnitOfWork(database),
        new PgUserRepository(database),
        new PgCredentialRepository(database),
        new PgMembershipRepository(database),
        new PgCompanyRepository(database),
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
        "select closed_at, revoked_at, expires_at from session where id = $1",
        [stale.id.value],
      );

      assert.equal(
        rows[0].closed_at.getTime(),
        stale.expiresAt.getTime(),
        "se anota el instante en que de verdad termino",
      );
      assert.ok(rows[0].closed_at.getTime() < T0.getTime(), "nunca el instante del login");
      assert.equal(rows[0].revoked_at, null, "el login no revoca la vencida: la cierra");
    });
  },
);

integrationTest("the live reads compare against the instant the core passes", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const sessions = new PgSessionRepository(new PgDatabase(pool));
    const company = await seedCompany(pool);
    const user = await seedUser(pool, { companyId: company.id });
    const other = await seedUser(pool, { companyId: company.id, email: "beto@example.com" });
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
    assert.equal(await sessions.revoke(revoked.id, at(1000)), true);

    assert.deepEqual(await sessions.listActiveByUser(userIdOf(other.id), at(2000)), []);
    assert.equal(await sessions.findActiveByUser(userIdOf(other.id), at(2000)), null);
  });
});

integrationTest("revoke is a narrow write guarded by liveness", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const sessions = new PgSessionRepository(new PgDatabase(pool));
    const company = await seedCompany(pool);
    const user = await seedUser(pool, { companyId: company.id });
    const other = await seedUser(pool, { companyId: company.id, email: "other@example.com" });
    const live = sessionOf({ userId: user.id, companyId: company.id, tokenHash: SESSION_A });
    const stale = sessionOf({
      userId: other.id,
      companyId: company.id,
      tokenHash: SESSION_B,
      issuedAt: at(-2 * SESSION_TTL_MS),
      expiresAt: at(-SESSION_TTL_MS),
      absoluteExpiresAt: at(SESSION_MAX_LIFETIME_MS - 2 * SESSION_TTL_MS),
    });

    await sessions.insert(live);
    await sessions.insert(stale);

    assert.equal(await sessions.revoke(live.id, at(1000)), true);
    assert.equal(
      (await sessions.findByTokenHash(SESSION_A))?.revokedAt?.getTime(),
      at(1000).getTime(),
      "revocar anota el instante y solo el instante",
    );
    assert.equal(
      await sessions.revoke(live.id, at(2000)),
      false,
      "una revocada no se revoca dos veces",
    );
    assert.equal(await sessions.revoke(stale.id, at(0)), false, "una vencida no se revoca");
  });
});

integrationTest("rotate and moveCompany guard the expected hash and liveness", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const sessions = new PgSessionRepository(new PgDatabase(pool));
    const first = await seedCompany(pool);
    const second = await seedCompany(pool, { name: "Other", slug: "other" });
    const user = await seedUser(pool, { companyId: first.id });
    await seedMembership(pool, { companyId: second.id, userId: user.id });
    const session = sessionOf({ userId: user.id, companyId: first.id, tokenHash: SESSION_A });
    const rotated = sessionOf({
      id: session.id.value,
      userId: user.id,
      companyId: first.id,
      tokenHash: SESSION_B,
      issuedAt: at(1000),
      expiresAt: at(1000 + SESSION_TTL_MS),
      absoluteExpiresAt: at(1000 + SESSION_MAX_LIFETIME_MS),
    });

    await sessions.insert(session);

    assert.equal(await sessions.rotate(SESSION_A, rotated), true);
    const afterRotation = await sessions.findByTokenHash(SESSION_B);

    assert.equal(afterRotation?.companyId.value, first.id, "rotar no mueve la compania");
    assert.equal(afterRotation?.issuedAt.getTime(), at(1000).getTime());
    assert.equal(await sessions.rotate(SESSION_A, rotated), false, "el hash viejo ya no rota");

    assert.equal(
      await sessions.moveCompany(session.id, SESSION_B, companyIdOf(second.id), at(2000)),
      true,
    );
    assert.equal(
      (await sessions.findByTokenHash(SESSION_B))?.companyId.value,
      second.id,
      "moveCompany mueve solo la compania activa",
    );
    assert.equal(
      await sessions.moveCompany(session.id, SESSION_A, companyIdOf(first.id), at(3000)),
      false,
      "un hash que ya no es el de la fila no mueve nada",
    );
  });
});

integrationTest("the repository no longer exposes a blanket update (S3)", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const sessions = new PgSessionRepository(new PgDatabase(pool));

    assert.equal("update" in sessions, false, "la reescritura completa no existe en el adaptador");
    assert.equal(typeof sessions.update, "undefined");
    assert.equal(await sessions.revoke(new SessionId(uuid()), at(1000)), false);
  });
});
