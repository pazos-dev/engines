import assert from "node:assert/strict";

import {
  CompanyId,
  ListSessions,
  Membership,
  MembershipId,
  Role,
  RoleId,
  UserId,
} from "@pazos-dev/identity-core";

import {
  PgCompanyUnitOfWork,
  PgDatabase,
  PgMembershipRepository,
  PgRoleRepository,
  PgSessionRepository,
} from "../dist/index.js";
import { integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  SESSION_MAX_LIFETIME_MS,
  SESSION_TTL_MS,
  at,
  companyIdOf,
  seedCompany,
  seedMembership,
  seedPermission,
  seedRole,
  seedUser,
  sessionOf,
  userIdOf,
} from "./helpers/identity.mjs";

const OLD = "2020-01-01T00:00:00.000Z";

function membershipOf({ id, companyId, userId, status, roleIds }) {
  return new Membership({
    id: new MembershipId(id),
    companyId: new CompanyId(companyId),
    userId: new UserId(userId),
    ...(status === undefined ? {} : { status }),
    roleIds: roleIds.map((roleId) => new RoleId(roleId)),
  });
}

async function rolesOf(pool, companyId, membershipId) {
  const { rows } = await pool.query(
    `select role_id, created_at from membership_role
      where company_id = $1 and membership_id = $2
      order by role_id`,
    [companyId, membershipId],
  );

  return rows;
}

async function permissionsOf(pool, companyId, roleId) {
  const { rows } = await pool.query(
    `select permission_key, created_at from role_permission
      where company_id = $1 and role_id = $2
      order by permission_key`,
    [companyId, roleId],
  );

  return rows;
}

integrationTest(
  "membership update diffs membership_role for add, remove, mixed and empty sets",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const database = new PgDatabase(pool);
      const memberships = new PgMembershipRepository(database);
      const company = await seedCompany(pool);
      const user = await seedUser(pool);
      const other = await seedUser(pool, { email: "beto@example.com" });
      const membership = await seedMembership(pool, {
        companyId: company.id,
        userId: user.id,
      });
      const otherMembership = await seedMembership(pool, {
        companyId: company.id,
        userId: other.id,
      });
      const [r1, r2, r3, r4] = await Promise.all([
        seedRole(pool, { companyId: company.id, name: "R1" }),
        seedRole(pool, { companyId: company.id, name: "R2" }),
        seedRole(pool, { companyId: company.id, name: "R3" }),
        seedRole(pool, { companyId: company.id, name: "R4" }),
      ]);

      await pool.query(
        `insert into membership_role (company_id, membership_id, role_id, created_at)
         values ($1, $2, $3, $4), ($1, $2, $5, $4), ($1, $6, $7, $4)`,
        [company.id, membership.id, r1.id, OLD, r2.id, otherMembership.id, r4.id],
      );

      await memberships.update(
        membershipOf({
          id: membership.id,
          companyId: company.id,
          userId: user.id,
          roleIds: [r1.id, r3.id],
        }),
      );

      const mixedAdd = await rolesOf(pool, company.id, membership.id);

      assert.deepEqual(mixedAdd.map((row) => row.role_id).toSorted(), [r1.id, r3.id].toSorted());
      assert.equal(
        mixedAdd.find((row) => row.role_id === r1.id).created_at.toISOString(),
        OLD,
        "the row kept by the diff was not deleted and reinserted",
      );
      assert.notEqual(
        mixedAdd.find((row) => row.role_id === r3.id).created_at.toISOString(),
        OLD,
        "the added role is a new row",
      );
      assert.deepEqual(
        (await rolesOf(pool, company.id, otherMembership.id)).map((row) => row.role_id),
        [r4.id],
        "another membership's roles are untouched",
      );

      await memberships.update(
        membershipOf({
          id: membership.id,
          companyId: company.id,
          userId: user.id,
          status: "suspended",
          roleIds: [r2.id, r3.id],
        }),
      );
      const mixed = await rolesOf(pool, company.id, membership.id);

      assert.deepEqual(mixed.map((row) => row.role_id).toSorted(), [r2.id, r3.id].toSorted());
      assert.equal(
        mixed.find((row) => row.role_id === r3.id).created_at.toISOString(),
        mixedAdd.find((row) => row.role_id === r3.id).created_at.toISOString(),
        "the surviving role keeps its original row",
      );

      const { rows: statusRows } = await pool.query(
        "select status from membership where company_id = $1 and id = $2",
        [company.id, membership.id],
      );
      assert.equal(statusRows[0].status, "suspended");

      await memberships.update(
        membershipOf({
          id: membership.id,
          companyId: company.id,
          userId: user.id,
          status: "suspended",
          roleIds: [r3.id],
        }),
      );
      const removed = await rolesOf(pool, company.id, membership.id);

      assert.deepEqual(
        removed.map((row) => row.role_id),
        [r3.id],
      );
      assert.equal(
        removed.find((row) => row.role_id === r3.id).created_at.toISOString(),
        mixed.find((row) => row.role_id === r3.id).created_at.toISOString(),
        "removing one role keeps the untouched one's row",
      );

      await memberships.update(
        membershipOf({
          id: membership.id,
          companyId: company.id,
          userId: user.id,
          status: "suspended",
          roleIds: [],
        }),
      );
      assert.deepEqual(await rolesOf(pool, company.id, membership.id), []);
      assert.deepEqual(
        (await rolesOf(pool, company.id, otherMembership.id)).map((row) => row.role_id),
        [r4.id],
      );

      await memberships.update(
        membershipOf({
          id: membership.id,
          companyId: company.id,
          userId: user.id,
          status: "suspended",
          roleIds: [r2.id],
        }),
      );
      assert.deepEqual(
        (await rolesOf(pool, company.id, membership.id)).map((row) => row.role_id),
        [r2.id],
        "adding back to an empty set works",
      );
    });
  },
);

integrationTest(
  "role update diffs role_permission for add, remove, mixed and empty sets",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const database = new PgDatabase(pool);
      const roles = new PgRoleRepository(database);
      const company = await seedCompany(pool);
      const keys = ["p.a", "p.b", "p.c", "p.d"];

      for (const key of keys) {
        await seedPermission(pool, key);
      }

      const role = await seedRole(pool, { companyId: company.id, name: "Analyst" });
      const otherRole = await seedRole(pool, { companyId: company.id, name: "Other" });
      await pool.query(
        `insert into role_permission (company_id, role_id, permission_key, created_at)
         values ($1, $2, 'p.a', $3), ($1, $2, 'p.b', $3), ($1, $4, 'p.d', $3)`,
        [company.id, role.id, OLD, otherRole.id],
      );

      const roleOf = (permissionKeys, isSystem = false) =>
        new Role({
          id: new RoleId(role.id),
          companyId: new CompanyId(company.id),
          name: "Analyst",
          isSystem,
          permissionKeys,
        });

      await roles.update(roleOf(["p.a", "p.c"], true));
      const first = await permissionsOf(pool, company.id, role.id);

      assert.deepEqual(first.map((row) => row.permission_key).toSorted(), ["p.a", "p.c"]);
      assert.equal(
        first.find((row) => row.permission_key === "p.a").created_at.toISOString(),
        OLD,
        "the kept permission row is not rewritten",
      );
      assert.notEqual(
        first.find((row) => row.permission_key === "p.c").created_at.toISOString(),
        OLD,
      );
      assert.deepEqual(
        (await permissionsOf(pool, company.id, otherRole.id)).map((row) => row.permission_key),
        ["p.d"],
        "another role's permissions are untouched",
      );
      const storedRole = await roles.findById(companyIdOf(company.id), new RoleId(role.id));
      assert.equal(storedRole?.isSystem, true, "the role row itself is updated");

      await roles.update(roleOf(["p.c"]));
      assert.deepEqual(
        (await permissionsOf(pool, company.id, role.id)).map((row) => row.permission_key),
        ["p.c"],
        "removing a permission keeps the others",
      );

      await roles.update(roleOf(["p.b", "p.c"]));
      const mixed = await permissionsOf(pool, company.id, role.id);

      assert.deepEqual(mixed.map((row) => row.permission_key).toSorted(), ["p.b", "p.c"]);
      assert.equal(
        mixed.find((row) => row.permission_key === "p.c").created_at.toISOString(),
        first.find((row) => row.permission_key === "p.c").created_at.toISOString(),
        "the surviving permission row keeps its original row",
      );

      await roles.update(roleOf([]));
      assert.deepEqual(await permissionsOf(pool, company.id, role.id), []);
      assert.deepEqual(
        (await permissionsOf(pool, company.id, otherRole.id)).map((row) => row.permission_key),
        ["p.d"],
      );

      await roles.update(roleOf(["p.a"]));
      assert.deepEqual(
        (await permissionsOf(pool, company.id, role.id)).map((row) => row.permission_key),
        ["p.a"],
        "adding back to an empty set works",
      );
    });
  },
);

integrationTest(
  "incremental child updates run in the caller transaction and roll back with it",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const database = new PgDatabase(pool);
      const memberships = new PgMembershipRepository(database);
      const roles = new PgRoleRepository(database);
      const unitOfWork = new PgCompanyUnitOfWork(database);
      const company = await seedCompany(pool);
      const user = await seedUser(pool);
      const membership = await seedMembership(pool, {
        companyId: company.id,
        userId: user.id,
      });
      const [r1, r2] = await Promise.all([
        seedRole(pool, { companyId: company.id, name: "R1" }),
        seedRole(pool, { companyId: company.id, name: "R2" }),
      ]);

      await seedPermission(pool, "p.a");
      await seedPermission(pool, "p.b");
      const role = await seedRole(pool, {
        companyId: company.id,
        name: "R3",
        permissionKeys: ["p.a"],
      });
      await pool.query(
        `insert into membership_role (company_id, membership_id, role_id) values ($1, $2, $3)`,
        [company.id, membership.id, r1.id],
      );

      await assert.rejects(
        () =>
          unitOfWork.run(async () => {
            await memberships.update(
              membershipOf({
                id: membership.id,
                companyId: company.id,
                userId: user.id,
                roleIds: [r2.id],
              }),
            );
            await roles.update(
              new Role({
                id: new RoleId(role.id),
                companyId: new CompanyId(company.id),
                name: "R3",
                permissionKeys: ["p.b"],
              }),
            );
            throw new Error("rollback the child updates");
          }),
        /rollback the child updates/,
      );

      assert.deepEqual(
        (await rolesOf(pool, company.id, membership.id)).map((row) => row.role_id),
        [r1.id],
      );
      assert.deepEqual(
        (await permissionsOf(pool, company.id, role.id)).map((row) => row.permission_key),
        ["p.a"],
      );
    });
  },
);

integrationTest(
  "session listing is bounded and ordered deterministically by the adapter",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const database = new PgDatabase(pool);
      const sessions = new PgSessionRepository(database);
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { companyId: company.id });
      const userId = userIdOf(user.id);
      const created = [];

      for (let index = 0; index < 25; index += 1) {
        const session = sessionOf({
          userId: user.id,
          companyId: company.id,
          tokenHash: `sha256:${String(index).padStart(64, "0")}`,
          issuedAt: at(index * 1000),
          expiresAt: at(index * 1000 + SESSION_TTL_MS),
          absoluteExpiresAt: at(index * 1000 + SESSION_MAX_LIFETIME_MS),
        });

        created.push(session);
        await sessions.insert(session);
      }

      const page = await sessions.listActiveByUser(userId, at(60_000), { limit: 3, offset: 2 });

      assert.deepEqual(
        page.map((session) => session.id.value),
        [created[22].id.value, created[21].id.value, created[20].id.value],
        "newest first, with the offset applied and the limit enforced",
      );

      const defaultPage = await sessions.listActiveByUser(userId, at(60_000), {});
      assert.equal(defaultPage.length, 20, "a page request defaults to the documented maximum");
      assert.equal(defaultPage[0].id.value, created[24].id.value);

      const all = await sessions.listActiveByUser(userId, at(60_000));
      assert.equal(all.length, 25, "omitting the page keeps the internal full read");

      const listed = await ListSessions.execute(
        sessions,
        { now: () => at(60_000) },
        {
          userId: user.id,
          limit: 2,
          offset: 1,
        },
      );

      assert.deepEqual(
        listed.sessions.map((session) => session.id.value),
        [created[23].id.value, created[22].id.value],
      );

      await assert.rejects(
        () => sessions.listActiveByUser(userId, at(60_000), { limit: 101, offset: 0 }),
        (error) => {
          assert.equal(error.name, "InvalidSessionPageLimitError");
          return true;
        },
      );
    });
  },
);

integrationTest(
  "session listing breaks equal issue instants by descending id in the adapter",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const database = new PgDatabase(pool);
      const sessions = new PgSessionRepository(database);
      const company = await seedCompany(pool);
      const user = await seedUser(pool, { companyId: company.id });
      const ids = ["00000000-0000-4000-8000-000000000002", "00000000-0000-4000-8000-000000000001"];

      for (const [index, id] of ids.entries()) {
        await sessions.insert(
          sessionOf({
            id,
            userId: user.id,
            companyId: company.id,
            tokenHash: `sha256:${String(index + 1).padStart(64, "0")}`,
            issuedAt: at(1000),
            expiresAt: at(1000 + SESSION_TTL_MS),
            absoluteExpiresAt: at(1000 + SESSION_MAX_LIFETIME_MS),
          }),
        );
      }

      const page = await sessions.listActiveByUser(userIdOf(user.id), at(2000), {
        limit: 2,
        offset: 0,
      });

      assert.deepEqual(
        page.map((session) => session.id.value),
        [ids[0], ids[1]],
      );
    });
  },
);
