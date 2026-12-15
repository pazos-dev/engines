import assert from "node:assert/strict";

import {
  DeleteUser,
  LeaveCompany,
  ReactivateUser,
  RemoveMember,
  RoleId,
  SuspendUser,
  TransferOwnership,
} from "@pazos-dev/identity-core";

import { adapterOf } from "./helpers/adapter.mjs";
import { integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  T0,
  fixedClock,
  membershipOf,
  seedCompany,
  seedRole,
  seedUser,
} from "./helpers/identity.mjs";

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

async function seedOwners(pool, { count, slug }) {
  const company = await seedCompany(pool, { name: `Company ${slug}`, slug });
  const ownerRole = await seedRole(pool, {
    companyId: company.id,
    name: "Owner",
    isSystem: true,
  });
  const owners = [];

  for (let index = 0; index < count; index += 1) {
    const user = await seedUser(pool, {
      email: `owner-${slug}-${index}@example.com`,
    });
    const membership = membershipOf({
      companyId: company.id,
      userId: user.id,
      roleIds: [ownerRole.id],
    });

    await adapterOf(pool).memberships.insert(membership);
    owners.push({ user, membership });
  }

  return { company, ownerRole, owners };
}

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

integrationTest(
  "suspending or deleting two owners in sequence refuses the second because the first user is inactive",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const first = await seedOwners(pool, { count: 2, slug: "suspend" });
      const owners = ownerRoleReader({ [first.company.id]: first.ownerRole.id });

      await SuspendUser.execute(
        adapter.userWork,
        adapter.users,
        adapter.memberships,
        owners,
        adapter.sessions,
        fixedClock(T0),
        { userId: first.owners[0].user.id },
      );

      await assert.rejects(
        () =>
          SuspendUser.execute(
            adapter.userWork,
            adapter.users,
            adapter.memberships,
            owners,
            adapter.sessions,
            fixedClock(T0),
            { userId: first.owners[1].user.id },
          ),
        (error) => {
          assert.equal(error.name, "LastActiveOwnerCannotBeSuspendedError");
          return true;
        },
      );

      assert.equal(await usableOwnerCount(pool, first.company.id, first.ownerRole.id), 1);

      await ReactivateUser.execute(adapter.userWork, adapter.users, fixedClock(T0), {
        userId: first.owners[0].user.id,
      });
      const second = await seedOwners(pool, { count: 2, slug: "delete" });
      const secondOwners = ownerRoleReader({ [second.company.id]: second.ownerRole.id });

      await DeleteUser.execute(
        adapter.userWork,
        adapter.users,
        adapter.memberships,
        secondOwners,
        adapter.sessions,
        fixedClock(T0),
        { userId: second.owners[0].user.id },
      );

      await assert.rejects(
        () =>
          DeleteUser.execute(
            adapter.userWork,
            adapter.users,
            adapter.memberships,
            secondOwners,
            adapter.sessions,
            fixedClock(T0),
            { userId: second.owners[1].user.id },
          ),
        (error) => {
          assert.equal(error.name, "LastActiveOwnerCannotBeDeletedError");
          return true;
        },
      );

      assert.equal(await usableOwnerCount(pool, second.company.id, second.ownerRole.id), 1);
    });
  },
);

integrationTest(
  "suspending one of three owners is allowed and the last usable owner stays protected",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const seeded = await seedOwners(pool, { count: 3, slug: "three" });
      const owners = ownerRoleReader({ [seeded.company.id]: seeded.ownerRole.id });
      const suspend = (userId) =>
        SuspendUser.execute(
          adapter.userWork,
          adapter.users,
          adapter.memberships,
          owners,
          adapter.sessions,
          fixedClock(T0),
          { userId },
        );

      await suspend(seeded.owners[0].user.id);
      await suspend(seeded.owners[1].user.id);

      assert.equal(await usableOwnerCount(pool, seeded.company.id, seeded.ownerRole.id), 1);

      await assert.rejects(
        () => suspend(seeded.owners[2].user.id),
        (error) => error.name === "LastActiveOwnerCannotBeSuspendedError",
      );
    });
  },
);

integrationTest(
  "suspendUser races with removeMember, leaveCompany, transferOwnership and another suspendUser under real locks",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);

      // SuspendUser vs RemoveMember: the two owners cannot both disappear.
      {
        const seeded = await seedOwners(pool, { count: 2, slug: "remove-race" });
        const owners = ownerRoleReader({ [seeded.company.id]: seeded.ownerRole.id });
        const [a, b] = seeded.owners;

        await Promise.allSettled([
          SuspendUser.execute(
            adapter.userWork,
            adapter.users,
            adapter.memberships,
            owners,
            adapter.sessions,
            fixedClock(T0),
            { userId: a.user.id },
          ),
          RemoveMember.execute(
            adapter.memberships,
            adapter.sessions,
            adapter.companies,
            adapter.companyWork,
            fixedClock(T0),
            {
              companyId: seeded.company.id,
              ownerRoleId: seeded.ownerRole.id,
              membershipId: b.membership.id.value,
              actor: actorOf(seeded.company.id, a.membership),
            },
          ),
        ]);

        assert.ok(
          (await usableOwnerCount(pool, seeded.company.id, seeded.ownerRole.id)) >= 1,
          "removeMember race left no usable owner",
        );
      }

      // SuspendUser vs LeaveCompany: the company cannot be left without an active-user owner.
      {
        const seeded = await seedOwners(pool, { count: 2, slug: "leave-race" });
        const owners = ownerRoleReader({ [seeded.company.id]: seeded.ownerRole.id });
        const [a, b] = seeded.owners;

        await Promise.allSettled([
          SuspendUser.execute(
            adapter.userWork,
            adapter.users,
            adapter.memberships,
            owners,
            adapter.sessions,
            fixedClock(T0),
            { userId: a.user.id },
          ),
          LeaveCompany.execute(
            adapter.memberships,
            adapter.sessions,
            adapter.companies,
            adapter.companyWork,
            fixedClock(T0),
            {
              companyId: seeded.company.id,
              ownerRoleId: seeded.ownerRole.id,
              membershipId: b.membership.id.value,
            },
          ),
        ]);

        assert.ok(
          (await usableOwnerCount(pool, seeded.company.id, seeded.ownerRole.id)) >= 1,
          "leaveCompany race left no usable owner",
        );
      }

      // SuspendUser(target) vs TransferOwnership to that target: never ends with only an inactive owner.
      {
        const seeded = await seedOwners(pool, { count: 2, slug: "transfer-race" });
        const owners = ownerRoleReader({ [seeded.company.id]: seeded.ownerRole.id });
        const [a, b] = seeded.owners;

        await Promise.allSettled([
          SuspendUser.execute(
            adapter.userWork,
            adapter.users,
            adapter.memberships,
            owners,
            adapter.sessions,
            fixedClock(T0),
            { userId: b.user.id },
          ),
          TransferOwnership.execute(
            adapter.memberships,
            adapter.companies,
            adapter.companyWork,
            fixedClock(T0),
            {
              companyId: seeded.company.id,
              ownerRoleId: seeded.ownerRole.id,
              actor: actorOf(seeded.company.id, a.membership),
              toMembershipId: b.membership.id.value,
            },
          ),
        ]);

        assert.ok(
          (await usableOwnerCount(pool, seeded.company.id, seeded.ownerRole.id)) >= 1,
          "transferOwnership race left no usable owner",
        );
      }

      // Two concurrent SuspendUser calls on the two owners: only one may commit.
      {
        const seeded = await seedOwners(pool, { count: 2, slug: "suspend-race" });
        const owners = ownerRoleReader({ [seeded.company.id]: seeded.ownerRole.id });
        const [a, b] = seeded.owners;

        const results = await Promise.allSettled([
          SuspendUser.execute(
            adapter.userWork,
            adapter.users,
            adapter.memberships,
            owners,
            adapter.sessions,
            fixedClock(T0),
            { userId: a.user.id },
          ),
          SuspendUser.execute(
            adapter.userWork,
            adapter.users,
            adapter.memberships,
            owners,
            adapter.sessions,
            fixedClock(T0),
            { userId: b.user.id },
          ),
        ]);

        assert.equal(
          results.filter((result) => result.status === "fulfilled").length,
          1,
          "exactly one of two concurrent owner suspensions can win",
        );
        assert.equal(await usableOwnerCount(pool, seeded.company.id, seeded.ownerRole.id), 1);
      }
    });
  },
);
