import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { AuditEntry, ChangePassword, Login, SuspendMember } from "@pazos-dev/identity-core";

import { PgAuditWriter } from "../dist/index.js";
import { PASSWORD, adapterOf } from "./helpers/adapter.mjs";
import { PG_ERROR, expectCode, integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  PASSWORD_HASH,
  T0,
  at,
  companyIdOf,
  fixedClock,
  fakeHasher,
  fakeTokens,
  membershipOf,
  seedCompany,
  seedCredential,
  seedRole,
  seedUser,
  sessionOf,
  userIdOf,
  uuid,
  uuidGenerator,
} from "./helpers/identity.mjs";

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

integrationTest(
  "PgAuditWriter stores the closed audit entry with changes, result and correlation",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const writer = new PgAuditWriter(adapter.database);
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { companyId: company.id });

      await writer.record(
        AuditEntry.accepted({
          action: "member.invited",
          resourceType: "invitation",
          resourceId: "invitation-1",
          occurredAt: T0.getTime(),
          actorUserId: user.id,
          companyId: company.id,
          changes: [{ field: "roleIds", from: "", to: "r-member" }],
          correlationId: "corr-1",
        }),
      );
      await writer.record(
        AuditEntry.rejected({
          action: "login.failed",
          resourceType: "user",
          resourceId: "unknown",
          occurredAt: at(1000).getTime(),
          correlationId: "corr-2",
        }),
      );

      const { rows } = await pool.query(
        `select occurred_at, recorded_at, actor_user_id, company_id, action, resource_type,
                resource_id, changes, result, correlation_id
           from security_audit
          order by id`,
      );

      assert.equal(rows.length, 2);
      assert.equal(rows[0].occurred_at.getTime(), T0.getTime());
      assert.ok(rows[0].recorded_at instanceof Date);
      assert.equal(rows[0].actor_user_id, user.id);
      assert.equal(rows[0].company_id, company.id);
      assert.equal(rows[0].action, "member.invited");
      assert.equal(rows[0].resource_type, "invitation");
      assert.equal(rows[0].resource_id, "invitation-1");
      assert.deepEqual(rows[0].changes, [{ field: "roleIds", from: "", to: "r-member" }]);
      assert.equal(rows[0].result, "accepted");
      assert.equal(rows[0].correlation_id, "corr-1");

      assert.equal(rows[1].actor_user_id, null);
      assert.equal(rows[1].company_id, null);
      assert.equal(rows[1].action, "login.failed");
      assert.deepEqual(rows[1].changes, []);
      assert.equal(rows[1].result, "rejected");
      assert.equal(rows[1].correlation_id, "corr-2");
    });
  },
);

integrationTest("PgAuditWriter honours the schema constraints and foreign keys", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const adapter = adapterOf(pool);
    const writer = new PgAuditWriter(adapter.database);

    await expectCode(
      writer.record(
        new AuditEntry({
          action: "member.invited",
          resourceType: "invitation",
          resourceId: "invitation-1",
          occurredAt: T0.getTime(),
          result: "maybe",
        }),
      ),
      PG_ERROR.CHECK_VIOLATION,
      "result solo acepta accepted o rejected",
    );

    const company = await seedCompany(pool);
    const user = await seedUser(pool, { companyId: company.id });

    await expectCode(
      writer.record(
        AuditEntry.accepted({
          action: "member.invited",
          resourceType: "invitation",
          resourceId: "invitation-1",
          occurredAt: T0.getTime(),
          actorUserId: uuid(),
          companyId: company.id,
        }),
      ),
      PG_ERROR.FOREIGN_KEY_VIOLATION,
      "el actor debe existir en user",
    );

    await expectCode(
      writer.record(
        AuditEntry.accepted({
          action: "member.invited",
          resourceType: "invitation",
          resourceId: "invitation-1",
          occurredAt: T0.getTime(),
          actorUserId: user.id,
          companyId: uuid(),
        }),
      ),
      PG_ERROR.FOREIGN_KEY_VIOLATION,
      "la compania debe existir en company",
    );
  });
});

integrationTest("an accepted audit row rolls back with the business transaction", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const adapter = adapterOf(pool);
    const writer = new PgAuditWriter(adapter.database);
    const company = await seedCompany(pool);
    const user = await seedUser(pool, { companyId: company.id });
    const hasher = hasherFor();
    const oldHash = hasher.encode(PASSWORD);
    const session = sessionOf({
      userId: user.id,
      companyId: company.id,
      tokenHash: "sha256:" + "b".repeat(64),
    });

    await seedCredential(pool, { userId: user.id, passwordHash: oldHash });
    await adapter.sessions.insert(session);

    const failingSessions = {
      ...adapter.sessions,
      findByTokenHash: (hash) => adapter.sessions.findByTokenHash(hash),
      findActiveByUser: (userId, now) => adapter.sessions.findActiveByUser(userId, now),
      listActiveByUser: (userId, now, page) => adapter.sessions.listActiveByUser(userId, now, page),
      listRevocableByUser: (userId, now) => adapter.sessions.listRevocableByUser(userId, now),
      countLiveByUser: (userId, now) => adapter.sessions.countLiveByUser(userId, now),
      closeExpiredByUser: (userId, now) => adapter.sessions.closeExpiredByUser(userId, now),
      insert: (value) => adapter.sessions.insert(value),
      revokeByCompanyAndUser: (companyId, userId, now) =>
        adapter.sessions.revokeByCompanyAndUser(companyId, userId, now),
      revokeByCompany: (companyId, now) => adapter.sessions.revokeByCompany(companyId, now),
      moveCompany: (sessionId, hash, companyId, now) =>
        adapter.sessions.moveCompany(sessionId, hash, companyId, now),
      rotate: (hash, rotated) => adapter.sessions.rotate(hash, rotated),
      async revoke(sessionId, now) {
        await adapter.sessions.revoke(sessionId, now);
        throw new Error("revoke failed after writing");
      },
    };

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
            currentPassword: PASSWORD,
            newPassword: NEW_PASSWORD,
          },
          writer,
        ),
      /revoke failed after writing/,
    );

    const credential = await adapter.credentials.findByUserId(userIdOf(user.id));
    assert.equal(credential?.passwordHash, oldHash);
    const sessionRow = await pool.query("select revoked_at from session where id = $1", [
      session.id.value,
    ]);
    assert.equal(sessionRow.rows[0].revoked_at, null);
    assert.equal(
      (await pool.query("select count(*)::int as total from security_audit")).rows[0].total,
      0,
      "la auditoria aceptada se revierte con la operacion",
    );
  });
});

integrationTest(
  "a rejected attempt survives while the business change was rolled back",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const writer = new PgAuditWriter(adapter.database);
      const company = await seedCompany(pool);
      const ownerRole = await seedRole(pool, {
        companyId: company.id,
        name: "Owner",
        isSystem: true,
      });
      const adminRole = await seedRole(pool, { companyId: company.id, name: "Admin" });
      const adminUser = await seedUser(pool, { email: "admin@example.com" });
      const targetUser = await seedUser(pool, { email: "target@example.com" });
      const adminMembership = membershipOf({
        companyId: company.id,
        userId: adminUser.id,
        roleIds: [adminRole.id],
      });
      const targetMembership = membershipOf({
        companyId: company.id,
        userId: targetUser.id,
        roleIds: [ownerRole.id],
      });
      const ownerUser = await seedUser(pool, { email: "owner@example.com" });
      const anotherOwner = membershipOf({
        companyId: company.id,
        userId: ownerUser.id,
        roleIds: [ownerRole.id],
      });

      await adapter.memberships.insert(adminMembership);
      await adapter.memberships.insert(targetMembership);
      await adapter.memberships.insert(anotherOwner);

      await assert.rejects(
        () =>
          SuspendMember.execute(
            adapter.memberships,
            adapter.sessions,
            adapter.companies,
            adapter.companyWork,
            fixedClock(T0),
            {
              companyId: company.id,
              ownerRoleId: ownerRole.id,
              membershipId: targetMembership.id.value,
              actor: {
                companyId: company.id,
                userId: adminUser.id,
                membershipId: adminMembership.id.value,
              },
              correlationId: "corr-denied-suspend",
            },
            writer,
          ),
        (error) => error.name === "AdminCannotChangeOwnerError",
      );

      const stored = await adapter.memberships.findById(
        companyIdOf(company.id),
        targetMembership.id,
      );
      assert.equal(stored?.status, "active", "la membresia no cambio");

      const { rows } = await pool.query(
        `select actor_user_id, company_id, action, resource_type, resource_id, result,
              correlation_id
         from security_audit`,
      );
      assert.equal(rows.length, 1);
      assert.equal(rows[0].actor_user_id, adminUser.id);
      assert.equal(rows[0].company_id, company.id);
      assert.equal(rows[0].action, "member.suspended");
      assert.equal(rows[0].resource_type, "membership");
      assert.equal(rows[0].resource_id, targetMembership.id.value);
      assert.equal(rows[0].result, "rejected");
      assert.equal(rows[0].correlation_id, "corr-denied-suspend");
    });
  },
);

integrationTest("failed logins are audited durably without any credential material", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const adapter = adapterOf(pool);
    const writer = new PgAuditWriter(adapter.database);
    const company = await seedCompany(pool);
    const user = await seedUser(pool, { companyId: company.id });
    const tokens = fakeTokens();

    await seedCredential(pool, { userId: user.id });

    await assert.rejects(
      () =>
        Login.execute(
          adapter.userWork,
          adapter.users,
          adapter.credentials,
          adapter.memberships,
          adapter.companies,
          adapter.sessions,
          fakeHasher(),
          tokens,
          uuidGenerator(),
          fixedClock(T0),
          {
            email: user.email,
            password: "wrong password sentinel",
            companyId: company.id,
            correlationId: "corr-login-failed",
          },
          undefined,
          writer,
        ),
      (error) => error.name === "InvalidCredentialsError",
    );

    const { rows } = await pool.query(
      `select action, resource_id, result, correlation_id, changes
         from security_audit
        where action = 'login.failed'`,
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].resource_id, user.id);
    assert.equal(rows[0].result, "rejected");
    assert.equal(rows[0].correlation_id, "corr-login-failed");
    assert.deepEqual(rows[0].changes, []);

    const serialized = JSON.stringify(rows[0]);
    assert.ok(!serialized.includes("wrong password sentinel"));
    assert.ok(!serialized.includes(PASSWORD_HASH));
    assert.ok(!serialized.includes(user.email));

    const credential = await adapter.credentials.findByUserId(userIdOf(user.id));
    assert.equal(credential?.failedAttempts, 1, "el contador del intento persistio");
  });
});
