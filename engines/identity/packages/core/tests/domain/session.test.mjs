import assert from "node:assert/strict";
import test from "node:test";

import {
  CompanyId,
  SESSION_MAX_LIFETIME_MS,
  SESSION_TTL_MS,
  Session,
  SessionError,
  SessionId,
  UserId,
} from "../../dist/index.js";

const ISSUED_AT = new Date("2027-03-01T00:00:00.000Z");
const EXPIRES_AT = new Date(ISSUED_AT.getTime() + SESSION_TTL_MS);
const ABSOLUTE_EXPIRES_AT = new Date(ISSUED_AT.getTime() + SESSION_MAX_LIFETIME_MS);
const BEFORE_EXPIRY = new Date(EXPIRES_AT.getTime() - 1);
const AFTER_EXPIRY = new Date(EXPIRES_AT.getTime() + 1);
const BEFORE_CAP = new Date(ABSOLUTE_EXPIRES_AT.getTime() - 1);
const AFTER_CAP = new Date(ABSOLUTE_EXPIRES_AT.getTime() + 1);
const HASH = "a".repeat(64);
const ROTATED_HASH = "b".repeat(64);

function sessionProps(props = {}) {
  return {
    id: new SessionId("s-1"),
    userId: new UserId("u-1"),
    companyId: new CompanyId("c-1"),
    tokenHash: HASH,
    issuedAt: ISSUED_AT,
    expiresAt: EXPIRES_AT,
    absoluteExpiresAt: ABSOLUTE_EXPIRES_AT,
    ...props,
  };
}

function aSession(props = {}) {
  // Las sesiones de estas pruebas son filas guardadas: entran por la puerta de lectura, no por el
  // constructor, que es el que exige el tope de emision (S16).
  return Session.rehydrate(sessionProps(props));
}

function assertSessionError(error, name, pattern) {
  assert.ok(error instanceof SessionError, `${error} is not a SessionError`);
  assert.equal(error.name, name);
  if (pattern) {
    assert.match(error.message, pattern);
  }
  return true;
}

test("a session lives twelve hours and never more than seven days", () => {
  // D13/S7: la ventana corta es el TTL; el tope absoluto es el de la cadena de rotaciones.
  assert.equal(SESSION_TTL_MS, 12 * 60 * 60 * 1000);
  assert.equal(SESSION_MAX_LIFETIME_MS, 7 * 24 * 60 * 60 * 1000);
  assert.ok(SESSION_TTL_MS < SESSION_MAX_LIFETIME_MS);
});

test("a session is born active, bound to a user and to an active company, with no revocation", () => {
  const session = aSession();

  assert.equal(session.id.value, "s-1");
  assert.equal(session.userId.value, "u-1");
  assert.equal(session.companyId.value, "c-1");
  assert.equal(session.tokenHash, HASH);
  assert.equal(session.issuedAt.getTime(), ISSUED_AT.getTime());
  assert.equal(session.expiresAt.getTime(), EXPIRES_AT.getTime());
  assert.equal(session.absoluteExpiresAt.getTime(), ABSOLUTE_EXPIRES_AT.getTime());
  assert.equal(session.revokedAt, undefined);
  assert.ok(!session.isRevoked);
  assert.ok(session.isActiveAt(ISSUED_AT));
});

test("a session belongs to its user, not to whoever holds the token", () => {
  const session = aSession();

  assert.ok(session.belongsTo(new UserId("u-1")));
  assert.ok(session.belongsTo(new UserId("  u-1  ")));
  assert.ok(!session.belongsTo(new UserId("u-2")));
});

test("a session is active until expiresAt and dead exactly at it", () => {
  const session = aSession();

  assert.ok(session.isActiveAt(BEFORE_EXPIRY));
  assert.ok(!session.isExpiredAt(BEFORE_EXPIRY));

  assert.ok(!session.isActiveAt(EXPIRES_AT));
  assert.ok(session.isExpiredAt(EXPIRES_AT));

  assert.ok(!session.isActiveAt(AFTER_EXPIRY));
  assert.ok(session.isExpiredAt(AFTER_EXPIRY));
});

test("a session is not active before the instant it was issued", () => {
  // S9: la ventana tiene dos bordes. Antes de `issuedAt` la sesion todavia no existe, asi que
  // aceptarla convertiria una fila mal escrita en una credencial valida por adelantado.
  const session = aSession();
  const beforeIssue = new Date(ISSUED_AT.getTime() - 1);

  assert.ok(!session.isActiveAt(beforeIssue));
  assert.ok(session.isActiveAt(ISSUED_AT));

  // No es lo mismo que vencida: una sesion que aun no empezo no murio por tiempo, y `isExpiredAt`
  // sigue contestando que no (la decision esta en el doc de `isActiveAt`).
  assert.ok(!session.isExpiredAt(beforeIssue));
});

test("the absolute cap ends a session even when a stored window reaches past it", () => {
  // Una fila que llego de la base con la ventana corrida no puede vivir mas que el tope de la
  // cadena: el tope gana, no la ventana.
  const inconsistent = aSession({
    expiresAt: new Date(ABSOLUTE_EXPIRES_AT.getTime() + 60 * 60 * 1000),
  });

  assert.ok(inconsistent.isActiveAt(BEFORE_CAP));
  assert.ok(!inconsistent.isActiveAt(ABSOLUTE_EXPIRES_AT));
  assert.ok(inconsistent.isExpiredAt(ABSOLUTE_EXPIRES_AT));
  assert.ok(!inconsistent.isActiveAt(AFTER_CAP));
});

test("revoking returns a new revoked session and leaves the original active", () => {
  const session = aSession();
  const revoked = session.revoke(BEFORE_EXPIRY);

  assert.notEqual(revoked, session);
  assert.ok(revoked.isRevoked);
  assert.equal(revoked.revokedAt.getTime(), BEFORE_EXPIRY.getTime());
  assert.ok(revoked.id.equals(session.id));
  assert.ok(revoked.userId.equals(session.userId));
  assert.ok(revoked.companyId.equals(session.companyId));
  assert.equal(revoked.tokenHash, HASH);

  // Revocada es revocada en todo instante, incluso antes del momento de la revocacion.
  for (const now of [ISSUED_AT, BEFORE_EXPIRY, AFTER_EXPIRY]) {
    assert.ok(!revoked.isActiveAt(now));
  }

  assert.ok(session.isActiveAt(BEFORE_EXPIRY));
  assert.ok(!session.isRevoked);
});

test("revoking an already revoked session is named, not idempotent", () => {
  const revoked = aSession().revoke(BEFORE_EXPIRY);

  assert.throws(
    () => revoked.revoke(AFTER_EXPIRY),
    (error) => assertSessionError(error, "SessionAlreadyRevokedError", /revoked at/),
  );
});

test("revoking a session that already expired is refused instead of recorded", () => {
  for (const now of [EXPIRES_AT, AFTER_EXPIRY, AFTER_CAP]) {
    assert.throws(
      () => aSession().revoke(now),
      (error) => assertSessionError(error, "SessionExpiredError", /expired/),
    );
  }
});

test("rotating opens a fresh twelve hour window from now on the same session chain", () => {
  const session = aSession();
  const now = new Date(ISSUED_AT.getTime() + 60 * 60 * 1000);
  const rotated = session.rotate(ROTATED_HASH, now);

  assert.notEqual(rotated, session);
  assert.ok(rotated.id.equals(session.id));
  assert.ok(rotated.userId.equals(session.userId));
  assert.ok(rotated.companyId.equals(session.companyId));
  assert.equal(rotated.tokenHash, ROTATED_HASH);
  assert.equal(rotated.issuedAt.getTime(), now.getTime());
  assert.equal(rotated.expiresAt.getTime(), now.getTime() + SESSION_TTL_MS);
  assert.equal(rotated.absoluteExpiresAt.getTime(), ABSOLUTE_EXPIRES_AT.getTime());
  assert.equal(rotated.revokedAt, undefined);
  assert.ok(rotated.isActiveAt(now));

  // El dominio no revoca el anterior: reemplazarlo es del caso de uso (T8).
  assert.equal(session.tokenHash, HASH);
  assert.equal(session.issuedAt.getTime(), ISSUED_AT.getTime());
  assert.ok(session.isActiveAt(now));
});

test("rotation stops at the absolute cap instead of passing it", () => {
  // La ultima ventana de una cadena que ya roto: se emitio una hora antes del tope y vence justo
  // en el tope, asi que rotar 12 horas antes no puede pasarlo.
  const lastWindow = aSession({
    issuedAt: new Date(ABSOLUTE_EXPIRES_AT.getTime() - 60 * 60 * 1000),
    expiresAt: ABSOLUTE_EXPIRES_AT,
    absoluteExpiresAt: ABSOLUTE_EXPIRES_AT,
  });

  assert.ok(lastWindow.isActiveAt(BEFORE_CAP));

  const rotated = lastWindow.rotate(ROTATED_HASH, BEFORE_CAP);

  assert.equal(rotated.expiresAt.getTime(), ABSOLUTE_EXPIRES_AT.getTime());
  assert.ok(rotated.isActiveAt(BEFORE_CAP));
  assert.ok(!rotated.isActiveAt(ABSOLUTE_EXPIRES_AT));
  assert.ok(rotated.isExpiredAt(ABSOLUTE_EXPIRES_AT));
  assert.ok(!rotated.isActiveAt(AFTER_CAP));
});

test("nothing rotates a revoked or expired session", () => {
  const revoked = aSession().revoke(BEFORE_EXPIRY);

  assert.throws(
    () => revoked.rotate(ROTATED_HASH, BEFORE_EXPIRY),
    (error) => assertSessionError(error, "SessionAlreadyRevokedError"),
  );

  for (const now of [EXPIRES_AT, AFTER_EXPIRY, ABSOLUTE_EXPIRES_AT, AFTER_CAP]) {
    assert.throws(
      () => aSession().rotate(ROTATED_HASH, now),
      (error) => assertSessionError(error, "SessionExpiredError"),
    );
  }
});

test("rotation refuses a token hash it cannot store and never repeats it", () => {
  const secret = "s3cr3t-token";

  for (const tokenHash of [secret, undefined, null, "", "a".repeat(513), 7]) {
    assert.throws(
      () => aSession().rotate(tokenHash, ISSUED_AT),
      (error) => {
        assertSessionError(error, "InvalidSessionTokenHashError", /token hash/);
        if (typeof tokenHash === "string") {
          assert.ok(!error.message.includes(secret));
        }
        return true;
      },
    );
  }

  assert.equal(aSession().rotate(`  ${ROTATED_HASH}  `, ISSUED_AT).tokenHash, ROTATED_HASH);
});

test("the token hash is required, bounded, whitespace free and stored trimmed", () => {
  assert.equal(aSession({ tokenHash: `  ${HASH}  ` }).tokenHash, HASH);

  for (const tokenHash of [
    undefined,
    null,
    "",
    "   ",
    "a".repeat(31),
    "a".repeat(513),
    `${"a".repeat(32)} ${"b".repeat(32)}`,
    7,
  ]) {
    assert.throws(
      () => aSession({ tokenHash }),
      (error) => assertSessionError(error, "InvalidSessionTokenHashError", /token hash/),
    );
  }
});

test("an error never repeats the stored token hash", () => {
  const secret = "s3cr3t-token";

  assert.throws(
    () => aSession({ tokenHash: secret }),
    (error) => {
      assertSessionError(error, "InvalidSessionTokenHashError");
      assert.ok(!error.message.includes(secret));
      return true;
    },
  );
});

test("issuedAt, expiresAt and absoluteExpiresAt are required real dates, and each is named", () => {
  for (const field of ["issuedAt", "expiresAt", "absoluteExpiresAt"]) {
    for (const value of [undefined, null, "2027-03-01T00:00:00.000Z", 0, new Date(Number.NaN)]) {
      assert.throws(
        () => aSession({ [field]: value }),
        (error) => {
          assertSessionError(error, "InvalidSessionInstantError", new RegExp(field));
          return true;
        },
      );
    }
  }
});

test("a session window that ends before it starts is refused", () => {
  for (const props of [
    { expiresAt: ISSUED_AT },
    { expiresAt: new Date(ISSUED_AT.getTime() - 1) },
    { absoluteExpiresAt: ISSUED_AT },
    { absoluteExpiresAt: new Date(ISSUED_AT.getTime() - 1) },
  ]) {
    assert.throws(
      () => aSession(props),
      (error) => assertSessionError(error, "InvalidSessionWindowError", /window/),
    );
  }
});

test("an absent revokedAt leaves the session alive, a present but invalid one is rejected", () => {
  assert.equal(aSession().revokedAt, undefined);

  for (const revokedAt of [null, "2027-02-01T00:00:00.000Z", 0, new Date(Number.NaN)]) {
    assert.throws(
      () => aSession({ revokedAt }),
      (error) => assertSessionError(error, "InvalidSessionInstantError", /revokedAt/),
    );
  }

  const rehydrated = aSession({ revokedAt: BEFORE_EXPIRY });

  assert.ok(rehydrated.isRevoked);
  assert.ok(!rehydrated.isActiveAt(ISSUED_AT));
  assert.equal(rehydrated.revokedAt.getTime(), BEFORE_EXPIRY.getTime());
});

test("every now is validated before anything else", () => {
  for (const now of [undefined, null, "2027-03-01T00:00:00.000Z", 0, new Date(Number.NaN)]) {
    const session = aSession();

    for (const operation of [
      () => session.isActiveAt(now),
      () => session.isExpiredAt(now),
      () => session.revoke(now),
      () => session.rotate(ROTATED_HASH, now),
    ]) {
      assert.throws(operation, (error) =>
        assertSessionError(error, "InvalidSessionInstantError", /now/),
      );
    }
  }
});

test("a stored session is frozen and its instants cannot be moved from outside", () => {
  const session = aSession();

  assert.throws(() => {
    session.tokenHash = ROTATED_HASH;
  }, TypeError);
  assert.throws(() => {
    session.expiresAt = AFTER_CAP;
  }, TypeError);

  session.expiresAt.setTime(0);
  session.issuedAt.setTime(0);
  session.absoluteExpiresAt.setTime(0);
  assert.equal(session.expiresAt.getTime(), EXPIRES_AT.getTime());
  assert.equal(session.issuedAt.getTime(), ISSUED_AT.getTime());
  assert.equal(session.absoluteExpiresAt.getTime(), ABSOLUTE_EXPIRES_AT.getTime());
  assert.ok(session.isActiveAt(BEFORE_EXPIRY));

  session.revoke(BEFORE_EXPIRY).revokedAt.setTime(0);
  assert.ok(session.isActiveAt(BEFORE_EXPIRY));
});
