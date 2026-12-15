import assert from "node:assert/strict";

import {
  Login,
  RequestPasswordReset,
  ResetPassword,
  RevokeSession,
  SESSION_TTL_MS,
  ValidateSession,
} from "@pazos-dev/identity-core";

import { PASSWORD, adapterOf } from "./helpers/adapter.mjs";
import { integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  at,
  countRows,
  countWhere,
  fakeHasher,
  fixedClock,
  seedCompany,
  seedCredential,
  seedUser,
  userIdOf,
} from "./helpers/identity.mjs";

// S7 y D33 contra PostgreSQL real: una sola sesion viva por usuario, la segunda entrada revoca la
// primera, y el vencimiento, la revocacion y el reset de contrasena dejan de servir de verdad.
//
// Las sesiones no se miran por dentro: se mira lo que el portador puede hacer. Cada afirmacion negativa
// viene con su control positivo al lado, porque "el token no sirve" tambien es lo que se ve cuando la
// prueba esta mal armada.
//
// El instante lo aporta el reloj del host en cada llamada, asi que el vencimiento se prueba en el borde
// exacto sin esperar: la sesion vive 12 horas y la prueba lo que mueve es el reloj.

function loginAt(adapter, companyId, email, clock) {
  return Login.execute(
    adapter.userWork,
    adapter.users,
    adapter.credentials,
    adapter.memberships,
    adapter.companies,
    adapter.sessions,
    fakeHasher(),
    adapter.tokens,
    adapter.ids,
    clock,
    { email, password: PASSWORD, companyId },
  );
}

function validating(adapter, token, clock) {
  return ValidateSession.execute(adapter.sessions, adapter.users, adapter.tokens, clock, { token });
}

async function liveSessions(adapter, userId) {
  const sessions = await adapter.sessions.listActiveByUser(
    userIdOf(userId),
    at(SESSION_TTL_MS - 1),
  );

  return sessions.map((session) => session.id.value);
}

integrationTest("a second login revokes the first one: one live session per user", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const company = await seedCompany(pool);
    const user = await seedUser(pool, { companyId: company.id });
    const adapter = adapterOf(pool);

    await seedCredential(pool, { userId: user.id });

    const first = await loginAt(adapter, company.id, user.email, fixedClock(at(0)));

    // Control positivo: el primer token sirve antes de que exista el segundo.
    const alive = await validating(adapter, first.token, fixedClock(at(1000)));

    assert.equal(alive.session.id, first.session.id);

    const second = await loginAt(adapter, company.id, user.email, fixedClock(at(2000)));

    assert.equal(
      second.events.length,
      1,
      "el segundo login informa que tumbo la sesion anterior (S7, D36)",
    );
    await assert.rejects(
      () => validating(adapter, first.token, fixedClock(at(3000))),
      (error) => {
        assert.equal(error.name, "RevokedSessionError");
        return true;
      },
      "el token de la primera sesion deja de servir",
    );

    // Control positivo del otro lado: el token nuevo si sirve, y queda una sola sesion viva.
    const current = await validating(adapter, second.token, fixedClock(at(3000)));

    assert.equal(current.session.id, second.session.id);
    assert.equal(await countRows(pool, "session"), 2, "las dos filas quedan: historia, no borrado");
    assert.deepEqual(
      await liveSessions(adapter, user.id),
      [second.session.id],
      "una sola viva por usuario (S7)",
    );
  });
});

integrationTest("a session stops working at its deadline", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const company = await seedCompany(pool);
    const user = await seedUser(pool, { companyId: company.id });
    const adapter = adapterOf(pool);

    await seedCredential(pool, { userId: user.id });

    const { token } = await loginAt(adapter, company.id, user.email, fixedClock(at(0)));

    // Control positivo: un milisegundo antes del plazo la sesion todavia sirve.
    const before = await validating(adapter, token, fixedClock(at(SESSION_TTL_MS - 1)));

    assert.equal(before.session.id !== "", true);

    await assert.rejects(
      () => validating(adapter, token, fixedClock(at(SESSION_TTL_MS))),
      (error) => {
        assert.equal(error.name, "ExpiredSessionError");
        return true;
      },
      "a las 12 horas exactas la sesion ya no vale (T7)",
    );
  });
});

integrationTest("a revoked session stops working", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const company = await seedCompany(pool);
    const user = await seedUser(pool, { companyId: company.id });
    const adapter = adapterOf(pool);

    await seedCredential(pool, { userId: user.id });

    const { session, token } = await loginAt(adapter, company.id, user.email, fixedClock(at(0)));

    // Control positivo: antes de revocar, el token sirve.
    await validating(adapter, token, fixedClock(at(1000)));

    const revoked = await RevokeSession.execute(
      adapter.sessions,
      fixedClock(at(2000)),
      { actorUserId: user.id, sessionId: session.id },
      undefined,
      undefined,
      adapter.userWork,
    );

    assert.equal(revoked.session.revokedAt, at(2000).toISOString());
    assert.equal(Object.hasOwn(revoked.session, "tokenHash"), false);

    await assert.rejects(
      () => validating(adapter, token, fixedClock(at(3000))),
      (error) => {
        assert.equal(error.name, "RevokedSessionError");
        return true;
      },
      "revocar es terminar: el token no vuelve a servir",
    );
    assert.deepEqual(await liveSessions(adapter, user.id), [], "no queda ninguna viva");
  });
});

integrationTest("a password reset revokes every live session of the user", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const company = await seedCompany(pool);
    const user = await seedUser(pool, { companyId: company.id });
    const adapter = adapterOf(pool);

    await seedCredential(pool, { userId: user.id });

    const { token } = await loginAt(adapter, company.id, user.email, fixedClock(at(0)));

    const requested = await RequestPasswordReset.execute(
      adapter.userWork,
      adapter.users,
      adapter.challenges,
      adapter.tokens,
      fixedClock(at(1000)),
      { email: user.email },
    );

    assert.ok(requested.token !== null, "el host recibe el enlace que tiene que enviar (D32)");

    // Control positivo: la sesion emitida antes del reset todavia sirve un instante antes.
    await validating(adapter, token, fixedClock(at(1500)));

    const reset = await ResetPassword.execute(
      adapter.userWork,
      adapter.users,
      adapter.credentials,
      adapter.challenges,
      adapter.sessions,
      fakeHasher(),
      adapter.tokens,
      fixedClock(at(2000)),
      { token: requested.token, newPassword: "a new strong passphrase" },
    );

    assert.equal(reset.revokedSessions, 1, "el reset revoca todas las sesiones (D33)");
    await assert.rejects(
      () => validating(adapter, token, fixedClock(at(3000))),
      (error) => {
        assert.equal(error.name, "RevokedSessionError");
        return true;
      },
      "una contrasena nueva con la sesion vieja viva es el bug que D33 evita",
    );

    assert.deepEqual(await liveSessions(adapter, user.id), []);
    assert.equal(
      await countWhere(pool, "session", "revoked_at is not null", []),
      1,
      "la fila dice que alguien la revoco, no que vencio (L33, L34)",
    );
    assert.equal(await countWhere(pool, "session", "closed_at is not null", []), 0);
  });
});
