import assert from "node:assert/strict";

import { GetEffectivePermissions, PermissionCatalog } from "@pazos-dev/identity-core";

import {
  PgCompanyPermissionRepository,
  PgDatabase,
  PgEffectivePermissionReader,
  PgMembershipRepository,
  PgRoleRepository,
} from "../dist/index.js";
import { integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  companyIdOf,
  membershipOf,
  seedCompany,
  seedPermission,
  seedRole,
  seedUser,
  userIdOf,
} from "./helpers/identity.mjs";

const CATALOG = new PermissionCatalog([
  { key: "inventory.stock.read" },
  { key: "inventory.stock.transfer" },
  { key: "contability.entry.write" },
]);

integrationTest(
  "the aggregate reader matches the per-port resolution with roles, disabled and retired keys",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const database = new PgDatabase(pool);
      const reader = new PgEffectivePermissionReader(database);
      const memberships = new PgMembershipRepository(database);
      const roles = new PgRoleRepository(database);
      const companyPermissions = new PgCompanyPermissionRepository(database);
      const company = await seedCompany(pool);
      const other = await seedCompany(pool, { name: "Other", slug: "other" });
      const user = await seedUser(pool);

      for (const key of [
        "inventory.stock.read",
        "inventory.stock.transfer",
        "contability.entry.write",
      ]) {
        await seedPermission(pool, key);
      }

      await seedPermission(pool, "identity.legacy.read");
      await pool.query("update permission set status = 'retired' where key = $1", [
        "identity.legacy.read",
      ]);

      const first = await seedRole(pool, {
        companyId: company.id,
        name: "Reader",
        permissionKeys: [
          "inventory.stock.read",
          "inventory.stock.transfer",
          "identity.legacy.read",
        ],
      });
      const second = await seedRole(pool, {
        companyId: company.id,
        name: "Writer",
        permissionKeys: ["inventory.stock.read", "contability.entry.write"],
      });
      const membership = membershipOf({
        companyId: company.id,
        userId: user.id,
        roleIds: [first.id, second.id],
      });

      await memberships.insert(membership);
      await pool.query(
        `insert into company_disabled_permission (company_id, permission_key) values ($1, $2)`,
        [company.id, "contability.entry.write"],
      );
      await pool.query(
        `insert into company_disabled_permission (company_id, permission_key) values ($1, $2)`,
        [other.id, "inventory.stock.read"],
      );

      const input = { companyId: company.id, userId: user.id };
      const previous = await GetEffectivePermissions.execute(
        memberships,
        roles,
        companyPermissions,
        CATALOG,
        input,
      );
      const aggregate = await GetEffectivePermissions.executeWithReader(reader, CATALOG, input);

      assert.deepEqual(aggregate.permissions.keys(), [
        "inventory.stock.read",
        "inventory.stock.transfer",
      ]);
      assert.deepEqual(aggregate.permissions.keys(), previous.permissions.keys());
      assert.equal(aggregate.membership.id.value, previous.membership.id.value);
      assert.deepEqual(
        [...aggregate.rolePermissionKeys].toSorted(),
        [...previous.rolePermissionKeys].toSorted(),
        "the raw role union still includes disabled and retired assignments",
      );

      const projection = await reader.findByCompanyAndUser(
        companyIdOf(company.id),
        userIdOf(user.id),
      );

      assert.deepEqual(projection.rolePermissionKeys, [
        "contability.entry.write",
        "identity.legacy.read",
        "inventory.stock.read",
        "inventory.stock.transfer",
      ]);
      assert.deepEqual(projection.effectivePermissionKeys, [
        "inventory.stock.read",
        "inventory.stock.transfer",
      ]);

      const permissiveCatalog = new PermissionCatalog([
        ...CATALOG.keys().map((key) => ({ key })),
        { key: "identity.legacy.read" },
      ]);
      const retiredGuard = await GetEffectivePermissions.executeWithReader(
        reader,
        permissiveCatalog,
        input,
      );

      assert.equal(
        retiredGuard.permissions.has("identity.legacy.read"),
        false,
        "a retired permission row does not grant even if a host catalog still names it",
      );
      assert.equal(
        await reader.findByCompanyAndUser(companyIdOf(company.id), userIdOf(other.id)),
        null,
      );
    });
  },
);

integrationTest(
  "the aggregate projection resolves effective permissions in one round trip",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const database = new PgDatabase(pool);
      const reader = new PgEffectivePermissionReader(database);
      const memberships = new PgMembershipRepository(database);
      const roles = new PgRoleRepository(database);
      const companyPermissions = new PgCompanyPermissionRepository(database);
      const company = await seedCompany(pool);
      const user = await seedUser(pool);

      await seedPermission(pool, "inventory.stock.read");
      const role = await seedRole(pool, {
        companyId: company.id,
        name: "Reader",
        permissionKeys: ["inventory.stock.read"],
      });

      await memberships.insert(
        membershipOf({ companyId: company.id, userId: user.id, roleIds: [role.id] }),
      );

      let queries = 0;
      const query = database.query.bind(database);

      database.query = (text, values) => {
        queries += 1;
        return query(text, values);
      };

      const input = { companyId: company.id, userId: user.id };
      const result = await GetEffectivePermissions.executeWithReader(reader, CATALOG, input);

      assert.deepEqual(result.permissions.keys(), ["inventory.stock.read"]);
      assert.equal(queries, 1, "the aggregate projection is a single SQL statement");

      queries = 0;
      await GetEffectivePermissions.execute(memberships, roles, companyPermissions, CATALOG, input);
      assert.equal(queries, 3, "the per-port resolution still takes three reads");
    });
  },
);
