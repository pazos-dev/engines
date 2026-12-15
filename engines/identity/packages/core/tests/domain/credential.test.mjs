import assert from "node:assert/strict";
import test from "node:test";

import { Credential, CredentialError, SCRYPT_PARAMETERS, UserId } from "../../dist/index.js";

const UPDATED_AT = new Date("2027-03-01T12:00:00.000Z");
const LATER = new Date(UPDATED_AT.getTime() + 60 * 60 * 1000);
const HASH = "a".repeat(64);
const ARGON_HASH = "b".repeat(86);

function aCredential(props = {}) {
  return new Credential({
    userId: new UserId("u-1"),
    passwordHash: HASH,
    updatedAt: UPDATED_AT,
    ...props,
  });
}

function assertCredentialError(error, name, pattern) {
  assert.ok(error instanceof CredentialError, `${error} is not a CredentialError`);
  assert.equal(error.name, name);
  if (pattern) {
    assert.match(error.message, pattern);
  }
  return true;
}

test("the scrypt parameters are frozen and fixed by the measured cost", () => {
  // D13/S8: el costo se midio antes de fijarlo (232 ms y 32 MB por hash). Es una decision de
  // seguridad, no una regresion que haya que bajar.
  assert.deepEqual({ ...SCRYPT_PARAMETERS }, { N: 32768, r: 8, p: 1, keyLength: 64 });
  assert.ok(Object.isFrozen(SCRYPT_PARAMETERS));
  assert.throws(() => {
    SCRYPT_PARAMETERS.N = 1024;
  }, TypeError);
});

test("a credential stores the user, the hash, the algorithm and when it was last updated", () => {
  const userId = new UserId("u-1");
  const credential = aCredential({ userId });

  assert.equal(credential.userId, userId);
  assert.equal(credential.userId.value, "u-1");
  assert.equal(credential.passwordHash, HASH);
  assert.equal(credential.algorithm, "scrypt");
  assert.equal(credential.updatedAt.getTime(), UPDATED_AT.getTime());
  assert.ok(credential.isScrypt);
});

test("only an absent algorithm takes the scrypt default: a present but invalid one, null included, is rejected", () => {
  assert.equal(aCredential().algorithm, "scrypt");
  assert.equal(aCredential({ algorithm: "argon2id" }).algorithm, "argon2id");
  assert.ok(!aCredential({ algorithm: "argon2id" }).isScrypt);

  for (const algorithm of ["bcrypt", "SCRYPT", "", null, 7, {}]) {
    assert.throws(
      () => aCredential({ algorithm }),
      (error) => assertCredentialError(error, "UnknownCredentialAlgorithmError", /algorithm/),
    );
  }
});

test("the password hash is required, bounded, whitespace free and stored trimmed", () => {
  assert.equal(aCredential({ passwordHash: `  ${HASH}  ` }).passwordHash, HASH);

  for (const passwordHash of [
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
      () => aCredential({ passwordHash }),
      (error) =>
        assertCredentialError(error, "InvalidCredentialPasswordHashError", /password hash/),
    );
  }
});

test("an error never repeats the stored hash", () => {
  const secret = "s3cr3t-token";

  assert.throws(
    () => aCredential({ passwordHash: secret }),
    (error) => {
      assertCredentialError(error, "InvalidCredentialPasswordHashError");
      assert.ok(!error.message.includes(secret));
      return true;
    },
  );
});

test("updatedAt is required and must be a real date", () => {
  for (const updatedAt of [undefined, null, "2027-03-01T12:00:00.000Z", 0, new Date(Number.NaN)]) {
    assert.throws(
      () => aCredential({ updatedAt }),
      (error) => assertCredentialError(error, "InvalidCredentialInstantError", /updatedAt/),
    );
  }
});

test("rehashing on login returns a new credential and leaves the original untouched", () => {
  // D38: la migracion perezosa es re-hashear al entrar, sobre la misma credencial del usuario.
  const credential = aCredential();
  const rehashed = credential.withHash("argon2id", ARGON_HASH, LATER);

  assert.notEqual(rehashed, credential);
  assert.equal(rehashed.algorithm, "argon2id");
  assert.equal(rehashed.passwordHash, ARGON_HASH);
  assert.equal(rehashed.updatedAt.getTime(), LATER.getTime());
  assert.ok(rehashed.userId.equals(credential.userId));

  assert.equal(credential.algorithm, "scrypt");
  assert.equal(credential.passwordHash, HASH);
  assert.equal(credential.updatedAt.getTime(), UPDATED_AT.getTime());
});

test("rehashing validates what it stores exactly like the constructor does", () => {
  const credential = aCredential();

  for (const algorithm of ["bcrypt", "", null]) {
    assert.throws(
      () => credential.withHash(algorithm, ARGON_HASH, LATER),
      (error) => assertCredentialError(error, "UnknownCredentialAlgorithmError"),
    );
  }

  for (const now of [undefined, null, "2027-03-01T12:00:00.000Z", new Date(Number.NaN)]) {
    assert.throws(
      () => credential.withHash("argon2id", ARGON_HASH, now),
      (error) => assertCredentialError(error, "InvalidCredentialInstantError", /updatedAt/),
    );
  }

  assert.throws(
    () => credential.withHash("argon2id", "short", LATER),
    (error) => assertCredentialError(error, "InvalidCredentialPasswordHashError"),
  );
});

test("needsRehash compares the stored algorithm with the one the hasher now produces", () => {
  const scrypt = aCredential();
  const argon = aCredential({ algorithm: "argon2id", passwordHash: ARGON_HASH });

  assert.ok(!scrypt.needsRehash("scrypt"));
  assert.ok(scrypt.needsRehash("argon2id"));
  assert.ok(!argon.needsRehash("argon2id"));
  assert.ok(argon.needsRehash("scrypt"));
});

test("needsRehash refuses an algorithm it does not know instead of answering", () => {
  for (const algorithm of ["bcrypt", "", null, undefined, 7]) {
    assert.throws(
      () => aCredential().needsRehash(algorithm),
      (error) => assertCredentialError(error, "UnknownCredentialAlgorithmError"),
    );
  }
});

test("a stored credential is frozen and its updatedAt cannot be moved from outside", () => {
  const credential = aCredential();

  assert.throws(() => {
    credential.passwordHash = "c".repeat(64);
  }, TypeError);
  assert.throws(() => {
    credential.algorithm = "argon2id";
  }, TypeError);

  // El instante devuelto es una copia: tocarlo no mueve el guardado.
  credential.updatedAt.setTime(0);
  assert.equal(credential.updatedAt.getTime(), UPDATED_AT.getTime());
});

test("a credential without lockout state starts at zero attempts and unlocked", () => {
  const credential = aCredential();

  assert.equal(credential.failedAttempts, 0);
  assert.equal(credential.lockedUntil, undefined);
  assert.equal(credential.hasLockoutState, false);
  assert.equal(credential.isLockedAt(UPDATED_AT), false);
});

test("the lockout state of D34 is stored, validated and handed out as a copy", () => {
  const credential = aCredential({ failedAttempts: 3, lockedUntil: LATER });

  assert.equal(credential.failedAttempts, 3);
  assert.equal(credential.lockedUntil.getTime(), LATER.getTime());
  assert.equal(credential.hasLockoutState, true);
  assert.equal(credential.isLockedAt(UPDATED_AT), true);

  // El instante devuelto es una copia: tocarlo no mueve el guardado.
  credential.lockedUntil.setTime(0);
  assert.equal(credential.lockedUntil.getTime(), LATER.getTime());

  // El borde es exclusivo, igual que la regla: llegado el instante, el bloqueo termino.
  assert.equal(credential.isLockedAt(LATER), false);
  assert.equal(credential.isLockedAt(new Date(LATER.getTime() + 1)), false);
  assert.equal(credential.isLockedAt(new Date(LATER.getTime() - 1)), true);
});

test("the failed attempts must be a non-negative integer", () => {
  for (const failedAttempts of [-1, 1.5, "3", null, true]) {
    assert.throws(
      () => aCredential({ failedAttempts }),
      (error) => assertCredentialError(error, "InvalidCredentialFailedAttemptsError", /attempts/),
    );
  }
});

test("a stored lockedUntil must be a real date", () => {
  for (const lockedUntil of ["2027-03-01T13:00:00.000Z", 0, new Date(Number.NaN)]) {
    assert.throws(
      () => aCredential({ lockedUntil }),
      (error) => assertCredentialError(error, "InvalidCredentialInstantError", /lockedUntil/),
    );
  }
});

test("isLockedAt refuses an instant that is not a date instead of answering", () => {
  for (const now of [undefined, null, "2027-03-01T12:00:00.000Z", 0, new Date(Number.NaN)]) {
    assert.throws(
      () => aCredential().isLockedAt(now),
      (error) => assertCredentialError(error, "InvalidCredentialInstantError", /now/),
    );
  }
});

test("rehashing a stale hash keeps the lockout state it did not touch", () => {
  // D34: rehashear es D38, y reiniciar el contador de fuerza bruta es otra decision. Si `withHash`
  // lo borrara, un login exitoso reiniciaria por la puerta de atras.
  const credential = aCredential({ failedAttempts: 7, lockedUntil: LATER });
  const rehashed = credential.withHash("argon2id", ARGON_HASH, LATER);

  assert.equal(rehashed.failedAttempts, 7);
  assert.equal(rehashed.lockedUntil.getTime(), LATER.getTime());
});

test("withLockoutState moves only the counter and is validated by the constructor", () => {
  const credential = aCredential();
  const locked = credential.withLockoutState({ failedAttempts: 5, lockedUntil: LATER });

  assert.notEqual(locked, credential);
  assert.equal(locked.failedAttempts, 5);
  assert.equal(locked.lockedUntil.getTime(), LATER.getTime());
  assert.equal(locked.passwordHash, HASH);
  assert.equal(locked.updatedAt.getTime(), UPDATED_AT.getTime());
  assert.equal(credential.failedAttempts, 0);

  const cleared = locked.withLockoutState({ failedAttempts: 0 });

  assert.equal(cleared.failedAttempts, 0);
  assert.equal(cleared.lockedUntil, undefined);
  assert.equal(locked.failedAttempts, 5);

  assert.throws(
    () => credential.withLockoutState({ failedAttempts: -1 }),
    (error) => assertCredentialError(error, "InvalidCredentialFailedAttemptsError"),
  );
});
