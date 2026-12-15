import assert from "node:assert/strict";

import { Credential, Email, IdentityChallenge, User, UserId } from "@pazos-dev/identity-core";

import {
  PgCredentialRepository,
  PgDatabase,
  PgIdentityChallengeRepository,
  PgUserRepository,
} from "../dist/index.js";
import { PG_ERROR, expectCode, integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import { PASSWORD_HASH, T0, at, seedUser, userIdOf, uuid } from "./helpers/identity.mjs";

const OTHER_HASH = `scrypt$N=16384,r=8,p=1$${"b".repeat(64)}`;

integrationTest("a user round-trips through insert, findByEmail and findById", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const users = new PgUserRepository(new PgDatabase(pool));
    const user = new User({ id: new UserId(uuid()), email: new Email("Ana@Example.COM") });

    assert.deepEqual(await users.insert(user), { status: "inserted" });
    assert.equal(user.email.value, "ana@example.com", "el Email del dominio ya viene normalizado");

    const byEmail = await users.findByEmail(new Email("ANA@example.com"));
    const byId = await users.findById(user.id);

    assert.equal(
      byEmail?.id.value,
      user.id.value,
      "D35: la busqueda es sobre la forma normalizada",
    );
    assert.equal(byId?.status, "active");
    assert.equal(byId?.isEmailVerified, false);
  });
});

integrationTest(
  "inserting a taken email reports the stored user instead of duplicating it",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const users = new PgUserRepository(new PgDatabase(pool));
      const first = new User({ id: new UserId(uuid()), email: new Email("ana@example.com") });

      await users.insert(first);

      const insertion = await users.insert(
        new User({ id: new UserId(uuid()), email: new Email("ANA@example.com") }),
      );

      assert.equal(insertion.status, "emailTaken");
      assert.equal(insertion.user.id.value, first.id.value);
      assert.equal(await countRowsOf(pool), 1, "el unico de D35 decide, no la pre-consulta");
    });
  },
);

integrationTest("update replaces a stored user and refuses an id that is not there", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const users = new PgUserRepository(new PgDatabase(pool));
    const stored = await seedUser(pool, { email: "ana@example.com", emailVerifiedAt: null });
    const user = await users.findById(userIdOf(stored.id));

    assert.ok(user !== null);

    await users.update(user.verifyEmail(at(1000)));

    const verified = await users.findById(userIdOf(stored.id));

    assert.equal(verified?.isEmailVerified, true);
    assert.equal(verified?.emailVerifiedAt?.getTime(), at(1000).getTime());

    await users.update(verified.suspend());

    assert.equal((await users.findById(userIdOf(stored.id)))?.status, "suspended");

    await assert.rejects(
      () =>
        users.update(new User({ id: new UserId(uuid()), email: new Email("ghost@example.com") })),
      (error) => {
        assert.equal(error.code, "RECORD_VANISHED");
        return true;
      },
      "un update por id no crea usuarios",
    );
  });
});

integrationTest("a credential is saved once per user and replaced in place", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const credentials = new PgCredentialRepository(new PgDatabase(pool));
    const stored = await seedUser(pool);
    const userId = userIdOf(stored.id);

    assert.equal(await credentials.findByUserId(userId), null);

    await credentials.save(
      new Credential({ userId, passwordHash: PASSWORD_HASH, algorithm: "scrypt", updatedAt: T0 }),
    );

    const first = await credentials.findByUserId(userId);

    assert.equal(first?.passwordHash, PASSWORD_HASH);
    assert.equal(first?.algorithm, "scrypt");
    assert.equal(first?.updatedAt.getTime(), T0.getTime());

    await credentials.save(first.withHash("argon2id", OTHER_HASH, at(60_000)));

    const replaced = await credentials.findByUserId(userId);

    assert.equal(replaced?.passwordHash, OTHER_HASH);
    assert.equal(replaced?.algorithm, "argon2id");
    assert.equal(await countRowsOf(pool, "credential"), 1, "una sola credencial por usuario (S8)");
  });
});

integrationTest("saving a credential does not reset the lockout counters of D34", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const credentials = new PgCredentialRepository(new PgDatabase(pool));
    const stored = await seedUser(pool);

    await credentials.save(
      new Credential({
        userId: userIdOf(stored.id),
        passwordHash: PASSWORD_HASH,
        algorithm: "scrypt",
        updatedAt: T0,
      }),
    );
    await pool.query("update credential set failed_attempts = 3 where user_id = $1", [stored.id]);

    await credentials.save(
      new Credential({
        userId: userIdOf(stored.id),
        passwordHash: OTHER_HASH,
        algorithm: "scrypt",
        updatedAt: at(60_000),
      }),
    );

    const { rows } = await pool.query("select failed_attempts from credential where user_id = $1", [
      stored.id,
    ]);

    assert.equal(rows[0].failed_attempts, 3, "el adaptador no inventa un reinicio de D34");
  });
});

integrationTest(
  "a challenge is found by hash and purpose, consumed and deleted per user",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const challenges = new PgIdentityChallengeRepository(new PgDatabase(pool));
      const user = await seedUser(pool);
      const userId = userIdOf(user.id);
      const hash = "sha256:" + "c".repeat(64);
      const record = {
        userId,
        challenge: new IdentityChallenge({
          tokenHash: hash,
          purpose: "verify_email",
          expiresAt: at(60 * 60 * 1000),
        }),
      };

      await challenges.insert(record);

      const found = await challenges.findByTokenHash(hash, "verify_email");

      assert.equal(found?.userId.value, user.id);
      assert.equal(found?.challenge.isConsumed, false);
      assert.equal(
        await challenges.findByTokenHash(hash, "reset_password"),
        null,
        "el proposito filtra la lectura (D31)",
      );

      await challenges.markConsumed({
        userId,
        challenge: found.challenge.consume(at(1000), "verify_email"),
      });

      const consumed = await challenges.findByTokenHash(hash, "verify_email");

      assert.equal(consumed?.challenge.isConsumed, true);
      assert.equal(consumed?.challenge.consumedAt?.getTime(), at(1000).getTime());

      await assert.rejects(
        () => challenges.markConsumed(record),
        (error) => {
          assert.equal(error.code, "CONSUMPTION_NOT_DECIDED");
          return true;
        },
        "marcar consumido un desafio que no lo esta seria inventar el hecho",
      );

      await challenges.insert({
        userId,
        challenge: new IdentityChallenge({
          tokenHash: "sha256:" + "d".repeat(64),
          purpose: "reset_password",
          expiresAt: at(60 * 60 * 1000),
        }),
      });

      await challenges.deleteByUserAndPurpose(userId, "verify_email");

      assert.equal(await challenges.findByTokenHash(hash, "verify_email"), null);
      assert.ok(
        await challenges.findByTokenHash("sha256:" + "d".repeat(64), "reset_password"),
        "el borrado es del proposito, no de todos los desafios del usuario",
      );
    });
  },
);

integrationTest(
  "a challenge of a user that does not exist is refused by the foreign key",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const challenges = new PgIdentityChallengeRepository(new PgDatabase(pool));

      await expectCode(
        challenges.insert({
          userId: userIdOf(uuid()),
          challenge: new IdentityChallenge({
            tokenHash: "sha256:" + "e".repeat(64),
            purpose: "verify_email",
            expiresAt: at(60 * 60 * 1000),
          }),
        }),
        PG_ERROR.FOREIGN_KEY_VIOLATION,
        "un desafio pertenece a un usuario que existe",
      );
    });
  },
);

integrationTest(
  "consumeOnce claims a live challenge once and refuses expired or wrong-purpose tokens",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const challenges = new PgIdentityChallengeRepository(new PgDatabase(pool));
      const user = await seedUser(pool);
      const userId = userIdOf(user.id);
      const hash = "sha256:" + "f".repeat(64);
      const expiredHash = "sha256:" + "9".repeat(64);

      await challenges.insert({
        userId,
        challenge: new IdentityChallenge({
          tokenHash: hash,
          purpose: "verify_email",
          expiresAt: at(60_000),
        }),
      });
      await challenges.insert({
        userId,
        challenge: new IdentityChallenge({
          tokenHash: expiredHash,
          purpose: "reset_password",
          expiresAt: at(1000),
        }),
      });

      assert.equal(
        await challenges.consumeOnce(hash, "reset_password", at(1000)),
        null,
        "el proposito equivocado no reclama nada",
      );

      const claimed = await challenges.consumeOnce(hash, "verify_email", at(1000));

      assert.equal(claimed?.challenge.isConsumed, true);
      assert.equal(claimed?.challenge.consumedAt?.getTime(), at(1000).getTime());
      assert.equal(
        await challenges.consumeOnce(hash, "verify_email", at(2000)),
        null,
        "un desafio consumido no se reclama dos veces",
      );
      assert.equal(
        await challenges.consumeOnce(expiredHash, "reset_password", at(1000)),
        null,
        "en el plazo exacto el desafio ya vencio",
      );
    });
  },
);

async function countRowsOf(pool, table = "user") {
  const { rows } = await pool.query(`select count(*)::int as count from "${table}"`);

  return rows[0].count;
}
