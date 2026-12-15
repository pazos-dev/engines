import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import {
  AcceptInvitation,
  AssignRole,
  ChangePassword,
  CompanyId,
  CreateCompany,
  DeleteUser,
  Email,
  Invitation,
  InvitationId,
  Login,
  PermissionCatalog,
  Refresh,
  RemoveMember,
  RevokeAllSessions,
  RevokeSession,
  RoleId,
  SuspendCompany,
  SuspendMember,
  SuspendUser,
  TransferOwnership,
} from "@pazos-dev/identity-core";

import { PgAuditWriter } from "../dist/index.js";
import { PASSWORD, adapterOf, seatLimitReader } from "./helpers/adapter.mjs";
import { integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  T0,
  at,
  countRows,
  countWhere,
  deferred,
  fixedClock,
  membershipOf,
  pause,
  fakeHasher,
  seedCompany,
  seedCredential,
  seedRole,
  seedUser,
  sessionOf,
  userIdOf,
  uuid,
} from "./helpers/identity.mjs";

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function actorOf(companyId, membership) {
  return {
    companyId,
    userId: membership.userId.value,
    membershipId: membership.id.value,
  };
}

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

async function seedOwnerWorld(pool, { suffix = "a" } = {}) {
  const adapter = adapterOf(pool);
  const company = await seedCompany(pool, { name: `Company ${suffix}`, slug: `company-${suffix}` });
  const ownerRole = await seedRole(pool, {
    companyId: company.id,
    name: "Owner",
    isSystem: true,
  });
  const memberRole = await seedRole(pool, { companyId: company.id, name: "Member" });
  const owner = await seedUser(pool, { email: `owner-${suffix}@example.com` });
  const ownerMembership = membershipOf({
    companyId: company.id,
    userId: owner.id,
    roleIds: [ownerRole.id],
  });
  await adapter.memberships.insert(ownerMembership);

  return { adapter, company, ownerRole, memberRole, owner, ownerMembership };
}

async function seedMember(pool, adapter, { company, memberRole, suffix = "a" }) {
  const user = await seedUser(pool, { email: `member-${suffix}@example.com` });
  const membership = membershipOf({
    companyId: company.id,
    userId: user.id,
    roleIds: memberRole === undefined ? [] : [memberRole.id],
  });
  await adapter.memberships.insert(membership);
  return { user, membership };
}

async function refreshedSession(adapter, { userId, companyId, label }) {
  const raw = `refresh-token-${label}-${uuid()}`;
  const id = uuid();
  await adapter.sessions.insert(
    sessionOf({ id, userId, companyId, tokenHash: await adapter.tokens.hash(raw) }),
  );
  const rotated = await Refresh.execute(
    adapter.sessions,
    adapter.users,
    adapter.tokens,
    fixedClock(at(1000)),
    { token: raw },
  );
  return { id, rotated };
}

function ownersOf(companyId, ownerRoleId) {
  return {
    async ownerRoleId() {
      return new RoleId(ownerRoleId);
    },
  };
}

// --- N1: revocation with a stale clock ---------------------------------------------------------

integrationTest(
  "revokeSession, revokeAllSessions and changePassword revoke a session refreshed ahead of the clock",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const { adapter, company, memberRole, ownerRole } = await seedOwnerWorld(pool, {
        suffix: "stale-session",
      });
      const target = await seedMember(pool, adapter, {
        company,
        memberRole,
        suffix: "stale-session",
      });

      const hasher = hasherFor();
      await seedCredential(pool, { userId: target.user.id, passwordHash: hasher.encode(PASSWORD) });

      const revokedOne = await refreshedSession(adapter, {
        userId: target.user.id,
        companyId: company.id,
        label: "revoke-session",
      });

      const own = await RevokeSession.execute(
        adapter.sessions,
        fixedClock(T0),
        { actorUserId: target.user.id, sessionId: revokedOne.id },
        undefined,
        undefined,
        adapter.userWork,
      );

      assert.equal(own.session.revokedAt, T0.toISOString());
      assert.equal(
        await countWhere(pool, "session", "id = $1 and revoked_at = $2", [revokedOne.id, T0]),
        1,
      );

      const revokedAll = await refreshedSession(adapter, {
        userId: target.user.id,
        companyId: company.id,
        label: "revoke-all",
      });

      const all = await RevokeAllSessions.execute(
        adapter.sessions,
        fixedClock(T0),
        { userId: target.user.id },
        undefined,
        adapter.userWork,
      );

      assert.equal(all.revokedSessions, 1);
      assert.equal(
        await countWhere(pool, "session", "id = $1 and revoked_at = $2", [revokedAll.id, T0]),
        1,
      );

      const changed = await refreshedSession(adapter, {
        userId: target.user.id,
        companyId: company.id,
        label: "change-password",
      });

      const result = await ChangePassword.execute(
        adapter.userWork,
        adapter.users,
        adapter.credentials,
        adapter.sessions,
        hasher,
        fixedClock(T0),
        {
          userId: target.user.id,
          currentPassword: PASSWORD,
          newPassword: "a new strong passphrase",
        },
      );

      assert.equal(result.revokedSessions, 1);
      assert.equal(
        await countWhere(pool, "session", "id = $1 and revoked_at = $2", [changed.id, T0]),
        1,
      );
      assert.ok(ownerRole.id !== undefined);
    });
  },
);

integrationTest("suspendMember revokes a session refreshed ahead of the clock", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const { adapter, company, memberRole, ownerRole, ownerMembership } = await seedOwnerWorld(
      pool,
      { suffix: "stale-member" },
    );
    const target = await seedMember(pool, adapter, {
      company,
      memberRole,
      suffix: "stale-member",
    });
    const session = await refreshedSession(adapter, {
      userId: target.user.id,
      companyId: company.id,
      label: "suspend-member",
    });

    const result = await SuspendMember.execute(
      adapter.memberships,
      adapter.sessions,
      adapter.companies,
      adapter.companyWork,
      fixedClock(T0),
      {
        companyId: company.id,
        ownerRoleId: ownerRole.id,
        membershipId: target.membership.id.value,
        actor: actorOf(company.id, ownerMembership),
      },
      undefined,
      adapter.users,
    );

    assert.equal(result.membership.status, "suspended");
    assert.equal(
      await countWhere(pool, "session", "id = $1 and revoked_at = $2", [session.id, T0]),
      1,
    );
  });
});

integrationTest("suspendCompany revokes a session refreshed ahead of the clock", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const { adapter, company, owner } = await seedOwnerWorld(pool, {
      suffix: "stale-company",
    });
    const session = await refreshedSession(adapter, {
      userId: owner.id,
      companyId: company.id,
      label: "suspend-company",
    });

    const result = await SuspendCompany.execute(
      adapter.companies,
      adapter.sessions,
      adapter.companyWork,
      fixedClock(T0),
      { companyId: company.id },
    );

    assert.equal(result.company.status, "suspended");
    assert.equal(
      await countWhere(pool, "session", "id = $1 and revoked_at = $2", [session.id, T0]),
      1,
    );
  });
});

// --- N2: ownership promotion race --------------------------------------------------------------

async function usableOwnerCount(pool, companyId, ownerRoleId) {
  const { rows } = await pool.query(
    `select count(*)::int as total
       from membership m
       join membership_role mr
         on mr.company_id = m.company_id and mr.membership_id = m.id
       join "user" u on u.id = m.user_id
      where m.company_id = $1
        and mr.role_id = $2
        and m.status = 'active'
        and u.status = 'active'`,
    [companyId, ownerRoleId],
  );

  return rows[0].total;
}

async function runTransferRace(pool, action, suffix) {
  const { adapter, company, ownerRole, memberRole, ownerMembership } = await seedOwnerWorld(pool, {
    suffix,
  });
  const target = await seedMember(pool, adapter, { company, memberRole, suffix });
  const reached = deferred();
  const gate = deferred();
  const transferMemberships = {
    listByCompany: (companyId) => adapter.memberships.listByCompany(companyId),
    listByUser: (userId) => adapter.memberships.listByUser(userId),
    findByCompanyAndUser: (companyId, userId) =>
      adapter.memberships.findByCompanyAndUser(companyId, userId),
    findById: (companyId, membershipId) => adapter.memberships.findById(companyId, membershipId),
    insert: (membership) => adapter.memberships.insert(membership),
    update: (membership) => adapter.memberships.update(membership),
    async inactiveUserIdsByCompany(companyId) {
      const result = await adapter.memberships.inactiveUserIdsByCompany(companyId);
      reached.resolve();
      await gate.promise;
      return result;
    },
  };
  const transfer = TransferOwnership.execute(
    transferMemberships,
    adapter.companies,
    adapter.companyWork,
    fixedClock(T0),
    {
      companyId: company.id,
      ownerRoleId: ownerRole.id,
      actor: actorOf(company.id, ownerMembership),
      toMembershipId: target.membership.id.value,
    },
    undefined,
    undefined,
    adapter.users,
  );

  await reached.promise;
  const other =
    action === "suspend"
      ? SuspendUser.execute(
          adapter.userWork,
          adapter.users,
          adapter.memberships,
          ownersOf(company.id, ownerRole.id),
          adapter.sessions,
          fixedClock(T0),
          { userId: target.user.id },
        )
      : DeleteUser.execute(
          adapter.userWork,
          adapter.users,
          adapter.memberships,
          ownersOf(company.id, ownerRole.id),
          adapter.sessions,
          fixedClock(T0),
          { userId: target.user.id },
        );

  await pause(100);
  gate.resolve();
  const [otherResult, transferResult] = await Promise.allSettled([other, transfer]);

  assert.equal(transferResult.status, "fulfilled", "the transfer owns the company lock first");
  assert.equal(otherResult.status, "rejected");
  assert.equal(
    otherResult.reason.name,
    action === "suspend"
      ? "LastActiveOwnerCannotBeSuspendedError"
      : "LastActiveOwnerCannotBeDeletedError",
  );
  assert.equal(await usableOwnerCount(pool, company.id, ownerRole.id), 1);
  const storedTarget = await adapter.users.findById(userIdOf(target.user.id));
  assert.equal(storedTarget?.status, "active");
}

integrationTest(
  "transferOwnership racing suspendUser ends with one coherent active owner",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      await runTransferRace(pool, "suspend", "race-suspend");
    });
  },
);

integrationTest(
  "transferOwnership racing deleteUser ends with one coherent active owner",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      await runTransferRace(pool, "delete", "race-delete");
    });
  },
);

integrationTest("assignRole refuses to promote a suspended user into ownership", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const catalog = new PermissionCatalog([]);
    const adapter = adapterOf(pool, { catalog });
    const { company, ownerRole, memberRole, ownerMembership } = await seedOwnerWorld(pool, {
      suffix: "assign-suspended",
    });
    const target = await seedMember(pool, adapter, {
      company,
      memberRole,
      suffix: "assign-suspended",
    });

    await SuspendUser.execute(
      adapter.userWork,
      adapter.users,
      adapter.memberships,
      ownersOf(company.id, ownerRole.id),
      adapter.sessions,
      fixedClock(T0),
      { userId: target.user.id },
    );

    await assert.rejects(
      () =>
        AssignRole.execute(
          adapter.roles,
          adapter.memberships,
          adapter.companyPermissions,
          catalog,
          adapter.companies,
          adapter.users,
          adapter.companyWork,
          fixedClock(T0),
          {
            companyId: company.id,
            membershipId: target.membership.id.value,
            roleId: ownerRole.id,
            ownerRoleId: ownerRole.id,
            actor: actorOf(company.id, ownerMembership),
          },
        ),
      (error) => {
        assert.equal(error.name, "OwnershipTransferTargetNotActiveError");
        return true;
      },
    );

    const stored = await adapter.memberships.findById(
      new CompanyId(company.id),
      target.membership.id,
    );
    assert.equal(stored?.hasRole(new RoleId(ownerRole.id)), false);
  });
});

// --- N3: suspended actor on member paths ------------------------------------------------------

integrationTest("suspendUser(admin) then removeMember with that actor rejects", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const { adapter, company, ownerRole, ownerMembership } = await seedOwnerWorld(pool, {
      suffix: "suspended-actor",
    });
    const adminRole = await seedRole(pool, { companyId: company.id, name: "Admin" });
    const admin = await seedMember(pool, adapter, {
      company,
      memberRole: adminRole,
      suffix: "admin",
    });
    const target = await seedMember(pool, adapter, {
      company,
      memberRole: undefined,
      suffix: "target",
    });

    await SuspendUser.execute(
      adapter.userWork,
      adapter.users,
      adapter.memberships,
      ownersOf(company.id, ownerRole.id),
      adapter.sessions,
      fixedClock(T0),
      { userId: admin.user.id },
    );

    await assert.rejects(
      () =>
        RemoveMember.execute(
          adapter.memberships,
          adapter.sessions,
          adapter.companies,
          adapter.companyWork,
          fixedClock(T0),
          {
            companyId: company.id,
            ownerRoleId: ownerRole.id,
            membershipId: target.membership.id.value,
            actor: actorOf(company.id, admin.membership),
          },
          undefined,
          adapter.users,
        ),
      (error) => {
        assert.equal(error.name, "InactiveActorError");
        return true;
      },
    );
    const stored = await adapter.memberships.findById(
      new CompanyId(company.id),
      target.membership.id,
    );
    assert.equal(stored?.status, "active");
    assert.ok(ownerMembership.id !== undefined);
  });
});

// --- N4: rejected audit of acceptance with new user -------------------------------------------

integrationTest(
  "acceptInvitation with a failing membership insert surfaces the original error, not an FK violation",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const writer = new PgAuditWriter(adapter.database);
      const company = await seedCompany(pool, { name: "Accept Co", slug: "accept-co" });
      const owner = await seedUser(pool, { email: "owner-accept@example.com" });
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
      await adapter.memberships.insert(ownerMembership);

      const invitation = new Invitation({
        id: new InvitationId(uuid()),
        companyId: new CompanyId(company.id),
        email: new Email("guest-accept@example.com"),
        roleIds: [new RoleId(memberRole.id)],
        expiresAt: at(SESSION_TTL_MS),
        tokenHash: await adapter.tokens.hash("accept-invitation-raw"),
      });
      await adapter.invitations.insert(invitation);

      const failingMemberships = {
        listByCompany: (companyId) => adapter.memberships.listByCompany(companyId),
        listByUser: (userId) => adapter.memberships.listByUser(userId),
        findByCompanyAndUser: (companyId, userId) =>
          adapter.memberships.findByCompanyAndUser(companyId, userId),
        findById: (companyId, membershipId) =>
          adapter.memberships.findById(companyId, membershipId),
        async insert() {
          throw new Error("membership insert failed");
        },
        update: (membership) => adapter.memberships.update(membership),
      };

      await assert.rejects(
        () =>
          AcceptInvitation.execute(
            adapter.users,
            failingMemberships,
            adapter.membershipExistence,
            adapter.roles,
            ownersOf(company.id, ownerRole.id),
            adapter.companies,
            adapter.invitations,
            adapter.challenges,
            adapter.companyPermissions,
            new PermissionCatalog([]),
            adapter.companyWork,
            adapter.tokens,
            adapter.ids,
            fixedClock(T0),
            { token: "accept-invitation-raw", correlationId: "corr-accept-fail" },
            writer,
          ),
        /membership insert failed/,
      );

      const { rows } = await pool.query(
        "select action, result, actor_user_id, correlation_id from security_audit where action = 'invitation.accepted'",
      );
      assert.equal(rows.length, 1);
      assert.equal(rows[0].result, "rejected");
      assert.equal(rows[0].actor_user_id, null);
      assert.equal(rows[0].correlation_id, "corr-accept-fail");
      assert.equal(await countRows(pool, "user"), 1, "the created user rolled back");
      assert.equal(await countRows(pool, "membership"), 1);
      const storedInvitation = await adapter.invitations.findById(
        new CompanyId(company.id),
        invitation.id,
      );
      assert.equal(storedInvitation?.status, "pending");
    });
  },
);

// --- N5: named domain errors for missing rows -------------------------------------------------

integrationTest("createCompany with an unknown owner answers OwnerUserNotFoundError", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const adapter = adapterOf(pool, { seats: seatLimitReader(5) });

    await assert.rejects(
      () =>
        CreateCompany.execute(
          adapter.companies,
          adapter.memberships,
          adapter.roles,
          adapter.users,
          adapter.companyWork,
          adapter.ids,
          fixedClock(T0),
          {
            name: "Ghost Co",
            ownerUserId: uuid(),
            roles: [{ name: "Owner", isOwner: true }, { name: "Member" }],
          },
          adapter.seats,
        ),
      (error) => {
        assert.equal(error.name, "OwnerUserNotFoundError");
        return true;
      },
    );
    assert.equal(await countRows(pool, "company"), 0);
  });
});

integrationTest("login with a missing company answers the named context error", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const adapter = adapterOf(pool);
    const user = await seedUser(pool, { email: "login-missing-company@example.com" });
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
          adapter.tokens,
          adapter.ids,
          fixedClock(T0),
          { email: user.email, password: PASSWORD, companyId: uuid() },
        ),
      (error) => {
        assert.equal(error.name, "InactiveCompanyError");
        return true;
      },
    );
    assert.equal(await countRows(pool, "session"), 0);
  });
});
