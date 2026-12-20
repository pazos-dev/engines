import assert from "node:assert/strict";

import { Logout, Refresh } from "@pazos-dev/identity-core";

import { adapterOf } from "./helpers/adapter.mjs";
import { integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  at,
  deferred,
  fixedClock,
  seedCompany,
  seedUser,
  sessionOf,
  userIdOf,
} from "./helpers/identity.mjs";

function wrapSessions(repository, overrides = {}) {
  return {
    findByTokenHash: (tokenHash) => repository.findByTokenHash(tokenHash),
    findActiveByUser: (userId, now) => repository.findActiveByUser(userId, now),
    listActiveByUser: (userId, now, page) => repository.listActiveByUser(userId, now, page),
    listRevocableByUser: (userId, now) => repository.listRevocableByUser(userId, now),
    countLiveByUser: (userId, now) => repository.countLiveByUser(userId, now),
    closeExpiredByUser: (userId, now) => repository.closeExpiredByUser(userId, now),
    insert: (session) => repository.insert(session),
    revoke: (sessionId, now) => repository.revoke(sessionId, now),
    revokeByCompanyAndUser: (companyId, userId, now) =>
      repository.revokeByCompanyAndUser(companyId, userId, now),
    revokeByCompany: (companyId, now) => repository.revokeByCompany(companyId, now),
    moveCompany: (sessionId, previousTokenHash, companyId, now) =>
      repository.moveCompany(sessionId, previousTokenHash, companyId, now),
    rotate: (previousTokenHash, rotated) => repository.rotate(previousTokenHash, rotated),
    ...overrides,
  };
}

function gatedSessions(repository, count) {
  let arrivals = 0;
  const gate = deferred();
  const wait = async () => {
    arrivals += 1;

    if (arrivals >= count) {
      gate.resolve();
    } else {
      await gate.promise;
    }
  };

  return wrapSessions(repository, {
    async findByTokenHash(tokenHash) {
      const found = await repository.findByTokenHash(tokenHash);
      await wait();
      return found;
    },
  });
}

async function seedLiveSession(pool) {
  const adapter = adapterOf(pool);
  const company = await seedCompany(pool);
  const user = await seedUser(pool, { companyId: company.id });
  const raw = "session-token-shared";
  const tokenHash = await adapter.tokens.hash(raw);
  const session = sessionOf({
    userId: user.id,
    companyId: company.id,
    tokenHash,
  });

  await adapter.sessions.insert(session);

  return { adapter, user, raw, tokenHash, session };
}

integrationTest("two concurrent refreshes of the same token let only one win", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const { adapter, raw, tokenHash, session } = await seedLiveSession(pool);
    const gated = gatedSessions(adapter.sessions, 2);
    const run = () =>
      Refresh.execute(gated, adapter.users, adapter.tokens, fixedClock(at(1000)), {
        token: raw,
      });

    const results = await Promise.allSettled([run(), run()]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");

    assert.equal(fulfilled.length, 1, "un solo refresh gana la rotacion");
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.name, "StaleSessionError");

    const winner = fulfilled[0].value;
    const winnerHash = await adapter.tokens.hash(winner.token);
    const stored = await adapter.sessions.findByTokenHash(winnerHash);

    assert.equal(stored?.id.value, session.id.value);
    assert.equal(stored?.tokenHash, winnerHash);
    assert.equal(await adapter.sessions.findByTokenHash(tokenHash), null);
    assert.equal(Object.hasOwn(winner.session, "tokenHash"), false);
    assert.equal(stored?.revokedAt, undefined);
  });
});

integrationTest("a refresh racing a logout leaves the session revoked", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const { adapter, user, raw, tokenHash, session } = await seedLiveSession(pool);
    const gated = gatedSessions(adapter.sessions, 2);
    const logout = () =>
      Logout.execute(
        gated,
        adapter.tokens,
        fixedClock(at(1000)),
        { token: raw },
        undefined,
        adapter.userWork,
      );
    const refresh = () =>
      Refresh.execute(gated, adapter.users, adapter.tokens, fixedClock(at(1000)), {
        token: raw,
      });

    const [logoutResult, refreshResult] = await Promise.allSettled([logout(), refresh()]);

    assert.equal(logoutResult.status, "fulfilled", "la revocacion siempre encuentra la fila viva");

    const { rows } = await pool.query(
      "select token_hash, revoked_at, closed_at from session where id = $1",
      [session.id.value],
    );

    assert.ok(rows[0].revoked_at instanceof Date, "la fila termina revocada, nunca viva");
    assert.equal(rows[0].closed_at, null);

    if (refreshResult.status === "fulfilled") {
      assert.equal(rows[0].token_hash, await adapter.tokens.hash(refreshResult.value.token));
    } else {
      assert.equal(refreshResult.reason.name, "StaleSessionError");
      assert.equal(rows[0].token_hash, tokenHash, "si perdio, no escribio un token nuevo");
    }

    assert.deepEqual(await adapter.sessions.listActiveByUser(userIdOf(user.id), at(2000)), []);
    assert.equal(await adapter.sessions.findActiveByUser(userIdOf(user.id), at(2000)), null);
  });
});

integrationTest(
  "logout revokes the live session after a refresh already committed a new token",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const { adapter, user, raw, session } = await seedLiveSession(pool);
      const previewRead = deferred();
      const refreshCommitted = deferred();
      let logoutReads = 0;

      // Fuerza el orden: el preview de Logout lee la fila vieja y espera a que Refresh rote y
      // confirme; recien entonces Logout entra a su bloqueo. Con la relectura por hash viejo
      // adentro del lock, esa segunda busqueda ya no encuentra la fila.
      const logoutSessions = wrapSessions(adapter.sessions, {
        async findByTokenHash(tokenHash) {
          const found = await adapter.sessions.findByTokenHash(tokenHash);
          logoutReads += 1;

          if (logoutReads === 1) {
            previewRead.resolve();
            await refreshCommitted.promise;
          }

          return found;
        },
      });
      const refreshSessions = wrapSessions(adapter.sessions, {
        async rotate(previousTokenHash, rotated) {
          const stored = await adapter.sessions.rotate(previousTokenHash, rotated);
          refreshCommitted.resolve();
          return stored;
        },
      });

      const logoutSettled = Logout.execute(
        logoutSessions,
        adapter.tokens,
        fixedClock(at(1000)),
        { token: raw },
        undefined,
        adapter.userWork,
      ).then(
        (value) => ({ status: "fulfilled", value }),
        (reason) => ({ status: "rejected", reason }),
      );
      await previewRead.promise;

      const refreshResult = await Refresh.execute(
        refreshSessions,
        adapter.users,
        adapter.tokens,
        fixedClock(at(1000)),
        { token: raw },
      );
      const rotatedHash = await adapter.tokens.hash(refreshResult.token);
      const logoutOutcome = await logoutSettled;

      assert.equal(
        logoutOutcome.status,
        "fulfilled",
        "la revocacion por id siempre encuentra la fila viva",
      );

      const logoutResult = logoutOutcome.value;
      assert.equal(logoutResult.session.id, session.id.value);
      assert.equal(logoutResult.session.status, "revoked");
      assert.equal(logoutResult.session.revokedAt, at(1000).toISOString());
      assert.deepEqual(
        logoutResult.events.map((event) => event.type),
        ["SessionRevoked"],
      );

      const { rows } = await pool.query(
        `select id, company_id, token_hash, revoked_at, closed_at
           from session
          where user_id = $1`,
        [user.id],
      );

      assert.equal(rows.length, 1, "logout no crea filas de sesion");
      assert.equal(rows[0].id, session.id.value);
      assert.equal(rows[0].company_id, session.companyId.value);
      assert.equal(rows[0].token_hash, rotatedHash);
      assert.equal(rows[0].revoked_at?.getTime(), at(1000).getTime());
      assert.equal(rows[0].closed_at, null);
      assert.notEqual(await adapter.sessions.findByTokenHash(rotatedHash), null);
      assert.deepEqual(await adapter.sessions.listActiveByUser(userIdOf(user.id), at(2000)), []);
      assert.equal(await adapter.sessions.findActiveByUser(userIdOf(user.id), at(2000)), null);
    });
  },
);

integrationTest("rotating a revoked session is refused and leaves it revoked", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const { adapter, tokenHash, session } = await seedLiveSession(pool);
    const rotated = session.rotate("sha256:" + "c".repeat(64), at(2000));

    assert.equal(await adapter.sessions.revoke(session.id, at(1000)), true);
    assert.equal(await adapter.sessions.rotate(tokenHash, rotated), false);

    const stored = await adapter.sessions.findByTokenHash(tokenHash);

    assert.equal(stored?.revokedAt?.getTime(), at(1000).getTime());
    assert.equal(stored?.tokenHash, tokenHash);
    assert.equal(await adapter.sessions.findByTokenHash(rotated.tokenHash), null);
  });
});
