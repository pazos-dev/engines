import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import {
  AcceptInvitation,
  ChangePassword,
  CompanyId,
  CompanySettings,
  DisablePermission,
  LeaveCompany,
  Logout,
  PermissionCatalog,
  RevokeAllSessions,
  RevokeSession,
  RoleId,
  ValidateSession,
} from "@pazos-dev/identity-core";

import { PgAuditWriter } from "../dist/index.js";
import { PASSWORD, adapterOf } from "./helpers/adapter.mjs";
import { integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  T0,
  at,
  fixedClock,
  membershipOf,
  seedCompany,
  seedCredential,
  seedPermission,
  seedRole,
  seedUser,
  sessionOf,
  userIdOf,
  uuid,
} from "./helpers/identity.mjs";

const PASSWORD_HASH_FOR = (password) =>
  `scrypt$N=32768,r=8,p=1$${createHash("sha256").update(password).digest("hex")}`;

function hasherFor() {
  const encode = PASSWORD_HASH_FOR;

  return {
    algorithm: "scrypt",
    encode,
    hash: async (password) => encode(password),
    verify: async (password, storedHash) => storedHash === encode(password),
    needsRehash: () => false,
  };
}

integrationTest(
  "a future-issued session is excluded from live reads and stays revocable with a stale clock",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { companyId: company.id });
      const futureAt = (index) =>
        sessionOf({
          userId: user.id,
          companyId: company.id,
          tokenHash: "sha256:" + String(index).repeat(64),
          issuedAt: at(60_000),
          expiresAt: at(60_000 + 12 * 60 * 60 * 1000),
          absoluteExpiresAt: at(60_000 + 7 * 24 * 60 * 60 * 1000),
        });
      const byHand = futureAt(0);
      await adapter.sessions.insert(byHand);

      assert.equal(await adapter.sessions.findActiveByUser(userIdOf(user.id), T0), null);
      assert.deepEqual(await adapter.sessions.listActiveByUser(userIdOf(user.id), T0), []);
      assert.equal(await adapter.sessions.countLiveByUser(userIdOf(user.id), T0), 0);
      assert.equal(
        await adapter.sessions.moveCompany(
          byHand.id,
          byHand.tokenHash,
          new CompanyId(company.id),
          T0,
        ),
        false,
      );
      assert.equal(await adapter.sessions.revoke(byHand.id, T0), true);

      const byCompanyAndUser = futureAt(1);
      await adapter.sessions.insert(byCompanyAndUser);
      const revokedForUser = await adapter.sessions.revokeByCompanyAndUser(
        new CompanyId(company.id),
        userIdOf(user.id),
        T0,
      );
      assert.deepEqual(
        revokedForUser.map((session) => session.id.value),
        [byCompanyAndUser.id.value],
      );

      const byCompany = futureAt(2);
      const otherUser = await seedUser(pool, { companyId: company.id, email: "beto@example.com" });
      const otherFuture = sessionOf({
        userId: otherUser.id,
        companyId: company.id,
        tokenHash: "sha256:" + "3".repeat(64),
        issuedAt: at(60_000),
        expiresAt: at(60_000 + 12 * 60 * 60 * 1000),
        absoluteExpiresAt: at(60_000 + 7 * 24 * 60 * 60 * 1000),
      });
      await adapter.sessions.insert(byCompany);
      await adapter.sessions.insert(otherFuture);
      const revokedForCompany = await adapter.sessions.revokeByCompany(
        new CompanyId(company.id),
        T0,
      );
      assert.deepEqual(
        revokedForCompany.map((session) => session.id.value).toSorted(),
        [byCompany.id.value, otherFuture.id.value].toSorted(),
      );

      const rotatable = futureAt(4);
      await adapter.sessions.insert(rotatable);
      const rotatedCopy = sessionOf({
        id: rotatable.id.value,
        userId: rotatable.userId.value,
        companyId: rotatable.companyId.value,
        tokenHash: "sha256:" + "5".repeat(64),
        issuedAt: T0,
      });
      assert.equal(await adapter.sessions.rotate(rotatable.tokenHash, rotatedCopy), true);
      const { rows } = await pool.query("select revoked_at from session where id = $1", [
        byHand.id.value,
      ]);
      assert.ok(rows[0].revoked_at instanceof Date);
    });
  },
);

integrationTest(
  "CompanySettings rejects the near-limit payload that jsonb::text would overflow",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const company = await seedCompany(pool);
      const base = {
        schemaVersion: 2,
        theme: "dark",
        colors: { primary: "#112233", accent: "#445566" },
        locale: "es-AR",
        logoUrl: "https://example.com/",
      };
      const logoUrl = `${base.logoUrl}${"a".repeat(4090 - JSON.stringify(base).length)}`;
      const props = { ...base, logoUrl };

      assert.equal(JSON.stringify(props).length, 4090);
      assert.throws(
        () => new CompanySettings(props),
        (error) => error.name === "CompanySettingsTooLargeError",
      );

      const fits = {
        ...base,
        logoUrl: `${base.logoUrl}${"a".repeat(4084 - JSON.stringify(base).length)}`,
      };
      const settings = new CompanySettings(fits);

      await adapter.companies.updateSettings(new CompanyId(company.id), settings);
      const stored = await adapter.companies.findSettings(new CompanyId(company.id));
      assert.ok(stored?.equals(settings));
    });
  },
);

integrationTest("LeaveCompany revokes the leaving user's live sessions in PostgreSQL", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const adapter = adapterOf(pool);
    const company = await seedCompany(pool);
    const owner = await seedUser(pool, { email: "owner@example.com" });
    const target = await seedUser(pool, { email: "target@example.com" });
    const ownerRole = await seedRole(pool, {
      companyId: company.id,
      name: "Owner",
      isSystem: true,
    });
    const memberRole = await seedRole(pool, { companyId: company.id, name: "Member" });
    const ownerMembership = membershipOf({
      companyId: company.id,
      userId: owner.id,
      roleIds: [ownerRole.id],
    });
    const targetMembership = membershipOf({
      companyId: company.id,
      userId: target.id,
      roleIds: [memberRole.id],
    });
    const raw = "leave-session-token";
    const tokenHash = await adapter.tokens.hash(raw);
    const session = sessionOf({ userId: target.id, companyId: company.id, tokenHash });

    await adapter.memberships.insert(ownerMembership);
    await adapter.memberships.insert(targetMembership);
    await adapter.sessions.insert(session);

    const result = await LeaveCompany.execute(
      adapter.memberships,
      adapter.sessions,
      adapter.companies,
      adapter.companyWork,
      fixedClock(T0),
      {
        companyId: company.id,
        ownerRoleId: ownerRole.id,
        membershipId: targetMembership.id.value,
      },
      undefined,
      adapter.users,
    );

    assert.equal(result.membership.status, "removed");
    const stored = await adapter.sessions.findByTokenHash(tokenHash);
    assert.equal(stored?.revokedAt?.getTime(), T0.getTime());
    assert.equal(await adapter.sessions.countLiveByUser(userIdOf(target.id), T0), 0);
    await assert.rejects(
      () =>
        ValidateSession.execute(adapter.sessions, adapter.users, adapter.tokens, fixedClock(T0), {
          token: raw,
        }),
      (error) => error.name === "RevokedSessionError",
    );
  });
});

async function seedSingleSession(pool, email = "ana@example.com") {
  const adapter = adapterOf(pool);
  const company = await seedCompany(pool);
  const user = await seedUser(pool, { companyId: company.id, email });
  const raw = `raw-token-${uuid()}`;
  const tokenHash = await adapter.tokens.hash(raw);
  const session = sessionOf({ userId: user.id, companyId: company.id, tokenHash });
  await adapter.sessions.insert(session);
  return { adapter, company, user, raw, session };
}

const FAILING_AUDIT = {
  async record() {
    throw new Error("audit unavailable");
  },
};

integrationTest("Logout rolls back the revocation when its accepted audit fails", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const { adapter, session, raw } = await seedSingleSession(pool);

    await assert.rejects(
      () =>
        Logout.execute(
          adapter.sessions,
          adapter.tokens,
          fixedClock(T0),
          { token: raw },
          FAILING_AUDIT,
          adapter.userWork,
        ),
      /audit unavailable/,
    );

    const { rows } = await pool.query("select revoked_at from session where id = $1", [
      session.id.value,
    ]);
    assert.equal(rows[0].revoked_at, null);
  });
});

integrationTest(
  "RevokeSession rolls back the revocation when its accepted audit fails",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const { adapter, user, session } = await seedSingleSession(pool);

      await assert.rejects(
        () =>
          RevokeSession.execute(
            adapter.sessions,
            fixedClock(T0),
            { actorUserId: user.id, sessionId: session.id.value },
            FAILING_AUDIT,
            undefined,
            adapter.userWork,
          ),
        /audit unavailable/,
      );

      const { rows } = await pool.query("select revoked_at from session where id = $1", [
        session.id.value,
      ]);
      assert.equal(rows[0].revoked_at, null);
    });
  },
);

integrationTest(
  "RevokeAllSessions rolls back the revocation when its accepted audit fails",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const { adapter, user, session } = await seedSingleSession(pool);

      await assert.rejects(
        () =>
          RevokeAllSessions.execute(
            adapter.sessions,
            fixedClock(T0),
            { userId: user.id },
            FAILING_AUDIT,
            adapter.userWork,
          ),
        /audit unavailable/,
      );

      const { rows } = await pool.query("select revoked_at from session where id = $1", [
        session.id.value,
      ]);
      assert.equal(rows[0].revoked_at, null);
    });
  },
);

integrationTest(
  "ChangePassword records D34 failures and audits the rejection durably",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const writer = new PgAuditWriter(adapter.database);
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { companyId: company.id });
      const hasher = hasherFor();

      await seedCredential(pool, { userId: user.id, passwordHash: hasher.encode(PASSWORD) });

      let current = T0;
      const clock = { now: () => new Date(current) };
      const policy = { maxFailedAttempts: 1, baseDelayMs: 60_000, maxDelayMs: 60_000 };

      await assert.rejects(
        () =>
          ChangePassword.execute(
            adapter.userWork,
            adapter.users,
            adapter.credentials,
            adapter.sessions,
            hasher,
            clock,
            {
              userId: user.id,
              currentPassword: "not the password",
              newPassword: "a new strong passphrase",
              correlationId: "corr-lockout",
            },
            writer,
            policy,
          ),
        (error) => error.name === "WrongPasswordError",
      );

      const credential = await adapter.credentials.findByUserId(userIdOf(user.id));
      assert.equal(credential?.failedAttempts, 1);
      assert.equal(credential?.lockedUntil?.getTime(), T0.getTime() + 60_000);

      const { rows } = await pool.query(
        "select action, result, correlation_id from security_audit where action = 'password.changed'",
      );
      assert.equal(rows.length, 1);
      assert.equal(rows[0].result, "rejected");
      assert.equal(rows[0].correlation_id, "corr-lockout");

      current = at(60_000);
      await ChangePassword.execute(
        adapter.userWork,
        adapter.users,
        adapter.credentials,
        adapter.sessions,
        hasher,
        clock,
        {
          userId: user.id,
          currentPassword: PASSWORD,
          newPassword: "a new strong passphrase",
        },
        writer,
        policy,
      );
      const reset = await adapter.credentials.findByUserId(userIdOf(user.id));
      assert.equal(reset?.failedAttempts, 0);
      assert.equal(reset?.lockedUntil, undefined);
    });
  },
);

integrationTest("AcceptInvitation failure persists a durable rejection audit", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const adapter = adapterOf(pool);
    const writer = new PgAuditWriter(adapter.database);
    const catalog = new PermissionCatalog([]);

    await assert.rejects(
      () =>
        AcceptInvitation.execute(
          adapter.users,
          adapter.memberships,
          adapter.membershipExistence,
          adapter.roles,
          { ownerRoleId: async () => new RoleId(uuid()) },
          adapter.companies,
          adapter.invitations,
          adapter.challenges,
          adapter.companyPermissions,
          catalog,
          adapter.companyWork,
          adapter.tokens,
          adapter.ids,
          fixedClock(T0),
          { token: "unknown-invitation-token", correlationId: "corr-accept-denied" },
          writer,
        ),
      (error) => error.name === "InvitationTokenNotFoundError",
    );

    const { rows } = await pool.query(
      "select action, result, correlation_id from security_audit where action = 'invitation.accepted'",
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].result, "rejected");
    assert.equal(rows[0].correlation_id, "corr-accept-denied");
  });
});

integrationTest("DisablePermission retry is idempotent against PostgreSQL", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const key = "inventory.stock.read";
    const adapter = adapterOf(pool);
    const company = await seedCompany(pool);
    const user = await seedUser(pool);
    const catalog = new PermissionCatalog([{ key }]);
    await seedPermission(pool, key);
    const role = await seedRole(pool, {
      companyId: company.id,
      name: "Reader",
      permissionKeys: [key],
    });
    const membership = membershipOf({
      companyId: company.id,
      userId: user.id,
      roleIds: [role.id],
    });
    await adapter.memberships.insert(membership);

    const run = () =>
      DisablePermission.execute(
        adapter.companyPermissions,
        adapter.memberships,
        adapter.roles,
        catalog,
        adapter.companies,
        adapter.users,
        adapter.companyWork,
        fixedClock(T0),
        {
          companyId: company.id,
          permissionKey: key,
          actor: { companyId: company.id, userId: user.id, membershipId: membership.id.value },
        },
      );

    await run();
    const retry = await run();

    assert.equal(retry.permissionKey.value, key);
    const { rows } = await pool.query(
      "select count(*)::int as count from company_disabled_permission where company_id = $1 and permission_key = $2",
      [company.id, key],
    );
    assert.equal(rows[0].count, 1);
  });
});
