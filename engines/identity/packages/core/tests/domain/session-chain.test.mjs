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

// S16: la emision de una sesion y su cadena. Los dos plazos los deriva el agregado; el llamador ya
// no los pasa a mano, y el unico que se saltea el tope es la fila guardada que entra por `rehydrate`.

const ISSUED_AT = new Date("2027-03-01T00:00:00.000Z");
const EXPIRES_AT = new Date(ISSUED_AT.getTime() + SESSION_TTL_MS);
const ABSOLUTE_EXPIRES_AT = new Date(ISSUED_AT.getTime() + SESSION_MAX_LIFETIME_MS);
const BEFORE_EXPIRY = new Date(EXPIRES_AT.getTime() - 1);
const AFTER_EXPIRY = new Date(EXPIRES_AT.getTime() + 1);
const AFTER_CAP = new Date(ABSOLUTE_EXPIRES_AT.getTime() + 1);
const ONE_HOUR_MS = 60 * 60 * 1000;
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

function assertSessionError(error, name, pattern) {
  assert.ok(error instanceof SessionError, `${error} is not a SessionError`);
  assert.equal(error.name, name);
  if (pattern) {
    assert.match(error.message, pattern);
  }
  return true;
}

test("the aggregate refuses to emit a chain longer than the maximum lifetime", () => {
  // S16: el tope deja de ser disciplina del llamador. Rehidratar es la unica excepcion (fila
  // guardada), y tiene su propia prueba mas abajo.
  const overCap = new Date(ISSUED_AT.getTime() + SESSION_MAX_LIFETIME_MS + 1);

  assert.throws(
    () => new Session(sessionProps({ absoluteExpiresAt: overCap })),
    (error) => assertSessionError(error, "SessionLifetimeExceededError", /maximum lifetime/),
  );

  // Pin: exactamente el tope se acepta, que es lo que emite `Session.open`.
  assert.equal(
    new Session(sessionProps()).absoluteExpiresAt.getTime(),
    ABSOLUTE_EXPIRES_AT.getTime(),
  );
});

test("opening a session derives both deadlines from the constants", () => {
  const session = Session.open({
    id: new SessionId("s-1"),
    userId: new UserId("u-1"),
    companyId: new CompanyId("c-1"),
    tokenHash: HASH,
    now: ISSUED_AT,
  });

  assert.equal(session.issuedAt.getTime(), ISSUED_AT.getTime());
  assert.equal(session.expiresAt.getTime(), ISSUED_AT.getTime() + SESSION_TTL_MS);
  assert.equal(session.absoluteExpiresAt.getTime(), ISSUED_AT.getTime() + SESSION_MAX_LIFETIME_MS);
  assert.equal(session.tokenHash, HASH);
  assert.equal(session.revokedAt, undefined);
  assert.ok(session.isActiveAt(ISSUED_AT));
  assert.ok(!session.isActiveAt(EXPIRES_AT));

  for (const now of [undefined, null, "2027-03-01T00:00:00.000Z", 0, new Date(Number.NaN)]) {
    assert.throws(
      () => Session.open({ now }),
      (error) => assertSessionError(error, "InvalidSessionInstantError", /now/),
    );
  }
});

test("reopening a chain rotates the window and keeps the cap of its first issuance", () => {
  // S16: `reopenChain` reusa la rotacion, asi que el tope que sobrevive es el de la cadena y no
  // `now + 7 dias`.
  const now = new Date(ISSUED_AT.getTime() + ONE_HOUR_MS);
  const reopened = Session.reopenChain(sessionProps({ tokenHash: ROTATED_HASH }), now);

  assert.equal(reopened.id.value, "s-1");
  assert.equal(reopened.userId.value, "u-1");
  assert.equal(reopened.companyId.value, "c-1");
  assert.equal(reopened.tokenHash, ROTATED_HASH);
  assert.equal(reopened.issuedAt.getTime(), now.getTime());
  assert.equal(reopened.expiresAt.getTime(), now.getTime() + SESSION_TTL_MS);
  assert.equal(reopened.absoluteExpiresAt.getTime(), ABSOLUTE_EXPIRES_AT.getTime());
  assert.equal(reopened.revokedAt, undefined);
  assert.ok(reopened.isActiveAt(now));
});

test("nothing reopens a revoked chain nor one that already spent its window", () => {
  assert.throws(
    () => Session.reopenChain(sessionProps({ revokedAt: BEFORE_EXPIRY }), BEFORE_EXPIRY),
    (error) => assertSessionError(error, "SessionAlreadyRevokedError"),
  );

  for (const now of [EXPIRES_AT, AFTER_EXPIRY, ABSOLUTE_EXPIRES_AT, AFTER_CAP]) {
    assert.throws(
      () => Session.reopenChain(sessionProps(), now),
      (error) => assertSessionError(error, "SessionExpiredError"),
    );
  }
});

test("a row stored before the cap rule still loads, revokes and rotates through rehydrate", () => {
  // S16: la vida maxima es una regla de emision, no de lectura. Una fila vieja tiene que poder
  // cargarse y operarse; el tope igual gana en `isActiveAt`.
  const legacy = Session.rehydrate(
    sessionProps({ absoluteExpiresAt: new Date(ISSUED_AT.getTime() + 30 * 24 * ONE_HOUR_MS) }),
  );

  assert.equal(legacy.absoluteExpiresAt.getTime(), ISSUED_AT.getTime() + 30 * 24 * ONE_HOUR_MS);
  assert.ok(legacy.isActiveAt(BEFORE_EXPIRY));
  assert.ok(!legacy.isActiveAt(EXPIRES_AT));

  const revoked = legacy.revoke(BEFORE_EXPIRY);
  assert.ok(revoked.isRevoked);

  const rotated = legacy.rotate(ROTATED_HASH, BEFORE_EXPIRY);
  assert.equal(rotated.absoluteExpiresAt.getTime(), legacy.absoluteExpiresAt.getTime());

  // Pin: la rehidratacion saltea solo el tope; el resto de las validaciones sigue igual.
  for (const props of [{ expiresAt: ISSUED_AT }, { tokenHash: "  " }, { issuedAt: "ayer" }]) {
    assert.throws(() => Session.rehydrate(sessionProps(props)), SessionError);
  }
});
