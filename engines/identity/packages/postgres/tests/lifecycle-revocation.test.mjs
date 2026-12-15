import assert from "node:assert/strict";

import {
  ArchiveCompany,
  ChangeActiveCompany,
  CompanyId,
  DeleteUser,
  Login,
  ReactivateUser,
  RemoveMember,
  RoleId,
  SuspendCompany,
  SuspendMember,
  SuspendUser,
  ValidateCompanyContext,
} from "@pazos-dev/identity-core";

import { PASSWORD, adapterOf } from "./helpers/adapter.mjs";
import { integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  PASSWORD_HASH,
  SESSION_MAX_LIFETIME_MS,
  SESSION_TTL_MS,
  T0,
  at,
  countRows,
  countWhere,
  fakeHasher,
  fakeTokens,
  fixedClock,
  membershipOf,
  seedCompany,
  seedCredential,
  seedRole,
  seedUser,
  sessionOf,
  userIdOf,
  uuid,
} from "./helpers/identity.mjs";

const HASH_A = "sha256:" + "a".repeat(64);
const HASH_B = "sha256:" + "b".repeat(64);
const HASH_C = "sha256:" + "c".repeat(64);
const HASH_D = "sha256:" + "d".repeat(64);

function ownerRoleReader(map) {
  return {
    async ownerRoleId(companyId) {
      const value = map[companyId.value];

      if (value === undefined) {
        throw new Error(`no owner role configured for ${companyId.value}`);
      }

      return new RoleId(value);
    },
  };
}

function actorOf(companyId, membership) {
  return {
    companyId,
    userId: membership.userId.value,
    membershipId: membership.id.value,
  };
}

integrationTest(
  "revokeByCompanyAndUser revokes only that user's live sessions in that company",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const database = adapterOf(pool).database;
      const adapter = adapterOf(pool);
      const mine = await seedCompany(pool);
      const other = await seedCompany(pool, { name: "Other", slug: "other" });
      const target = await seedUser(pool, { companyId: mine.id });
      const teammate = await seedUser(pool, { companyId: mine.id, email: "teammate@example.com" });
      const foreign = await seedUser(pool, { companyId: other.id, email: "foreign@example.com" });
      const expired = await seedUser(pool, { companyId: mine.id, email: "expired@example.com" });

      await adapter.sessions.insert(
        sessionOf({ userId: target.id, companyId: mine.id, tokenHash: HASH_A }),
      );
      await adapter.sessions.insert(
        sessionOf({ userId: teammate.id, companyId: mine.id, tokenHash: HASH_B }),
      );
      await adapter.sessions.insert(
        sessionOf({ userId: foreign.id, companyId: other.id, tokenHash: HASH_C }),
      );
      await adapter.sessions.insert(
        sessionOf({
          userId: expired.id,
          companyId: mine.id,
          tokenHash: HASH_D,
          issuedAt: at(-2 * SESSION_TTL_MS),
          expiresAt: at(-SESSION_TTL_MS),
          absoluteExpiresAt: at(SESSION_MAX_LIFETIME_MS - 2 * SESSION_TTL_MS),
        }),
      );

      const revoked = await adapter.sessions.revokeByCompanyAndUser(
        new CompanyId(mine.id),
        userIdOf(target.id),
        T0,
      );

      assert.equal(revoked.length, 1);
      assert.equal(revoked[0].userId.value, target.id);
      assert.equal(revoked[0].companyId.value, mine.id);
      assert.equal(revoked[0].revokedAt.getTime(), T0.getTime());
      assert.equal(
        (await adapter.sessions.findByTokenHash(HASH_A))?.revokedAt?.getTime(),
        T0.getTime(),
      );

      const { rows } = await pool.query(
        "select token_hash, revoked_at, closed_at from session order by token_hash",
      );
      const rowOf = (hash) => rows.find((row) => row.token_hash === hash);

      assert.ok(rowOf(HASH_A).revoked_at instanceof Date);
      assert.equal(rowOf(HASH_A).closed_at, null);
      assert.equal(rowOf(HASH_B).revoked_at, null, "the teammate's session stays alive");
      assert.equal(rowOf(HASH_C).revoked_at, null, "another company's session stays alive");
      assert.equal(rowOf(HASH_D).revoked_at, null, "an expired session is not revoked");
      assert.deepEqual(
        await adapter.sessions.revokeByCompanyAndUser(
          new CompanyId(mine.id),
          userIdOf(target.id),
          T0,
        ),
        [],
        "a second call finds nothing live to revoke",
      );
      assert.ok(database.inTransaction === false);
    });
  },
);

integrationTest(
  "revokeByCompany revokes every live session of the company and no other",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const mine = await seedCompany(pool);
      const other = await seedCompany(pool, { name: "Other", slug: "other" });
      const first = await seedUser(pool, { companyId: mine.id });
      const second = await seedUser(pool, { companyId: mine.id, email: "second@example.com" });
      const foreign = await seedUser(pool, { companyId: other.id, email: "foreign@example.com" });
      const expired = await seedUser(pool, { companyId: mine.id, email: "expired@example.com" });

      await adapter.sessions.insert(
        sessionOf({ userId: first.id, companyId: mine.id, tokenHash: HASH_A }),
      );
      await adapter.sessions.insert(
        sessionOf({ userId: second.id, companyId: mine.id, tokenHash: HASH_B }),
      );
      await adapter.sessions.insert(
        sessionOf({ userId: foreign.id, companyId: other.id, tokenHash: HASH_C }),
      );
      await adapter.sessions.insert(
        sessionOf({
          userId: expired.id,
          companyId: mine.id,
          tokenHash: HASH_D,
          issuedAt: at(-2 * SESSION_TTL_MS),
          expiresAt: at(-SESSION_TTL_MS),
          absoluteExpiresAt: at(SESSION_MAX_LIFETIME_MS - 2 * SESSION_TTL_MS),
        }),
      );

      const revoked = await adapter.sessions.revokeByCompany(new CompanyId(mine.id), T0);

      assert.deepEqual(
        revoked.map((session) => session.userId.value).toSorted(),
        [first.id, second.id].toSorted(),
      );
      assert.equal(
        await countWhere(pool, "session", "company_id = $1 and revoked_at is not null", [mine.id]),
        2,
      );
      assert.equal(
        await countWhere(pool, "session", "company_id = $1 and revoked_at is null", [other.id]),
        1,
        "sessions of another company survive",
      );
      assert.equal(
        (await adapter.sessions.findByTokenHash(HASH_D))?.revokedAt,
        undefined,
        "expired rows are not rewritten as revoked",
      );
    });
  },
);

integrationTest(
  "suspendMember and removeMember revoke the target's sessions in that company inside the lock",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const company = await seedCompany(pool);
      const other = await seedCompany(pool, { name: "Other", slug: "other" });
      const owner = await seedUser(pool);
      const target = await seedUser(pool, { email: "target@example.com" });
      const outsider = await seedUser(pool, { email: "outsider@example.com" });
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
        id: uuid(),
        companyId: company.id,
        userId: target.id,
        roleIds: [memberRole.id],
      });
      const outsiderMembership = membershipOf({
        companyId: company.id,
        userId: outsider.id,
      });
      const otherMembership = membershipOf({
        companyId: other.id,
        userId: target.id,
      });

      await adapter.memberships.insert(ownerMembership);
      await adapter.memberships.insert(targetMembership);
      await adapter.memberships.insert(outsiderMembership);
      await adapter.memberships.insert(otherMembership);
      await adapter.sessions.insert(
        sessionOf({ userId: target.id, companyId: company.id, tokenHash: HASH_A }),
      );
      await adapter.sessions.insert(
        sessionOf({ userId: owner.id, companyId: company.id, tokenHash: HASH_B }),
      );

      const suspended = await SuspendMember.execute(
        adapter.memberships,
        adapter.sessions,
        adapter.companies,
        adapter.companyWork,
        fixedClock(T0),
        {
          companyId: company.id,
          ownerRoleId: ownerRole.id,
          membershipId: targetMembership.id.value,
          actor: actorOf(company.id, ownerMembership),
        },
      );

      assert.equal(suspended.membership.status, "suspended");
      assert.equal(
        (await adapter.sessions.findByTokenHash(HASH_A))?.revokedAt?.getTime(),
        T0.getTime(),
      );
      assert.equal(
        (await adapter.sessions.findByTokenHash(HASH_B))?.revokedAt,
        undefined,
        "the actor's own session stays alive",
      );
      assert.deepEqual(
        suspended.events.map((event) => event.type),
        ["SessionRevoked"],
      );

      await adapter.sessions.insert(
        sessionOf({
          id: uuid(),
          userId: target.id,
          companyId: company.id,
          tokenHash: "sha256:" + "e".repeat(64),
        }),
      );

      const removed = await RemoveMember.execute(
        adapter.memberships,
        adapter.sessions,
        adapter.companies,
        adapter.companyWork,
        fixedClock(at(1000)),
        {
          companyId: company.id,
          ownerRoleId: ownerRole.id,
          membershipId: targetMembership.id.value,
          actor: actorOf(company.id, ownerMembership),
        },
      );

      assert.equal(removed.membership.status, "removed");
      assert.equal(
        (await adapter.sessions.findByTokenHash("sha256:" + "e".repeat(64)))?.revokedAt?.getTime(),
        at(1000).getTime(),
      );
      assert.deepEqual(
        removed.events.map((event) => event.type),
        ["MemberRemoved", "SessionRevoked"],
      );
      assert.equal(await countWhere(pool, "session", "revoked_at is not null", []), 2);
    });
  },
);

integrationTest(
  "suspendCompany and archiveCompany revoke all sessions of the company",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const company = await seedCompany(pool);
      const other = await seedCompany(pool, { name: "Other", slug: "other" });
      const first = await seedUser(pool, { companyId: company.id });
      const second = await seedUser(pool, { companyId: company.id, email: "second@example.com" });
      const foreign = await seedUser(pool, { companyId: other.id, email: "foreign@example.com" });

      await adapter.sessions.insert(
        sessionOf({ userId: first.id, companyId: company.id, tokenHash: HASH_A }),
      );
      await adapter.sessions.insert(
        sessionOf({ userId: second.id, companyId: company.id, tokenHash: HASH_B }),
      );
      await adapter.sessions.insert(
        sessionOf({ userId: foreign.id, companyId: other.id, tokenHash: HASH_C }),
      );

      const suspended = await SuspendCompany.execute(
        adapter.companies,
        adapter.sessions,
        adapter.companyWork,
        fixedClock(T0),
        { companyId: company.id },
      );

      assert.equal(suspended.company.status, "suspended");
      assert.equal(
        await adapter.sessions.findByTokenHash(HASH_A).then((s) => s.revokedAt?.getTime()),
        T0.getTime(),
      );
      assert.equal(
        await adapter.sessions.findByTokenHash(HASH_B).then((s) => s.revokedAt?.getTime()),
        T0.getTime(),
      );
      assert.equal((await adapter.sessions.findByTokenHash(HASH_C))?.revokedAt, undefined);
      assert.deepEqual(
        suspended.events.map((event) => event.type),
        ["CompanySuspended", "SessionRevoked", "SessionRevoked"],
      );

      await adapter.sessions.insert(
        sessionOf({
          id: uuid(),
          userId: first.id,
          companyId: company.id,
          tokenHash: "sha256:" + "f".repeat(64),
        }),
      );

      const archived = await ArchiveCompany.execute(
        adapter.companies,
        adapter.sessions,
        adapter.companyWork,
        fixedClock(at(1000)),
        { companyId: company.id },
      );

      assert.equal(archived.company.status, "archived");
      assert.equal(
        (await adapter.sessions.findByTokenHash("sha256:" + "f".repeat(64)))?.revokedAt?.getTime(),
        at(1000).getTime(),
      );
      assert.equal(
        (await adapter.sessions.findByTokenHash(HASH_C))?.revokedAt,
        undefined,
        "other company stays untouched",
      );
    });
  },
);

integrationTest("Login refuses a suspended company after proving membership", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const adapter = adapterOf(pool);
    const company = await seedCompany(pool);
    const user = await seedUser(pool, { companyId: company.id });

    await seedCredential(pool, { userId: user.id, passwordHash: PASSWORD_HASH });
    await pool.query("update company set status = 'suspended' where id = $1", [company.id]);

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
          { email: user.email, password: PASSWORD, companyId: company.id },
        ),
      (error) => {
        assert.equal(error.name, "InactiveCompanyError");
        return true;
      },
    );
    assert.equal(await countRows(pool, "session"), 0);
  });
});

integrationTest(
  "ValidateCompanyContext works against real repositories and rejects a mismatched company",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool, {
        catalog: undefined,
      });
      const company = await seedCompany(pool);
      const other = await seedCompany(pool, { name: "Other", slug: "other" });
      const user = await seedUser(pool);
      const role = await seedRole(pool, { companyId: company.id, name: "Member" });
      const membership = membershipOf({
        companyId: company.id,
        userId: user.id,
        roleIds: [role.id],
      });

      await adapter.memberships.insert(membership);
      const tokens = fakeTokens();
      const rawToken = "raw-company-context-token";
      await adapter.sessions.insert(
        sessionOf({
          userId: user.id,
          companyId: company.id,
          tokenHash: await tokens.hash(rawToken),
        }),
      );

      const context = await ValidateCompanyContext.execute(
        adapter.sessions,
        adapter.users,
        adapter.companies,
        adapter.memberships,
        adapter.roles,
        adapter.companyPermissions,
        adapter.catalog,
        tokens,
        fixedClock(at(1000)),
        { token: rawToken, companyId: company.id },
      );

      assert.equal(context.company.id.value, company.id);
      assert.equal(context.membership.id.value, membership.id.value);

      await assert.rejects(
        ValidateCompanyContext.execute(
          adapter.sessions,
          adapter.users,
          adapter.companies,
          adapter.memberships,
          adapter.roles,
          adapter.companyPermissions,
          adapter.catalog,
          tokens,
          fixedClock(at(1000)),
          { token: rawToken, companyId: other.id },
        ),
        (error) => {
          assert.equal(error.name, "SessionCompanyMismatchError");
          return true;
        },
      );
    });
  },
);

integrationTest(
  "SuspendUser updates the user and revokes sessions in one transaction, rolling back on failure",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const company = await seedCompany(pool);
      const ownerRole = await seedRole(pool, {
        companyId: company.id,
        name: "Owner",
        isSystem: true,
      });
      const target = await seedUser(pool);
      const owner = await seedUser(pool, { email: "owner@example.com" });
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

      await adapter.memberships.insert(targetMembership);
      await adapter.memberships.insert(ownerMembership);
      await adapter.sessions.insert(
        sessionOf({ userId: target.id, companyId: company.id, tokenHash: HASH_A }),
      );
      const owners = ownerRoleReader({ [company.id]: ownerRole.id });

      const failingSessions = {
        findByTokenHash: (tokenHash) => adapter.sessions.findByTokenHash(tokenHash),
        findActiveByUser: (userId, now) => adapter.sessions.findActiveByUser(userId, now),
        listActiveByUser: (userId, now, page) =>
          adapter.sessions.listActiveByUser(userId, now, page),
        listRevocableByUser: (userId, now) => adapter.sessions.listRevocableByUser(userId, now),
        countLiveByUser: (userId, now) => adapter.sessions.countLiveByUser(userId, now),
        closeExpiredByUser: (userId, now) => adapter.sessions.closeExpiredByUser(userId, now),
        insert: (session) => adapter.sessions.insert(session),
        revoke: async () => {
          throw new Error("session revocation failed on purpose");
        },
        revokeByCompanyAndUser: (companyId, userId, now) =>
          adapter.sessions.revokeByCompanyAndUser(companyId, userId, now),
        revokeByCompany: (companyId, now) => adapter.sessions.revokeByCompany(companyId, now),
        moveCompany: (sessionId, tokenHash, companyId, now) =>
          adapter.sessions.moveCompany(sessionId, tokenHash, companyId, now),
        rotate: (tokenHash, rotated) => adapter.sessions.rotate(tokenHash, rotated),
      };

      await assert.rejects(
        SuspendUser.execute(
          adapter.userWork,
          adapter.users,
          adapter.memberships,
          owners,
          failingSessions,
          fixedClock(T0),
          { userId: target.id },
        ),
        /revocation failed/,
      );

      assert.equal((await adapter.users.findById(userIdOf(target.id)))?.status, "active");
      assert.equal((await adapter.sessions.findByTokenHash(HASH_A))?.revokedAt, undefined);

      const suspended = await SuspendUser.execute(
        adapter.userWork,
        adapter.users,
        adapter.memberships,
        owners,
        adapter.sessions,
        fixedClock(T0),
        { userId: target.id },
      );

      assert.equal(suspended.user.status, "suspended");
      assert.equal((await adapter.users.findById(userIdOf(target.id)))?.status, "suspended");
      assert.equal(
        (await adapter.sessions.findByTokenHash(HASH_A))?.revokedAt?.getTime(),
        T0.getTime(),
      );
      assert.equal(suspended.revokedSessions, 1);
    });
  },
);

integrationTest(
  "DeleteUser anonymizes the email, keeps memberships and revokes sessions; ReactivateUser restores status",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const company = await seedCompany(pool);
      const ownerRole = await seedRole(pool, {
        companyId: company.id,
        name: "Owner",
        isSystem: true,
      });
      const target = await seedUser(pool);
      const owner = await seedUser(pool, { email: "owner@example.com" });
      const ownerMembership = membershipOf({
        companyId: company.id,
        userId: owner.id,
        roleIds: [ownerRole.id],
      });
      const targetMembership = membershipOf({
        companyId: company.id,
        userId: target.id,
        roleIds: [],
      });

      await adapter.memberships.insert(targetMembership);
      await adapter.memberships.insert(ownerMembership);
      await adapter.sessions.insert(
        sessionOf({ userId: target.id, companyId: company.id, tokenHash: HASH_A }),
      );
      const owners = ownerRoleReader({ [company.id]: ownerRole.id });

      const deleted = await DeleteUser.execute(
        adapter.userWork,
        adapter.users,
        adapter.memberships,
        owners,
        adapter.sessions,
        fixedClock(T0),
        { userId: target.id },
      );

      assert.equal(deleted.user.status, "deleted");
      assert.equal(deleted.user.email.value, `deleted-${target.id}@users.invalid`);
      assert.equal(await countRows(pool, "membership"), 2, "membership history is kept");
      assert.equal(
        (await adapter.sessions.findByTokenHash(HASH_A))?.revokedAt?.getTime(),
        T0.getTime(),
      );

      const { rows } = await pool.query(
        'select email, status, email_verified_at from "user" where id = $1',
        [target.id],
      );

      assert.equal(rows[0].email, `deleted-${target.id}@users.invalid`);
      assert.equal(rows[0].status, "deleted");
      assert.equal(rows[0].email_verified_at, null);

      await pool.query('update "user" set status = $2 where id = $1', [target.id, "suspended"]);
      const reactivated = await ReactivateUser.execute(
        adapter.userWork,
        adapter.users,
        fixedClock(T0),
        {
          userId: target.id,
        },
      );

      assert.equal(reactivated.user.status, "active");
      assert.equal((await adapter.users.findById(userIdOf(target.id)))?.status, "active");
      assert.deepEqual(reactivated.events, []);
    });
  },
);

integrationTest(
  "user suspension and deletion refuse to leave a company without an active owner",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const company = await seedCompany(pool);
      const ownerRole = await seedRole(pool, {
        companyId: company.id,
        name: "Owner",
        isSystem: true,
      });
      const target = await seedUser(pool);
      const secondOwner = await seedUser(pool, { email: "second-owner@example.com" });
      const ownerMembership = membershipOf({
        id: uuid(),
        companyId: company.id,
        userId: target.id,
        roleIds: [ownerRole.id],
      });
      const secondMembership = membershipOf({
        id: uuid(),
        companyId: company.id,
        userId: secondOwner.id,
        roleIds: [ownerRole.id],
        status: "suspended",
      });

      await adapter.memberships.insert(ownerMembership);
      await adapter.memberships.insert(secondMembership);
      await adapter.sessions.insert(
        sessionOf({ userId: target.id, companyId: company.id, tokenHash: HASH_A }),
      );
      const owners = ownerRoleReader({ [company.id]: ownerRole.id });

      for (const [run, name] of [
        [
          () =>
            SuspendUser.execute(
              adapter.userWork,
              adapter.users,
              adapter.memberships,
              owners,
              adapter.sessions,
              fixedClock(T0),
              { userId: target.id },
            ),
          "LastActiveOwnerCannotBeSuspendedError",
        ],
        [
          () =>
            DeleteUser.execute(
              adapter.userWork,
              adapter.users,
              adapter.memberships,
              owners,
              adapter.sessions,
              fixedClock(T0),
              { userId: target.id },
            ),
          "LastActiveOwnerCannotBeDeletedError",
        ],
      ]) {
        await assert.rejects(run(), (error) => {
          assert.equal(error.name, name);
          return true;
        });
      }

      assert.equal((await adapter.users.findById(userIdOf(target.id)))?.status, "active");
      assert.equal((await adapter.sessions.findByTokenHash(HASH_A))?.revokedAt, undefined);

      await adapter.memberships.update(secondMembership.reactivate());

      const suspended = await SuspendUser.execute(
        adapter.userWork,
        adapter.users,
        adapter.memberships,
        owners,
        adapter.sessions,
        fixedClock(T0),
        { userId: target.id },
      );

      assert.equal(suspended.user.status, "suspended");
      assert.equal(
        (await adapter.sessions.findByTokenHash(HASH_A))?.revokedAt?.getTime(),
        T0.getTime(),
      );
    });
  },
);

integrationTest(
  "concurrent changeActiveCompany and membership suspension never leave a live session in a suspended company",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const first = await seedCompany(pool);
      const second = await seedCompany(pool, { name: "Other", slug: "other" });
      const ownerRole = await seedRole(pool, {
        companyId: second.id,
        name: "Owner",
        isSystem: true,
      });
      const memberRole = await seedRole(pool, { companyId: second.id, name: "Member" });
      const owner = await seedUser(pool);
      const target = await seedUser(pool, { email: "target@example.com" });
      const ownerMembership = membershipOf({
        companyId: second.id,
        userId: owner.id,
        roleIds: [ownerRole.id],
      });
      const targetFirst = membershipOf({
        id: uuid(),
        companyId: first.id,
        userId: target.id,
      });
      const targetSecond = membershipOf({
        id: uuid(),
        companyId: second.id,
        userId: target.id,
        roleIds: [memberRole.id],
      });

      await adapter.memberships.insert(ownerMembership);
      await adapter.memberships.insert(targetFirst);
      await adapter.memberships.insert(targetSecond);

      const tokens = fakeTokens();
      const rawToken = "raw-change-active-company-token";

      await adapter.sessions.insert(
        sessionOf({
          userId: target.id,
          companyId: first.id,
          tokenHash: await tokens.hash(rawToken),
        }),
      );

      const results = await Promise.allSettled([
        ChangeActiveCompany.execute(
          adapter.companies,
          adapter.memberships,
          adapter.sessions,
          adapter.users,
          adapter.companyWork,
          tokens,
          fixedClock(T0),
          { token: rawToken, companyId: second.id },
        ),
        SuspendMember.execute(
          adapter.memberships,
          adapter.sessions,
          adapter.companies,
          adapter.companyWork,
          fixedClock(T0),
          {
            companyId: second.id,
            ownerRoleId: ownerRole.id,
            membershipId: targetSecond.id.value,
            actor: actorOf(second.id, ownerMembership),
          },
        ),
      ]);

      assert.equal(
        results.some((result) => result.status === "fulfilled"),
        true,
        "at least the membership suspension completes",
      );
      assert.equal(
        (await adapter.memberships.findById(new CompanyId(second.id), targetSecond.id))?.status,
        "suspended",
      );
      const { rows } = await pool.query(
        `select company_id, revoked_at, closed_at from session where user_id = $1`,
        [target.id],
      );

      for (const row of rows) {
        if (row.company_id === second.id) {
          assert.ok(
            row.revoked_at instanceof Date || row.closed_at instanceof Date,
            "no live session can remain in the suspended company",
          );
        }
      }
    });
  },
);

integrationTest(
  "concurrent suspendUser and login serialize under the user lock and leave no live session",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const company = await seedCompany(pool);
      const ownerRole = await seedRole(pool, {
        companyId: company.id,
        name: "Owner",
        isSystem: true,
      });
      const target = await seedUser(pool);
      const owner = await seedUser(pool, { email: "owner@example.com" });
      const ownerMembership = membershipOf({
        companyId: company.id,
        userId: owner.id,
        roleIds: [ownerRole.id],
      });
      const targetMembership = membershipOf({
        companyId: company.id,
        userId: target.id,
        roleIds: [],
      });

      await seedCredential(pool, { userId: target.id });
      await adapter.memberships.insert(targetMembership);
      await adapter.memberships.insert(ownerMembership);
      const owners = ownerRoleReader({ [company.id]: ownerRole.id });

      const results = await Promise.allSettled([
        SuspendUser.execute(
          adapter.userWork,
          adapter.users,
          adapter.memberships,
          owners,
          adapter.sessions,
          fixedClock(T0),
          { userId: target.id },
        ),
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
          { email: target.email, password: PASSWORD, companyId: company.id },
        ),
      ]);

      assert.equal(
        results.some((result) => result.status === "fulfilled"),
        true,
        "one of the two operations wins",
      );
      assert.equal((await adapter.users.findById(userIdOf(target.id)))?.status, "suspended");
      assert.equal(
        await countWhere(
          pool,
          "session",
          "user_id = $1 and revoked_at is null and closed_at is null",
          [target.id],
        ),
        0,
        "no live session survives a suspended user",
      );
    });
  },
);
