import assert from "node:assert/strict";
import test from "node:test";

import { GetEffectivePermissions, PermissionCatalog } from "../../dist/index.js";
import {
  buildRole,
  createCompanyPermissionRepository,
  createRoleRepository,
} from "./authorization-fakes.mjs";
import { buildMembership, createMembershipRepository } from "./company-fakes.mjs";
import { createEffectivePermissionReader } from "./effective-permission-fakes.mjs";

const CATALOG = new PermissionCatalog([
  { key: "inventory.stock.read" },
  { key: "inventory.stock.transfer" },
  { key: "contability.entry.write" },
  // D21: una clave que la compania necesita para poder revertir sus decisiones.
  { key: "identity.role.manage", disableable: false },
]);

function setup({ memberships = [], roles = [], disabled = [] } = {}) {
  return {
    memberships: createMembershipRepository(memberships),
    roles: createRoleRepository(roles),
    companyPermissions: createCompanyPermissionRepository(disabled),
  };
}

function resolve(world, input = {}) {
  return GetEffectivePermissions.execute(
    world.memberships,
    world.roles,
    world.companyPermissions,
    CATALOG,
    { companyId: "c-1", userId: "u-1", ...input },
  );
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

/** Una compania con un miembro activo y dos roles que se solapan en una clave. */
function aCompany({ membership } = {}) {
  return setup({
    memberships: [
      buildMembership({ companyId: "c-1", userId: "u-1", roleIds: ["r-1", "r-2"], ...membership }),
    ],
    roles: [
      buildRole({
        id: "r-1",
        permissionKeys: ["inventory.stock.read", "inventory.stock.transfer"],
      }),
      buildRole({ id: "r-2", permissionKeys: ["inventory.stock.read", "contability.entry.write"] }),
    ],
  });
}

test("getEffectivePermissions resolves the union of the roles of the active membership", async () => {
  const world = aCompany();

  const { permissions } = await resolve(world);

  assert.deepEqual(permissions.keys(), [
    "contability.entry.write",
    "inventory.stock.read",
    "inventory.stock.transfer",
  ]);
  assert.equal(permissions.companyId.value, "c-1");
  assert.equal(permissions.userId.value, "u-1");
  assert.equal(permissions.membershipId.value, "membership-1");
  assert.equal(permissions.membershipActive, true);
});

test("getEffectivePermissions intersects the union with the catalog", async () => {
  const world = setup({
    memberships: [buildMembership({ companyId: "c-1", userId: "u-1", roleIds: ["r-1"] })],
    // `inventory.stock.retired` ya no esta registrada: el host dejo de registrarla (D28).
    roles: [
      buildRole({ id: "r-1", permissionKeys: ["inventory.stock.read", "inventory.stock.retired"] }),
    ],
  });

  const { permissions } = await resolve(world);

  assert.deepEqual(permissions.keys(), ["inventory.stock.read"]);
  assert.equal(permissions.has("inventory.stock.retired"), false);
});

test("getEffectivePermissions removes the permissions the company disabled", async () => {
  const world = aCompany();
  world.companyPermissions = createCompanyPermissionRepository([
    { companyId: "c-1", permissionKey: "contability.entry.write" },
  ]);

  const { permissions } = await resolve(world);

  assert.deepEqual(permissions.keys(), ["inventory.stock.read", "inventory.stock.transfer"]);
  assert.equal(permissions.has("contability.entry.write"), false);
});

test("a permission disabled in another company does not reach this one", async () => {
  const world = aCompany();
  world.companyPermissions = createCompanyPermissionRepository([
    { companyId: "c-2", permissionKey: "contability.entry.write" },
  ]);

  const { permissions } = await resolve(world);

  assert.equal(permissions.has("contability.entry.write"), true);
});

test("a suspended member resolves to an empty set without reading roles or disabled keys", async () => {
  const world = aCompany({ membership: { status: "suspended" } });

  const { permissions } = await resolve(world);

  assert.deepEqual(permissions.keys(), []);
  assert.equal(permissions.membershipId.value, "membership-1");
  assert.equal(permissions.membershipActive, false);
  assert.equal(world.roles.calls.findByIds, 0);
  assert.equal(world.companyPermissions.calls.listDisabled, 0);
});

test("a removed member resolves to an empty set", async () => {
  const world = aCompany({ membership: { status: "removed" } });

  const { permissions } = await resolve(world);

  assert.deepEqual(permissions.keys(), []);
});

test("a user with no membership in the company resolves to an empty set with no membership id", async () => {
  const world = aCompany();

  const { permissions } = await resolve(world, { userId: "user-2" });

  assert.deepEqual(permissions.keys(), []);
  assert.equal(permissions.membershipId, undefined);
  assert.equal(permissions.membershipActive, false);
  assert.equal(world.roles.calls.findByIds, 0);
  assert.equal(world.companyPermissions.calls.listDisabled, 0);
});

test("a membership with no roles resolves to an empty set without querying roles or permissions", async () => {
  const world = setup({ memberships: [buildMembership({ companyId: "c-1", userId: "u-1" })] });

  const { permissions } = await resolve(world);

  assert.deepEqual(permissions.keys(), []);
  assert.equal(permissions.membershipId.value, "membership-1");
  assert.equal(permissions.membershipActive, true);
  assert.equal(world.roles.calls.findByIds, 0);
  assert.equal(world.companyPermissions.calls.listDisabled, 0);
});

test("getEffectivePermissions reads each port once for a whole request (L11)", async () => {
  const world = aCompany();

  const { permissions } = await resolve(world);
  for (const key of CATALOG.keys()) {
    permissions.has(key);
  }

  assert.equal(world.memberships.calls.findByCompanyAndUser, 1);
  assert.equal(world.roles.calls.findByIds, 1);
  assert.equal(world.companyPermissions.calls.listDisabled, 1);
  assert.equal(world.memberships.calls.listByCompany, 0);
});

test("getEffectivePermissions asks the role repository for this company and these role ids", async () => {
  const world = aCompany();

  await resolve(world);

  assert.deepEqual(world.roles.lastQuery.findByIds, {
    companyId: "c-1",
    roleIds: ["r-1", "r-2"],
  });
});

test("a role of another company with the same id grants nothing", async () => {
  const world = setup({
    memberships: [buildMembership({ companyId: "c-1", userId: "u-1", roleIds: ["r-1"] })],
    // El mismo id, otra compania: los ids no son globales (L15).
    roles: [buildRole({ id: "r-1", companyId: "c-2", permissionKeys: ["identity.role.manage"] })],
  });

  const { permissions } = await resolve(world);

  assert.deepEqual(permissions.keys(), []);
});

test("the context is frozen and its key list is a copy", async () => {
  const world = aCompany();

  const { permissions } = await resolve(world);
  const keys = permissions.keys();

  assert.equal(Object.isFrozen(permissions), true);
  // La misma copia congelada que ya devolvio el catalogo en `PermissionCatalog.keys()`: nadie la
  // puede tocar, asi que no hace falta fabricar una nueva en cada llamada.
  assert.equal(Object.isFrozen(keys), true);
  assert.equal(permissions.keys(), keys);
  assert.throws(() => keys.push("inventory.stock.transfer.everything"), TypeError);
  assert.deepEqual(permissions.keys(), [
    "contability.entry.write",
    "inventory.stock.read",
    "inventory.stock.transfer",
  ]);
});

test("getEffectivePermissions refuses an invalid company or user id instead of defaulting it", async () => {
  const world = aCompany();

  await rejectsWith(resolve(world, { companyId: "" }), "InvalidCompanyIdError");
  await rejectsWith(resolve(world, { companyId: null }), "InvalidCompanyIdError");
  await rejectsWith(resolve(world, { userId: "  " }), "InvalidUserIdError");
});

test("getEffectivePermissions resolves through the aggregate reader in one read", async () => {
  const reader = createEffectivePermissionReader();
  const membership = buildMembership({
    companyId: "c-1",
    userId: "u-1",
    roleIds: ["r-1", "r-2"],
  });

  reader.put({
    membership,
    rolePermissionKeys: [
      "contability.entry.write",
      "inventory.stock.read",
      "inventory.stock.retired",
      "inventory.stock.transfer",
    ],
    effectivePermissionKeys: [
      "contability.entry.write",
      "inventory.stock.read",
      "inventory.stock.transfer",
    ],
  });

  const result = await GetEffectivePermissions.executeWithReader(reader, CATALOG, {
    companyId: "c-1",
    userId: "u-1",
  });

  assert.deepEqual(result.permissions.keys(), [
    "contability.entry.write",
    "inventory.stock.read",
    "inventory.stock.transfer",
  ]);
  assert.deepEqual([...result.rolePermissionKeys].toSorted(), [
    "contability.entry.write",
    "inventory.stock.read",
    "inventory.stock.retired",
    "inventory.stock.transfer",
  ]);
  assert.equal(result.membership.id.value, "membership-1");
  assert.deepEqual(reader.calls, { findByCompanyAndUser: 1 });
  assert.deepEqual(reader.lastQuery.findByCompanyAndUser, {
    companyId: "c-1",
    userId: "u-1",
  });
});

test("getEffectivePermissions with the aggregate reader intersects the host catalog", async () => {
  const reader = createEffectivePermissionReader();

  reader.put({
    membership: buildMembership({ companyId: "c-1", userId: "u-1", roleIds: ["r-1"] }),
    rolePermissionKeys: ["inventory.stock.read", "inventory.stock.unknown"],
    effectivePermissionKeys: ["inventory.stock.read", "inventory.stock.unknown"],
  });

  const { permissions } = await GetEffectivePermissions.executeWithReader(reader, CATALOG, {
    companyId: "c-1",
    userId: "u-1",
  });

  assert.deepEqual(permissions.keys(), ["inventory.stock.read"]);
});

test("getEffectivePermissions with the aggregate reader denies inactive and missing memberships", async () => {
  const reader = createEffectivePermissionReader();
  const membership = buildMembership({
    companyId: "c-1",
    userId: "u-1",
    status: "suspended",
    roleIds: ["r-1"],
  });

  reader.put({
    membership,
    rolePermissionKeys: ["inventory.stock.read"],
    effectivePermissionKeys: ["inventory.stock.read"],
  });

  const inactive = await GetEffectivePermissions.executeWithReader(reader, CATALOG, {
    companyId: "c-1",
    userId: "u-1",
  });

  assert.deepEqual(inactive.permissions.keys(), []);
  assert.equal(inactive.permissions.membershipActive, false);
  assert.deepEqual([...inactive.rolePermissionKeys], []);

  const missing = await GetEffectivePermissions.executeWithReader(reader, CATALOG, {
    companyId: "c-1",
    userId: "user-2",
  });

  assert.deepEqual(missing.permissions.keys(), []);
  assert.equal(missing.membership, null);
  assert.equal(reader.calls.findByCompanyAndUser, 2);
});

test("getEffectivePermissions with the aggregate reader validates ids before reading", async () => {
  const reader = createEffectivePermissionReader();

  await rejectsWith(
    GetEffectivePermissions.executeWithReader(reader, CATALOG, { companyId: "", userId: "u-1" }),
    "InvalidCompanyIdError",
  );
  await rejectsWith(
    GetEffectivePermissions.executeWithReader(reader, CATALOG, { companyId: "c-1", userId: " " }),
    "InvalidUserIdError",
  );
  assert.equal(reader.calls.findByCompanyAndUser, 0);
});
