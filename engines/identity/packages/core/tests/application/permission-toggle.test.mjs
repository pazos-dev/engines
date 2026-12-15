import assert from "node:assert/strict";
import test from "node:test";

import { GetEffectivePermissions, PermissionManagementError } from "../../dist/index.js";
import { buildMembership } from "./company-fakes.mjs";
import { buildRole } from "./authorization-fakes.mjs";
import {
  ADMIN_USER,
  aWorld,
  CATALOG,
  COMPANY,
  OTHER_COMPANY,
  READER_ROLE,
  standardMemberships,
  standardRoles,
} from "./role-world.mjs";

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

function resolve(world, userId = ADMIN_USER, companyId = COMPANY) {
  return GetEffectivePermissions.execute(
    world.memberships,
    world.roles,
    world.companyPermissions,
    CATALOG,
    { companyId, userId },
  );
}

test("disablePermission records the key as disabled for that company", async () => {
  const world = aWorld();

  const { permissionKey } = await world.disable({ permissionKey: "inventory.stock.read" });

  assert.equal(permissionKey.value, "inventory.stock.read");
  assert.deepEqual(world.companyPermissions.disabled({ value: COMPANY }), ["inventory.stock.read"]);
  assert.equal(world.companyPermissions.calls.disable, 1);
});

test("a disabled key stops granting while the role still has it assigned", async () => {
  const world = aWorld();

  // El admin tiene `inventory.stock.read` por su rol, y la compania lo desactiva (D21).
  const before = await resolve(world);
  assert.equal(before.permissions.has("inventory.stock.read"), true);

  await world.disable({ permissionKey: "inventory.stock.read" });

  const after = await resolve(world);
  assert.equal(after.permissions.has("inventory.stock.read"), false);
  // Desactivar no borra la asignacion: el rol sigue nombrando la clave y no se borro ningun rol.
  assert.deepEqual(world.roles.byId(READER_ROLE).permissionKeys, ["inventory.stock.read"]);
  assert.equal(world.roles.calls.delete, 0);
  assert.equal(world.roles.calls.update, 0);
});

test("enablePermission restores a disabled key without losing the assignment", async () => {
  const world = aWorld();

  await world.disable({ permissionKey: "inventory.stock.read" });
  assert.equal((await resolve(world)).permissions.has("inventory.stock.read"), false);

  await world.enable({ permissionKey: "inventory.stock.read" });

  assert.equal((await resolve(world)).permissions.has("inventory.stock.read"), true);
  assert.deepEqual(world.companyPermissions.disabled({ value: COMPANY }), []);
  assert.deepEqual(world.roles.byId(READER_ROLE).permissionKeys, ["inventory.stock.read"]);
});

test("enablePermission on a key that was never disabled is a no-op", async () => {
  const world = aWorld();

  const { permissionKey } = await world.enable({ permissionKey: "inventory.stock.transfer" });

  assert.equal(permissionKey.value, "inventory.stock.transfer");
  assert.deepEqual(world.companyPermissions.disabled({ value: COMPANY }), []);
});

test("disablePermission refuses a key the host protected from being disabled", async () => {
  const world = aWorld();

  await assert.rejects(world.disable({ permissionKey: "identity.role.manage" }), (error) => {
    // D21: sin `identity.role.manage` la compania no podria revertir sus propias decisiones.
    assert.ok(error instanceof PermissionManagementError);
    assert.equal(error.name, "PermissionNotDisableableError");
    assert.match(error.message, /identity\.role\.manage/);
    return true;
  });
  assert.equal(world.companyPermissions.calls.disable, 0);
  assert.deepEqual(world.companyPermissions.disabled({ value: COMPANY }), []);
});

test("disablePermission refuses a key the catalog does not register", async () => {
  const world = aWorld();

  await rejectsWith(
    world.disable({ permissionKey: "inventory.stock.nope" }),
    "UnknownPermissionKeyError",
  );
  assert.equal(world.companyPermissions.calls.disable, 0);
});

test("enablePermission refuses a key the catalog does not register", async () => {
  const world = aWorld();

  await rejectsWith(
    world.enable({ permissionKey: "inventory.stock.nope" }),
    "UnknownPermissionKeyError",
  );
  assert.equal(world.companyPermissions.calls.enable, 0);
});

test("a disabled key in one company does not reach another one", async () => {
  const world = aWorld({
    roles: [
      ...standardRoles(),
      buildRole({
        id: "r-other",
        companyId: OTHER_COMPANY,
        name: "owner",
        permissionKeys: ["inventory.stock.read"],
      }),
    ],
    memberships: [
      ...standardMemberships(),
      buildMembership({
        id: "m-9",
        companyId: OTHER_COMPANY,
        userId: "user-9",
        roleIds: ["r-other"],
      }),
    ],
  });

  await world.disable({
    permissionKey: "inventory.stock.read",
    companyId: OTHER_COMPANY,
    actorUserId: "user-9",
  });

  assert.deepEqual(world.companyPermissions.disabled({ value: COMPANY }), []);
  assert.equal((await resolve(world)).permissions.has("inventory.stock.read"), true);
});
