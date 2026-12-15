import assert from "node:assert/strict";

import {
  ArchiveCompany,
  Login,
  RemoveMember,
  SuspendCompany,
  SuspendMember,
} from "@pazos-dev/identity-core";

import { PASSWORD, adapterOf } from "./helpers/adapter.mjs";
import { integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  T0,
  countWhere,
  fakeHasher,
  fixedClock,
  membershipOf,
  seedCompany,
  seedCredential,
  seedRole,
  seedUser,
} from "./helpers/identity.mjs";

function actorOf(companyId, membership) {
  return {
    companyId,
    userId: membership.userId.value,
    membershipId: membership.id.value,
  };
}

function loginIn(adapter, companyId, email, memberships = adapter.memberships) {
  return Login.execute(
    adapter.userWork,
    adapter.users,
    adapter.credentials,
    memberships,
    adapter.companies,
    adapter.sessions,
    fakeHasher(),
    adapter.tokens,
    adapter.ids,
    fixedClock(T0),
    { email, password: PASSWORD, companyId },
  );
}

async function seedWorld(pool, adapter, { suffix = "a" } = {}) {
  const company = await seedCompany(pool, {
    name: `Company ${suffix}`,
    slug: `company-${suffix}`,
  });
  const ownerRole = await seedRole(pool, {
    companyId: company.id,
    name: "Owner",
    isSystem: true,
  });
  const memberRole = await seedRole(pool, { companyId: company.id, name: "Member" });
  const owner = await seedUser(pool, { email: `owner-${suffix}@example.com` });
  const target = await seedUser(pool, { email: `target-${suffix}@example.com` });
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

  await adapter.memberships.insert(ownerMembership);
  await adapter.memberships.insert(targetMembership);
  await seedCredential(pool, { userId: target.id });

  return { company, ownerRole, owner, target, ownerMembership, targetMembership };
}

integrationTest(
  "login after a committed membership suspension or removal rejects with the named membership error",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const first = await seedWorld(pool, adapter, { suffix: "suspend-first" });

      await SuspendMember.execute(
        adapter.memberships,
        adapter.sessions,
        adapter.companies,
        adapter.companyWork,
        fixedClock(T0),
        {
          companyId: first.company.id,
          ownerRoleId: first.ownerRole.id,
          membershipId: first.targetMembership.id.value,
          actor: actorOf(first.company.id, first.ownerMembership),
        },
      );

      await assert.rejects(
        () => loginIn(adapter, first.company.id, first.target.email),
        (error) => error.name === "NotAMemberOfCompanyError",
      );

      const second = await seedWorld(pool, adapter, { suffix: "remove-first" });

      await RemoveMember.execute(
        adapter.memberships,
        adapter.sessions,
        adapter.companies,
        adapter.companyWork,
        fixedClock(T0),
        {
          companyId: second.company.id,
          ownerRoleId: second.ownerRole.id,
          membershipId: second.targetMembership.id.value,
          actor: actorOf(second.company.id, second.ownerMembership),
        },
      );

      await assert.rejects(
        () => loginIn(adapter, second.company.id, second.target.email),
        (error) => error.name === "NotAMemberOfCompanyError",
      );
      assert.equal(await countWhere(pool, "session", "1 = 1", []), 0);
    });
  },
);

integrationTest(
  "login after a committed company suspension or archive rejects with the named company error",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const suspended = await seedWorld(pool, adapter, { suffix: "suspended" });

      await SuspendCompany.execute(
        adapter.companies,
        adapter.sessions,
        adapter.companyWork,
        fixedClock(T0),
        { companyId: suspended.company.id },
      );

      await assert.rejects(
        () => loginIn(adapter, suspended.company.id, suspended.target.email),
        (error) => error.name === "InactiveCompanyError",
      );

      const archived = await seedWorld(pool, adapter, { suffix: "archived" });

      await ArchiveCompany.execute(
        adapter.companies,
        adapter.sessions,
        adapter.companyWork,
        fixedClock(T0),
        { companyId: archived.company.id },
      );

      await assert.rejects(
        () => loginIn(adapter, archived.company.id, archived.target.email),
        (error) => error.name === "InactiveCompanyError",
      );
      assert.equal(await countWhere(pool, "session", "1 = 1", []), 0);
    });
  },
);

integrationTest(
  "a login that read an active membership never inserts a session after a concurrent suspension commits",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const seeded = await seedWorld(pool, adapter, { suffix: "race" });
      let releaseRead;
      const readHappened = new Promise((resolve) => {
        releaseRead = resolve;
      });
      let allowReadToReturn;
      const readGate = new Promise((resolve) => {
        allowReadToReturn = resolve;
      });
      const memberships = {
        ...adapter.memberships,
        async findByUserAndCompany(companyId, userId) {
          const found = await adapter.memberships.findByUserAndCompany(companyId, userId);

          releaseRead();
          await readGate;
          return found;
        },
      };

      const login = loginIn(adapter, seeded.company.id, seeded.target.email, memberships);

      await readHappened;

      const suspend = SuspendMember.execute(
        adapter.memberships,
        adapter.sessions,
        adapter.companies,
        adapter.companyWork,
        fixedClock(T0),
        {
          companyId: seeded.company.id,
          ownerRoleId: seeded.ownerRole.id,
          membershipId: seeded.targetMembership.id.value,
          actor: actorOf(seeded.company.id, seeded.ownerMembership),
        },
      );

      await new Promise((resolve) => setTimeout(resolve, 150));
      allowReadToReturn();

      const results = await Promise.allSettled([login, suspend]);

      assert.equal(results[1].status, "fulfilled", "the membership suspension completes");
      assert.equal(
        await countWhere(
          pool,
          "session",
          `user_id = $1 and company_id = $2 and revoked_at is null and closed_at is null`,
          [seeded.target.id, seeded.company.id],
        ),
        0,
        "no live session remains for the suspended membership",
      );
    });
  },
);

integrationTest(
  "a login that read an active company never inserts a session after a concurrent company suspension commits",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const seeded = await seedWorld(pool, adapter, { suffix: "company-race" });
      let releaseRead;
      const readHappened = new Promise((resolve) => {
        releaseRead = resolve;
      });
      let allowReadToReturn;
      const readGate = new Promise((resolve) => {
        allowReadToReturn = resolve;
      });
      const companies = {
        ...adapter.companies,
        async findById(companyId) {
          const found = await adapter.companies.findById(companyId);

          releaseRead();
          await readGate;
          return found;
        },
      };

      const login = Login.execute(
        adapter.userWork,
        adapter.users,
        adapter.credentials,
        adapter.memberships,
        companies,
        adapter.sessions,
        fakeHasher(),
        adapter.tokens,
        adapter.ids,
        fixedClock(T0),
        {
          email: seeded.target.email,
          password: PASSWORD,
          companyId: seeded.company.id,
        },
      );

      await readHappened;

      const suspend = SuspendCompany.execute(
        adapter.companies,
        adapter.sessions,
        adapter.companyWork,
        fixedClock(T0),
        { companyId: seeded.company.id },
      );

      await new Promise((resolve) => setTimeout(resolve, 150));
      allowReadToReturn();

      const results = await Promise.allSettled([login, suspend]);

      assert.equal(results[1].status, "fulfilled", "the company suspension completes");
      assert.equal(
        await countWhere(
          pool,
          "session",
          `company_id = $1 and revoked_at is null and closed_at is null`,
          [seeded.company.id],
        ),
        0,
        "no live session remains in the suspended company",
      );
    });
  },
);
