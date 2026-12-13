import assert from "node:assert/strict";
import test from "node:test";

import {
  IdentityChallenge,
  IdentityChallengeError,
  RESET_PASSWORD_TTL_MS,
  VERIFY_EMAIL_TTL_MS,
} from "../../dist/index.js";

const EXPIRES_AT = new Date("2027-03-01T12:00:00.000Z");
const BEFORE = new Date(EXPIRES_AT.getTime() - 1);
const AT = new Date(EXPIRES_AT.getTime());
const AFTER = new Date(EXPIRES_AT.getTime() + 1);
const HASH = "a".repeat(64);

function aChallenge(props = {}) {
  return new IdentityChallenge({
    tokenHash: HASH,
    purpose: "verify_email",
    expiresAt: EXPIRES_AT,
    ...props,
  });
}

function assertChallengeError(error, name, pattern) {
  assert.ok(error instanceof IdentityChallengeError, `${error} is not an IdentityChallengeError`);
  assert.equal(error.name, name);
  if (pattern) {
    assert.match(error.message, pattern);
  }
  return true;
}

test("the challenge lifetimes are fixed by the purpose", () => {
  // D31: verificar el correo tolera un dia; recuperar la contrasena, media hora.
  assert.equal(VERIFY_EMAIL_TTL_MS, 24 * 60 * 60 * 1000);
  assert.equal(RESET_PASSWORD_TTL_MS, 30 * 60 * 1000);
  assert.ok(RESET_PASSWORD_TTL_MS < VERIFY_EMAIL_TTL_MS);
});

test("a challenge stores its purpose, its hash and its expiry, and starts unconsumed", () => {
  const challenge = aChallenge();

  assert.equal(challenge.purpose, "verify_email");
  assert.equal(challenge.tokenHash, HASH);
  assert.equal(challenge.expiresAt.getTime(), EXPIRES_AT.getTime());
  assert.equal(challenge.consumedAt, undefined);
  assert.ok(!challenge.isConsumed);
  assert.ok(challenge.isConsumableAt(BEFORE));
});

test("both purposes can be rehydrated", () => {
  assert.equal(aChallenge({ purpose: "verify_email" }).purpose, "verify_email");
  assert.equal(aChallenge({ purpose: "reset_password" }).purpose, "reset_password");
});

test("a challenge is consumable until expiresAt and dead exactly at it", () => {
  const challenge = aChallenge();

  assert.ok(challenge.isConsumableAt(BEFORE));
  assert.ok(!challenge.isConsumableAt(AT));
  assert.ok(!challenge.isConsumableAt(AFTER));

  for (const now of [AT, AFTER]) {
    assert.throws(
      () => challenge.consume(now, "verify_email"),
      (error) => assertChallengeError(error, "ChallengeExpiredError", /expired/),
    );
  }

  assert.equal(challenge.consume(BEFORE, "verify_email").consumedAt.getTime(), BEFORE.getTime());
});

test("consuming returns a new single-use challenge and leaves the original untouched", () => {
  const challenge = aChallenge();
  const consumed = challenge.consume(BEFORE, "verify_email");

  assert.notEqual(consumed, challenge);
  assert.ok(consumed.isConsumed);
  assert.ok(!consumed.isConsumableAt(BEFORE));
  assert.equal(consumed.consumedAt.getTime(), BEFORE.getTime());
  assert.equal(consumed.purpose, "verify_email");
  assert.equal(consumed.tokenHash, HASH);
  assert.equal(consumed.expiresAt.getTime(), EXPIRES_AT.getTime());

  assert.ok(!challenge.isConsumed);
  assert.ok(challenge.isConsumableAt(BEFORE));
});

test("a second consume is refused even when the first one happened inside the window", () => {
  const consumed = aChallenge().consume(BEFORE, "verify_email");

  for (const now of [BEFORE, AFTER]) {
    assert.throws(
      () => consumed.consume(now, "verify_email"),
      (error) => assertChallengeError(error, "ChallengeAlreadyConsumedError", /consumed/),
    );
  }
});

test("a challenge presented for the wrong purpose is refused and stays usable", () => {
  const challenge = aChallenge({ purpose: "reset_password" });

  assert.throws(
    () => challenge.consume(BEFORE, "verify_email"),
    (error) => {
      assertChallengeError(error, "ChallengePurposeMismatchError", /reset_password/);
      assert.match(error.message, /verify_email/);
      return true;
    },
  );

  // El rechazo no consume nada: con el proposito correcto todavia sirve.
  assert.ok(!challenge.isConsumed);
  assert.equal(challenge.consume(BEFORE, "reset_password").consumedAt.getTime(), BEFORE.getTime());
});

test("the stored state is named before the clock: a consumed and overdue challenge reports the consumption", () => {
  const consumed = aChallenge().consume(BEFORE, "verify_email");

  assert.throws(
    () => consumed.consume(AFTER, "verify_email"),
    (error) => assertChallengeError(error, "ChallengeAlreadyConsumedError"),
  );
});

test("a purpose that is absent or unknown is rejected", () => {
  for (const purpose of [undefined, null, "verify", "", 7]) {
    assert.throws(
      () => aChallenge({ purpose }),
      (error) => assertChallengeError(error, "UnknownChallengePurposeError", /purpose/),
    );
  }

  assert.throws(
    () => aChallenge().consume(BEFORE, "verify"),
    (error) => assertChallengeError(error, "UnknownChallengePurposeError"),
  );
});

test("the token hash is required, bounded, whitespace free and stored trimmed", () => {
  assert.equal(aChallenge({ tokenHash: `  ${HASH}  ` }).tokenHash, HASH);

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
      () => aChallenge({ tokenHash }),
      (error) => assertChallengeError(error, "InvalidChallengeTokenHashError", /token hash/),
    );
  }
});

test("an error never repeats the stored hash", () => {
  const secret = "s3cr3t-token";

  assert.throws(
    () => aChallenge({ tokenHash: secret }),
    (error) => {
      assertChallengeError(error, "InvalidChallengeTokenHashError");
      assert.ok(!error.message.includes(secret));
      return true;
    },
  );
});

test("expiresAt is required and must be a real date, and so must be every now", () => {
  for (const expiresAt of [undefined, null, "2027-03-01T12:00:00.000Z", 0, new Date(Number.NaN)]) {
    assert.throws(
      () => aChallenge({ expiresAt }),
      (error) => assertChallengeError(error, "InvalidChallengeInstantError", /expiresAt/),
    );
  }

  for (const now of [undefined, null, "2027-03-01T12:00:00.000Z", 0, new Date(Number.NaN)]) {
    const challenge = aChallenge();

    for (const operation of [
      () => challenge.isConsumableAt(now),
      () => challenge.consume(now, "verify_email"),
    ]) {
      assert.throws(operation, (error) =>
        assertChallengeError(error, "InvalidChallengeInstantError", /now/),
      );
    }
  }
});

test("an absent consumedAt leaves the challenge usable, a present but invalid one is rejected", () => {
  const absent = aChallenge();

  assert.equal(absent.consumedAt, undefined);
  assert.ok(!absent.isConsumed);
  assert.ok(absent.isConsumableAt(BEFORE));

  for (const consumedAt of [null, "2027-02-01T00:00:00.000Z", 0, new Date(Number.NaN)]) {
    assert.throws(
      () => aChallenge({ consumedAt }),
      (error) => assertChallengeError(error, "InvalidChallengeInstantError", /consumedAt/),
    );
  }

  const rehydrated = aChallenge({ consumedAt: BEFORE });

  assert.ok(rehydrated.isConsumed);
  assert.ok(!rehydrated.isConsumableAt(BEFORE));
  assert.equal(rehydrated.consumedAt.getTime(), BEFORE.getTime());
});

test("a stored challenge is frozen and its instants cannot be moved from outside", () => {
  const challenge = aChallenge();

  assert.throws(() => {
    challenge.purpose = "reset_password";
  }, TypeError);
  assert.throws(() => {
    challenge.tokenHash = "b".repeat(64);
  }, TypeError);

  challenge.expiresAt.setTime(0);
  assert.equal(challenge.expiresAt.getTime(), EXPIRES_AT.getTime());
  assert.ok(challenge.isConsumableAt(BEFORE));

  const consumed = challenge.consume(BEFORE, "verify_email");
  consumed.consumedAt.setTime(0);
  assert.equal(consumed.consumedAt.getTime(), BEFORE.getTime());
});
