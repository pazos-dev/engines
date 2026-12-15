import assert from "node:assert/strict";

import { PgDatabase, PgMaintenanceStore } from "../dist/index.js";
import { integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  countRows,
  countWhere,
  seedCompany,
  seedCredential,
  seedRole,
  seedUser,
  uuid,
} from "./helpers/identity.mjs";

const CUTOFF = new Date("2026-04-01T00:00:00.000Z");
const OLD = "2026-03-01T00:00:00.000Z";
const OLD_ALT = "2026-03-15T00:00:00.000Z";
const RECENT = "2026-04-15T00:00:00.000Z";
const FUTURE = "2026-06-01T00:00:00.000Z";
const ISSUED = "2026-01-01T00:00:00.000Z";

function tokenHash() {
  return `sha256:${uuid().replaceAll("-", "")}`;
}

async function insertSession(
  pool,
  { userId, companyId, expiresAt, absoluteExpiresAt, revokedAt, closedAt },
) {
  const id = uuid();

  await pool.query(
    `insert into session
       (id, user_id, company_id, token_hash, issued_at, expires_at, absolute_expires_at,
        revoked_at, closed_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      id,
      userId,
      companyId,
      tokenHash(),
      ISSUED,
      expiresAt,
      absoluteExpiresAt,
      revokedAt ?? null,
      closedAt ?? null,
    ],
  );

  return id;
}

async function insertInvitation(
  pool,
  { companyId, email, status, expiresAt, acceptedAt, revokedAt },
) {
  const id = uuid();

  await pool.query(
    `insert into invitation
       (id, company_id, email, token_hash, status, expires_at, accepted_at, revoked_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, companyId, email, tokenHash(), status, expiresAt, acceptedAt ?? null, revokedAt ?? null],
  );

  return id;
}

async function insertChallenge(pool, { userId, expiresAt, consumedAt }) {
  const hash = tokenHash();

  await pool.query(
    `insert into identity_challenge (user_id, token_hash, purpose, expires_at, consumed_at)
     values ($1, $2, 'verify_email', $3, $4)`,
    [userId, hash, expiresAt, consumedAt ?? null],
  );

  return hash;
}

async function insertIdempotencyKey(pool, { keyHash, expiresAt }) {
  await pool.query(
    `insert into idempotency_key (operation, key_hash, request_hash, expires_at)
     values ('maintenance.test', $1, $2, $3)`,
    [keyHash, "a".repeat(64), expiresAt],
  );
}

async function insertAudit(pool, { action, occurredAt }) {
  await pool.query(
    `insert into security_audit (occurred_at, action, resource_type, resource_id)
     values ($1, $2, 'test', $3)`,
    [occurredAt, action, action],
  );
}

integrationTest(
  "batched session purge deletes only ended or expired sessions older than the cutoff",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const store = new PgMaintenanceStore(new PgDatabase(pool));
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { companyId: company.id });

      const oldRevoked = await insertSession(pool, {
        userId: user.id,
        companyId: company.id,
        expiresAt: FUTURE,
        absoluteExpiresAt: "2026-07-01T00:00:00.000Z",
        revokedAt: OLD,
      });
      const oldClosed = await insertSession(pool, {
        userId: user.id,
        companyId: company.id,
        expiresAt: FUTURE,
        absoluteExpiresAt: "2026-07-01T00:00:00.000Z",
        closedAt: OLD_ALT,
      });
      const oldExpired = await insertSession(pool, {
        userId: user.id,
        companyId: company.id,
        expiresAt: OLD_ALT,
        absoluteExpiresAt: "2026-04-10T00:00:00.000Z",
      });
      const recentRevoked = await insertSession(pool, {
        userId: user.id,
        companyId: company.id,
        expiresAt: FUTURE,
        absoluteExpiresAt: "2026-07-01T00:00:00.000Z",
        revokedAt: RECENT,
      });
      const live = await insertSession(pool, {
        userId: user.id,
        companyId: company.id,
        expiresAt: FUTURE,
        absoluteExpiresAt: "2026-07-01T00:00:00.000Z",
      });

      const first = await store.purgeEndedSessions({ cutoff: CUTOFF, limit: 2 });

      assert.equal(first, 2, "el primer lote respeta el tope");
      assert.equal(await countRows(pool, "session"), 3);

      const second = await store.purgeEndedSessions({ cutoff: CUTOFF, limit: 2 });

      assert.equal(second, 1, "el segundo lote termina las sesiones elegibles");
      assert.equal(await store.purgeEndedSessions({ cutoff: CUTOFF, limit: 2 }), 0);

      const { rows } = await pool.query("select id from session order by id");
      const remaining = rows.map((row) => row.id);

      assert.deepEqual(
        remaining.toSorted(),
        [recentRevoked, live].toSorted(),
        "solo quedan la revocada reciente y la viva",
      );
      for (const removed of [oldRevoked, oldClosed, oldExpired]) {
        assert.equal(remaining.includes(removed), false);
      }
    });
  },
);

integrationTest(
  "batched invitation purge deletes terminal invitations older than cutoff and never a valid pending one",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const store = new PgMaintenanceStore(new PgDatabase(pool));
      const company = await seedCompany(pool);

      const oldAccepted = await insertInvitation(pool, {
        companyId: company.id,
        email: "old-accepted@example.com",
        status: "accepted",
        expiresAt: RECENT,
        acceptedAt: OLD,
      });
      const oldRevoked = await insertInvitation(pool, {
        companyId: company.id,
        email: "old-revoked@example.com",
        status: "revoked",
        expiresAt: RECENT,
        revokedAt: OLD,
      });
      const oldExpired = await insertInvitation(pool, {
        companyId: company.id,
        email: "old-expired@example.com",
        status: "expired",
        expiresAt: OLD_ALT,
      });
      const recentAccepted = await insertInvitation(pool, {
        companyId: company.id,
        email: "recent-accepted@example.com",
        status: "accepted",
        expiresAt: FUTURE,
        acceptedAt: RECENT,
      });
      const pendingValid = await insertInvitation(pool, {
        companyId: company.id,
        email: "pending@example.com",
        status: "pending",
        expiresAt: FUTURE,
      });

      assert.equal(await store.purgeExpiredInvitations({ cutoff: CUTOFF, limit: 2 }), 2);
      assert.equal(await store.purgeExpiredInvitations({ cutoff: CUTOFF, limit: 2 }), 1);
      assert.equal(await store.purgeExpiredInvitations({ cutoff: CUTOFF, limit: 2 }), 0);

      const { rows } = await pool.query("select id from invitation order by id");
      const remaining = rows.map((row) => row.id);

      assert.deepEqual(
        remaining.toSorted(),
        [recentAccepted, pendingValid].toSorted(),
        "la pendiente vigente y la terminal reciente sobreviven",
      );
      for (const removed of [oldAccepted, oldRevoked, oldExpired]) {
        assert.equal(remaining.includes(removed), false);
      }
    });
  },
);

integrationTest(
  "batched challenge purge deletes only consumed or expired challenges older than cutoff",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const store = new PgMaintenanceStore(new PgDatabase(pool));
      const user = await seedUser(pool);
      const other = await seedUser(pool, { email: "other@example.com" });

      const oldConsumed = await insertChallenge(pool, {
        userId: user.id,
        expiresAt: FUTURE,
        consumedAt: OLD,
      });
      const oldExpired = await insertChallenge(pool, {
        userId: other.id,
        expiresAt: OLD_ALT,
      });
      const recentConsumed = await insertChallenge(pool, {
        userId: user.id,
        expiresAt: FUTURE,
        consumedAt: RECENT,
      });
      const valid = await insertChallenge(pool, {
        userId: user.id,
        expiresAt: FUTURE,
      });

      assert.equal(await store.purgeConsumedChallenges({ cutoff: CUTOFF, limit: 1 }), 1);
      assert.equal(await store.purgeConsumedChallenges({ cutoff: CUTOFF, limit: 1 }), 1);
      assert.equal(await store.purgeConsumedChallenges({ cutoff: CUTOFF, limit: 1 }), 0);

      const { rows } = await pool.query("select token_hash from identity_challenge");
      const remaining = rows.map((row) => row.token_hash).toSorted();

      assert.deepEqual(remaining, [recentConsumed, valid].toSorted());
      assert.equal(remaining.includes(oldConsumed), false);
      assert.equal(remaining.includes(oldExpired), false);
    });
  },
);

integrationTest(
  "batched idempotency purge deletes expired keys older than cutoff and keeps recent ones",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const store = new PgMaintenanceStore(new PgDatabase(pool));

      await insertIdempotencyKey(pool, { keyHash: "key-old", expiresAt: OLD });
      await insertIdempotencyKey(pool, { keyHash: "key-recent", expiresAt: RECENT });
      await insertIdempotencyKey(pool, { keyHash: "key-future", expiresAt: FUTURE });

      assert.equal(await store.purgeExpiredIdempotencyKeys({ cutoff: CUTOFF, limit: 1 }), 1);
      assert.equal(await store.purgeExpiredIdempotencyKeys({ cutoff: CUTOFF, limit: 1 }), 0);

      const { rows } = await pool.query("select key_hash from idempotency_key order by key_hash");

      assert.deepEqual(
        rows.map((row) => row.key_hash),
        ["key-future", "key-recent"],
      );
    });
  },
);

integrationTest(
  "audit prune respects the configured window and batch limit, deleting only rows older than cutoff",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const store = new PgMaintenanceStore(new PgDatabase(pool));

      await insertAudit(pool, { action: "audit.old.one", occurredAt: "2026-02-01T00:00:00.000Z" });
      await insertAudit(pool, { action: "audit.old.two", occurredAt: OLD });
      await insertAudit(pool, { action: "audit.boundary", occurredAt: CUTOFF });
      await insertAudit(pool, { action: "audit.recent", occurredAt: RECENT });

      assert.equal(await store.pruneSecurityAudit({ cutoff: CUTOFF, limit: 1 }), 1);
      assert.equal(await store.pruneSecurityAudit({ cutoff: CUTOFF, limit: 1 }), 1);
      assert.equal(await store.pruneSecurityAudit({ cutoff: CUTOFF, limit: 1 }), 0);

      const { rows } = await pool.query("select action from security_audit order by action");

      assert.deepEqual(
        rows.map((row) => row.action),
        ["audit.boundary", "audit.recent"],
      );
    });
  },
);

integrationTest(
  "deleted account secrets are purged while the anonymized user and membership history stay",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const store = new PgMaintenanceStore(new PgDatabase(pool));
      const company = await seedCompany(pool);
      const role = await seedRole(pool, { companyId: company.id, name: "Member" });
      const deletedUser = await seedUser(pool, {
        email: "deleted-account@example.com",
        companyId: company.id,
      });
      const activeUser = await seedUser(pool, {
        email: "active-account@example.com",
        companyId: company.id,
      });

      await pool.query(`update "user" set status = 'deleted' where id = $1`, [deletedUser.id]);
      const deletedMembership = await pool.query(
        "select id from membership where company_id = $1 and user_id = $2",
        [company.id, deletedUser.id],
      );
      await pool.query(
        `insert into membership_role (company_id, membership_id, role_id)
         values ($1, $2, $3)`,
        [company.id, deletedMembership.rows[0].id, role.id],
      );

      await seedCredential(pool, { userId: deletedUser.id });
      await seedCredential(pool, { userId: activeUser.id });
      await insertChallenge(pool, { userId: deletedUser.id, expiresAt: FUTURE });
      const activeChallenge = await insertChallenge(pool, {
        userId: activeUser.id,
        expiresAt: FUTURE,
      });
      await insertSession(pool, {
        userId: deletedUser.id,
        companyId: company.id,
        expiresAt: FUTURE,
        absoluteExpiresAt: "2026-07-01T00:00:00.000Z",
      });
      await insertSession(pool, {
        userId: deletedUser.id,
        companyId: company.id,
        expiresAt: FUTURE,
        absoluteExpiresAt: "2026-07-01T00:00:00.000Z",
        revokedAt: OLD,
      });
      const activeSession = await insertSession(pool, {
        userId: activeUser.id,
        companyId: company.id,
        expiresAt: FUTURE,
        absoluteExpiresAt: "2026-07-01T00:00:00.000Z",
      });

      assert.equal(await store.purgeDeletedAccountSecrets(2), 2, "respeta el tope del primer lote");
      assert.equal(await store.purgeDeletedAccountSecrets(2), 2, "termina las sesiones del lote");
      assert.equal(await store.purgeDeletedAccountSecrets(2), 0);

      assert.equal(await countWhere(pool, "credential", "user_id = $1", [deletedUser.id]), 0);
      assert.equal(
        await countWhere(pool, "identity_challenge", "user_id = $1", [deletedUser.id]),
        0,
      );
      assert.equal(await countWhere(pool, "session", "user_id = $1", [deletedUser.id]), 0);

      assert.equal(
        await countWhere(pool, "credential", "user_id = $1", [activeUser.id]),
        1,
        "la credencial de la cuenta activa sigue",
      );
      assert.equal(
        await countWhere(pool, "identity_challenge", "token_hash = $1", [activeChallenge]),
        1,
      );
      assert.equal(await countWhere(pool, "session", "id = $1", [activeSession]), 1);

      const user = await pool.query(`select id, email, status from "user" where id = $1`, [
        deletedUser.id,
      ]);

      assert.deepEqual(user.rows, [
        { id: deletedUser.id, email: "deleted-account@example.com", status: "deleted" },
      ]);
      assert.equal(
        await countWhere(pool, "membership", "id = $1", [deletedMembership.rows[0].id]),
        1,
        "la membresia historica sobrevive (D41)",
      );
      assert.equal(
        await countWhere(pool, "membership_role", "membership_id = $1", [
          deletedMembership.rows[0].id,
        ]),
        1,
        "el historial de roles de la membresia sobrevive (D41)",
      );
    });
  },
);
