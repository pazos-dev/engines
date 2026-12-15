import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { ChangePassword, IdentityChallenge, VerifyEmail } from "@pazos-dev/identity-core";

import { adapterOf } from "./helpers/adapter.mjs";
import { integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  T0,
  at,
  deferred,
  fixedClock,
  seedCompany,
  seedCredential,
  seedUser,
  sessionOf,
  userIdOf,
} from "./helpers/identity.mjs";

const OLD_PASSWORD = "correct horse battery staple";
const NEW_PASSWORD = "a new strong passphrase";

function hasherFor() {
  const encode = (password) =>
    `scrypt$N=32768,r=8,p=1$${createHash("sha256").update(password).digest("hex")}`;

  return {
    algorithm: "scrypt",
    encode,
    hash: async (password) => encode(password),
    verify: async (password, storedHash) => storedHash === encode(password),
    needsRehash: () => false,
  };
}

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

function wrapChallenges(repository, overrides = {}) {
  return {
    findByTokenHash: (tokenHash, purpose) => repository.findByTokenHash(tokenHash, purpose),
    insert: (record) => repository.insert(record),
    consumeOnce: (tokenHash, purpose, now) => repository.consumeOnce(tokenHash, purpose, now),
    deleteByUserAndPurpose: (userId, purpose) => repository.deleteByUserAndPurpose(userId, purpose),
    ...overrides,
  };
}

function wrapUsers(repository, overrides = {}) {
  return {
    findByEmail: (email) => repository.findByEmail(email),
    findById: (userId) => repository.findById(userId),
    insert: (user) => repository.insert(user),
    update: (user) => repository.update(user),
    ...overrides,
  };
}

function gateOf(count) {
  let arrivals = 0;
  const gate = deferred();

  return async () => {
    arrivals += 1;

    if (arrivals >= count) {
      gate.resolve();
    } else {
      await gate.promise;
    }
  };
}

integrationTest("ChangePassword commits the new hash and revokes every session", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const adapter = adapterOf(pool);
    const company = await seedCompany(pool);
    const user = await seedUser(pool, { companyId: company.id });
    const hasher = hasherFor();
    const tokenHash = "sha256:" + "a".repeat(64);

    await seedCredential(pool, {
      userId: user.id,
      passwordHash: hasher.encode(OLD_PASSWORD),
    });
    const session = sessionOf({
      userId: user.id,
      companyId: company.id,
      tokenHash,
    });

    await adapter.sessions.insert(session);

    const result = await ChangePassword.execute(
      adapter.userWork,
      adapter.users,
      adapter.credentials,
      adapter.sessions,
      hasher,
      fixedClock(at(1000)),
      {
        userId: user.id,
        currentPassword: OLD_PASSWORD,
        newPassword: NEW_PASSWORD,
      },
    );

    assert.equal(result.revokedSessions, 1);
    assert.equal(
      (await adapter.credentials.findByUserId(userIdOf(user.id)))?.passwordHash,
      hasher.encode(NEW_PASSWORD),
    );

    const { rows } = await pool.query("select revoked_at from session where id = $1", [
      session.id.value,
    ]);

    assert.equal(rows[0].revoked_at.getTime(), at(1000).getTime());
    assert.deepEqual(await adapter.sessions.listActiveByUser(userIdOf(user.id), at(2000)), []);
  });
});

integrationTest("ChangePassword rolls back the hash and the revocation on failure", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const adapter = adapterOf(pool);
    const company = await seedCompany(pool);
    const user = await seedUser(pool, { companyId: company.id });
    const hasher = hasherFor();
    const oldHash = hasher.encode(OLD_PASSWORD);
    const session = sessionOf({
      userId: user.id,
      companyId: company.id,
      tokenHash: "sha256:" + "b".repeat(64),
    });

    await seedCredential(pool, { userId: user.id, passwordHash: oldHash });
    await adapter.sessions.insert(session);

    const failingSessions = wrapSessions(adapter.sessions, {
      async revoke(sessionId, now) {
        await adapter.sessions.revoke(sessionId, now);
        throw new Error("revoke failed after writing");
      },
    });

    await assert.rejects(
      () =>
        ChangePassword.execute(
          adapter.userWork,
          adapter.users,
          adapter.credentials,
          failingSessions,
          hasher,
          fixedClock(at(1000)),
          {
            userId: user.id,
            currentPassword: OLD_PASSWORD,
            newPassword: NEW_PASSWORD,
          },
        ),
      /revoke failed after writing/,
    );

    assert.equal(
      (await adapter.credentials.findByUserId(userIdOf(user.id)))?.passwordHash,
      oldHash,
      "el hash nuevo no quedo a medias",
    );

    const { rows } = await pool.query("select revoked_at from session where id = $1", [
      session.id.value,
    ]);

    assert.equal(rows[0].revoked_at, null, "la revocacion escrita se revirtio con el hash");
    assert.equal((await adapter.sessions.listActiveByUser(userIdOf(user.id), at(2000))).length, 1);
  });
});

integrationTest("VerifyEmail consumes the challenge once under concurrent requests", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const adapter = adapterOf(pool);
    const user = await seedUser(pool, {
      email: "verify@example.com",
      emailVerifiedAt: null,
    });
    const token = "verify-token-concurrent";
    const tokenHash = await adapter.tokens.hash(token);

    await adapter.challenges.insert({
      userId: userIdOf(user.id),
      challenge: new IdentityChallenge({
        tokenHash,
        purpose: "verify_email",
        expiresAt: at(60 * 60 * 1000),
      }),
    });

    const wait = gateOf(2);
    const gatedChallenges = wrapChallenges(adapter.challenges, {
      async findByTokenHash(hash, purpose) {
        const found = await adapter.challenges.findByTokenHash(hash, purpose);
        await wait();
        return found;
      },
    });
    const run = () =>
      VerifyEmail.execute(
        adapter.userWork,
        adapter.users,
        gatedChallenges,
        adapter.tokens,
        fixedClock(T0),
        { token },
      );

    const results = await Promise.allSettled([run(), run()]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");

    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.name, "UnknownChallengeError");

    const { rows } = await pool.query('select email_verified_at from "user" where id = $1', [
      user.id,
    ]);

    assert.equal(rows[0].email_verified_at.getTime(), T0.getTime());
    const stored = await adapter.challenges.findByTokenHash(tokenHash, "verify_email");

    assert.equal(stored?.challenge.consumedAt?.getTime(), T0.getTime());
  });
});

integrationTest("VerifyEmail rolls back the claim when the user update fails", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const adapter = adapterOf(pool);
    const user = await seedUser(pool, {
      email: "verify-rollback@example.com",
      emailVerifiedAt: null,
    });
    const token = "verify-token-rollback";
    const tokenHash = await adapter.tokens.hash(token);

    await adapter.challenges.insert({
      userId: userIdOf(user.id),
      challenge: new IdentityChallenge({
        tokenHash,
        purpose: "verify_email",
        expiresAt: at(60 * 60 * 1000),
      }),
    });

    const failingUsers = wrapUsers(adapter.users, {
      async update() {
        throw new Error("user update failed");
      },
    });

    await assert.rejects(
      () =>
        VerifyEmail.execute(
          adapter.userWork,
          failingUsers,
          adapter.challenges,
          adapter.tokens,
          fixedClock(T0),
          { token },
        ),
      /user update failed/,
    );

    const stored = await adapter.challenges.findByTokenHash(tokenHash, "verify_email");
    const { rows } = await pool.query('select email_verified_at from "user" where id = $1', [
      user.id,
    ]);

    assert.equal(stored?.challenge.isConsumed, false, "el desafio sigue aprovechable");
    assert.equal(rows[0].email_verified_at, null);
  });
});
