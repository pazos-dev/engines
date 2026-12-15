import assert from "node:assert/strict";
import test from "node:test";

import {
  CredentialError,
  DEFAULT_LOCKOUT_POLICY,
  LOCKOUT_MAX_BACKOFF_EXPONENT,
  LockoutRules,
} from "../../dist/index.js";

const NOW = new Date("2027-03-01T12:00:00.000Z");
const MINUTE = 60 * 1000;

// D34/A5: la politica la aporta el host y el dominio solo aplica la formula. El reloj tambien lo
// aporta el llamador, asi que ninguna prueba duerme (L11).

const policy = (overrides = {}) => ({ ...DEFAULT_LOCKOUT_POLICY, ...overrides });

const state = (failedAttempts, lockedUntil) =>
  lockedUntil === undefined ? { failedAttempts } : { failedAttempts, lockedUntil };

const at = (offsetMs) => new Date(NOW.getTime() + offsetMs);

function assertPolicyError(error, pattern) {
  assert.ok(error instanceof CredentialError, `${error} is not a CredentialError`);
  assert.equal(error.name, "InvalidLockoutPolicyError");
  assert.match(error.message, pattern);
  return true;
}

test("the documented default policy is five attempts with a minute of delay capped at an hour", () => {
  assert.deepEqual(
    { ...DEFAULT_LOCKOUT_POLICY },
    { maxFailedAttempts: 5, baseDelayMs: MINUTE, maxDelayMs: 60 * MINUTE },
  );
  assert.ok(Object.isFrozen(DEFAULT_LOCKOUT_POLICY));
  assert.throws(() => {
    DEFAULT_LOCKOUT_POLICY.maxFailedAttempts = 1;
  }, TypeError);
});

test("the backoff never grows past the cap and the exponent is bounded", () => {
  const p = policy();

  assert.equal(LockoutRules.delayMsFor(p, 5), MINUTE);
  assert.equal(LockoutRules.delayMsFor(p, 6), 2 * MINUTE);
  assert.equal(LockoutRules.delayMsFor(p, 7), 4 * MINUTE);
  // 60 s * 2^6 = 3840 s > 3600 s: el tope gana.
  assert.equal(LockoutRules.delayMsFor(p, 11), 60 * MINUTE);
  assert.equal(LockoutRules.delayMsFor(p, 12), 60 * MINUTE);
  assert.equal(LockoutRules.delayMsFor(p, 10 ** 9), 60 * MINUTE);
  assert.ok(LOCKOUT_MAX_BACKOFF_EXPONENT > 0);
});

test("a failure below the threshold counts without locking the credential", () => {
  const p = policy();

  for (const attempts of [0, 1, 2, 3]) {
    const next = LockoutRules.nextState(p, state(attempts), NOW);

    assert.equal(next.failedAttempts, attempts + 1);
    assert.equal(next.lockedUntil, undefined, `attempt ${attempts + 1} does not lock yet`);
  }
});

test("the failure that reaches the threshold locks for the base delay", () => {
  const next = LockoutRules.nextState(policy(), state(4), NOW);

  assert.equal(next.failedAttempts, 5);
  assert.equal(next.lockedUntil.getTime(), at(MINUTE).getTime());
});

test("a failure while the lock is still running counts but does not extend the lock", () => {
  const lockedUntil = at(MINUTE);
  const next = LockoutRules.nextState(policy(), state(5, lockedUntil), at(1000));

  assert.equal(next.failedAttempts, 6);
  assert.equal(next.lockedUntil.getTime(), lockedUntil.getTime());
});

test("the backoff grows from one lock period to the next", () => {
  const p = policy();
  const sequence = [
    [4, NOW, MINUTE],
    [5, at(MINUTE), 2 * MINUTE],
    [6, at(3 * MINUTE), 4 * MINUTE],
    [11, at(7 * MINUTE), 60 * MINUTE],
  ];

  for (const [attempts, now, expected] of sequence) {
    const next = LockoutRules.nextState(p, state(attempts, now), now);

    assert.equal(next.failedAttempts, attempts + 1);
    assert.equal(
      next.lockedUntil.getTime(),
      now.getTime() + expected,
      `${attempts + 1} failures lock for ${expected} ms`,
    );
  }
});

test("a lock that expired is recomputed: it never freezes the credential", () => {
  const expired = at(-1);
  const next = LockoutRules.nextState(policy(), state(6, expired), NOW);

  assert.equal(next.failedAttempts, 7);
  assert.equal(next.lockedUntil.getTime(), at(4 * MINUTE).getTime());
});

test("a lock that expires exactly now is over: the boundary is exclusive", () => {
  assert.equal(LockoutRules.isLockedAt(state(5, NOW), NOW), false);
  assert.equal(LockoutRules.isLockedAt(state(5, at(1)), NOW), true);
  assert.equal(LockoutRules.isLockedAt(state(5), NOW), false);
});

test("a policy the host cannot mean is rejected by name", () => {
  for (const maxFailedAttempts of [0, -1, 1.5, "5", null, undefined]) {
    assert.throws(
      () => LockoutRules.assertValid(policy({ maxFailedAttempts })),
      (error) => assertPolicyError(error, /maxFailedAttempts/),
    );
  }

  for (const baseDelayMs of [0, -1000, 1.5, "60000", null]) {
    assert.throws(
      () => LockoutRules.assertValid(policy({ baseDelayMs })),
      (error) => assertPolicyError(error, /baseDelayMs/),
    );
  }

  for (const maxDelayMs of [0, -1, 1.5, null]) {
    assert.throws(
      () => LockoutRules.assertValid(policy({ maxDelayMs })),
      (error) => assertPolicyError(error, /maxDelayMs/),
    );
  }

  assert.throws(
    () => LockoutRules.assertValid(policy({ baseDelayMs: 2 * MINUTE, maxDelayMs: MINUTE })),
    (error) => assertPolicyError(error, /maxDelayMs/),
  );

  for (const broken of [undefined, null, "policy", 7]) {
    assert.throws(
      () => LockoutRules.assertValid(broken),
      (error) => assertPolicyError(error, /lockout policy/),
    );
  }
});

test("a policy the host can mean is accepted as it came", () => {
  for (const p of [
    policy(),
    policy({ maxFailedAttempts: 1 }),
    policy({ maxFailedAttempts: 100, baseDelayMs: 1, maxDelayMs: 1 }),
    policy({ baseDelayMs: 2 * MINUTE, maxDelayMs: 2 * MINUTE }),
  ]) {
    assert.doesNotThrow(() => LockoutRules.assertValid(p));
  }
});

test("nextState refuses an instant that is not a date instead of locking for NaN", () => {
  for (const now of [undefined, null, "2027-03-01T12:00:00.000Z", 0, new Date(Number.NaN)]) {
    assert.throws(
      () => LockoutRules.nextState(policy(), state(4), now),
      (error) => {
        assert.ok(error instanceof CredentialError);
        assert.equal(error.name, "InvalidCredentialInstantError");
        assert.match(error.message, /now/);
        return true;
      },
    );
  }
});
