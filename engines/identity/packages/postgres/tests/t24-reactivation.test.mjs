import assert from "node:assert/strict";

import {
  CompanyId,
  PermissionCatalog,
  ReactivateCompany,
  ReactivateMember,
} from "@pazos-dev/identity-core";

import { PgAuditWriter } from "../dist/index.js";
import { adapterOf } from "./helpers/adapter.mjs";
import { integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  T0,
  fixedClock,
  membershipOf,
  seedCompany,
  seedPermission,
  seedRole,
  seedUser,
} from "./helpers/identity.mjs";

const WRITE = "identity.company.settings.write";

integrationTest("ReactivateCompany moves suspended to active with accepted audit", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const catalog = new PermissionCatalog([{ key: WRITE, disableable: false }]);
    const adapter = adapterOf(pool, { catalog });
    const writer = new PgAuditWriter(adapter.database);
    const company = await seedCompany(pool);
    const user = await seedUser(pool, { email: "reactivator@example.com" });
    await seedPermission(pool, WRITE);
    const role = await seedRole(pool, {
      companyId: company.id,
      name: "Owner",
      isSystem: true,
      permissionKeys: [WRITE],
    });
    const membership = membershipOf({
      companyId: company.id,
      userId: user.id,
      roleIds: [role.id],
    });

    await adapter.memberships.insert(membership);
    await pool.query("update company set status = 'suspended' where id = $1", [company.id]);

    const actor = {
      companyId: company.id,
      userId: user.id,
      membershipId: membership.id.value,
    };
    const run = (input) =>
      ReactivateCompany.execute(
        adapter.companies,
        adapter.memberships,
        adapter.users,
        adapter.roles,
        adapter.companyPermissions,
        catalog,
        adapter.companyWork,
        fixedClock(T0),
        { companyId: company.id, actor, ...input },
        writer,
        adapter.owners,
      );

    const result = await run({ correlationId: "corr-company" });

    assert.equal(result.company.status, "active");
    assert.equal((await adapter.companies.findById(new CompanyId(company.id)))?.status, "active");

    await assert.rejects(
      () => run({ correlationId: "corr-denied" }),
      (error) => error.name === "CompanyTransitionError",
    );

    const { rows } = await pool.query(
      "select action, result, correlation_id, actor_user_id from security_audit where action = 'company.reactivated' order by id",
    );
    assert.equal(rows.length, 2);
    assert.equal(rows[0].result, "accepted");
    assert.equal(rows[0].correlation_id, "corr-company");
    assert.equal(rows[0].actor_user_id, user.id);
    assert.equal(rows[1].result, "rejected");
    assert.equal(rows[1].correlation_id, "corr-denied");
  });
});

integrationTest(
  "ReactivateMember moves suspended to active under the lock and audits it",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const writer = new PgAuditWriter(adapter.database);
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
        status: "suspended",
      });

      await adapter.memberships.insert(ownerMembership);
      await adapter.memberships.insert(targetMembership);

      const result = await ReactivateMember.execute(
        adapter.memberships,
        adapter.companies,
        adapter.companyWork,
        fixedClock(T0),
        {
          companyId: company.id,
          ownerRoleId: ownerRole.id,
          membershipId: targetMembership.id.value,
          actor: {
            companyId: company.id,
            userId: owner.id,
            membershipId: ownerMembership.id.value,
          },
          correlationId: "corr-member",
        },
        writer,
        adapter.users,
      );

      assert.equal(result.membership.status, "active");
      const stored = await adapter.memberships.findById(
        new CompanyId(company.id),
        targetMembership.id,
      );
      assert.equal(stored?.status, "active");

      const { rows } = await pool.query(
        "select action, result, resource_id from security_audit where action = 'member.reactivated'",
      );
      assert.equal(rows.length, 1);
      assert.equal(rows[0].result, "accepted");
      assert.equal(rows[0].resource_id, targetMembership.id.value);
    });
  },
);

integrationTest("ReactivateMember refuses a suspended company", async () => {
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
    const ownerMembership = membershipOf({
      companyId: company.id,
      userId: owner.id,
      roleIds: [ownerRole.id],
    });
    const targetMembership = membershipOf({
      companyId: company.id,
      userId: target.id,
      status: "suspended",
    });

    await adapter.memberships.insert(ownerMembership);
    await adapter.memberships.insert(targetMembership);
    await pool.query("update company set status = 'suspended' where id = $1", [company.id]);

    await assert.rejects(
      () =>
        ReactivateMember.execute(
          adapter.memberships,
          adapter.companies,
          adapter.companyWork,
          fixedClock(T0),
          {
            companyId: company.id,
            ownerRoleId: ownerRole.id,
            membershipId: targetMembership.id.value,
            actor: {
              companyId: company.id,
              userId: owner.id,
              membershipId: ownerMembership.id.value,
            },
          },
        ),
      (error) => error.name === "CompanyNotActiveError",
    );
    assert.equal(
      await adapter.memberships
        .findById(new CompanyId(company.id), targetMembership.id)
        .then((m) => m?.status),
      "suspended",
    );
  });
});
