import assert from "node:assert/strict";
import test from "node:test";

import { ActorContextError } from "../../dist/index.js";
import { buildRole } from "./authorization-fakes.mjs";
import { buildMembership } from "./company-fakes.mjs";
import {
  ADMIN_ROLE,
  ADMIN_USER,
  aWorld,
  COMPANY,
  OTHER_COMPANY,
  OWNER_ROLE,
  OWNER_USER,
  READER_ROLE,
  standardMemberships,
  standardRoles,
  WIDE_ROLE,
} from "./role-world.mjs";

/**
 * La guarda del contexto de actor (A2) y las protecciones de A3 en la administracion de roles y del
 * catalogo de la compania.
 *
 * Vive aparte de `role-usecases`, `role-assignment` y `permission-toggle` —que prueban cada caso de uso
 * con su comportamiento— porque las tres comparten las mismas dos invariantes y conviene leerlas juntas:
 * sin actor resuelto no hay escritura, y el ownership no se decide con claves.
 */

const OTHER_OWNER_ROLE = "r-other";

/** Una segunda compania con su propio actor: el contexto de actor es de una compania (A2, D35). */
function twoCompanies(extra = {}) {
  return aWorld({
    ...extra,
    roles: [
      ...standardRoles(),
      buildRole({
        id: OTHER_OWNER_ROLE,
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
        roleIds: [OTHER_OWNER_ROLE],
      }),
    ],
  });
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

test("no role use case runs without the actor context", async () => {
  const world = aWorld();

  for (const call of [
    () => world.create({ actor: null }),
    () => world.update({ actor: null }),
    () => world.remove({ actor: null }),
    () => world.assign({ actor: null }),
    () => world.revoke({ actor: null }),
    () => world.disable({ actor: null }),
    () => world.enable({ actor: null }),
  ]) {
    await assert.rejects(call, (error) => {
      assert.ok(error instanceof ActorContextError);
      assert.equal(error.name, "ActorContextRequiredError");
      return true;
    });
  }

  assert.equal(world.roles.calls.insert, 0);
  assert.equal(world.roles.calls.update, 0);
  assert.equal(world.roles.calls.delete, 0);
  assert.equal(world.memberships.calls.update, 0);
  assert.equal(world.companyPermissions.calls.disable, 0);
  assert.equal(world.companyPermissions.calls.enable, 0);
});

test("no role use case acts with an inactive membership", async () => {
  const suspended = buildMembership({
    id: "m-9",
    companyId: COMPANY,
    userId: "user-9",
    status: "suspended",
    roleIds: [OWNER_ROLE],
  });
  const world = aWorld({ memberships: [...standardMemberships(), suspended] });
  const actor = { companyId: COMPANY, userId: "user-9", membershipId: "m-9" };

  for (const call of [
    () => world.create({ actor }),
    () => world.update({ actor }),
    () => world.remove({ actor }),
    () => world.assign({ actor, roleId: READER_ROLE }),
    () => world.revoke({ actor }),
    () => world.disable({ actor, permissionKey: "inventory.stock.read" }),
    () => world.enable({ actor, permissionKey: "inventory.stock.read" }),
  ]) {
    await rejectsWith(call, "ActorMembershipInactiveError");
  }

  assert.equal(world.roles.calls.insert, 0);
  assert.equal(world.roles.calls.update, 0);
  assert.equal(world.roles.calls.delete, 0);
  assert.equal(world.memberships.calls.update, 0);
});

test("no role use case accepts a context that belongs to another company", async () => {
  const world = twoCompanies();
  // El contexto declara la compania del actor —la otra— y el objetivo es esta: un contexto de otra
  // compania es un contexto de otro inquilino, no un actor anonimo (A2, D35).
  const actor = { companyId: OTHER_COMPANY, userId: "user-9", membershipId: "m-9" };

  for (const call of [
    () => world.create({ actor }),
    () => world.update({ actor }),
    () => world.remove({ actor }),
    () => world.assign({ actor }),
    () => world.revoke({ actor }),
    () => world.disable({ actor }),
    () => world.enable({ actor }),
  ]) {
    await rejectsWith(call, "ActorCompanyMismatchError");
  }

  assert.equal(world.memberships.calls.update, 0);
});

test("no role use case accepts a membership id that is not the membership of the actor", async () => {
  const world = aWorld();
  // `m-2` es del admin: declararla con el usuario del owner no identifica al owner (A2, L15).
  const actor = { companyId: COMPANY, userId: OWNER_USER, membershipId: "m-2" };

  for (const call of [
    () => world.create({ actor }),
    () => world.update({ actor }),
    () => world.remove({ actor }),
    () => world.assign({ actor, roleId: READER_ROLE }),
    () => world.disable({ actor, permissionKey: "inventory.stock.read" }),
  ]) {
    await rejectsWith(call, "ActorMembershipNotFoundError");
  }

  assert.equal(world.memberships.calls.update, 0);
});

test("createRole refuses keys the actor does not hold", async () => {
  const world = aWorld();

  // A2/D23: crear el rol con el conjunto ajeno es la primera mitad de la escalada; la segunda es
  // asignarlo sin que ninguna guarda de asignacion mire de donde salieron las claves.
  await rejectsWith(
    world.create({
      actorUserId: ADMIN_USER,
      permissionKeys: ["inventory.stock.read", "contability.entry.write"],
    }),
    "RoleEscalationDeniedError",
  );
  assert.equal(world.roles.calls.insert, 0);
  assert.equal(world.roles.size(), standardRoles().length);
});

test("createRole resolves the actor inside the company lock", async () => {
  const world = aWorld();

  await world.create({ permissionKeys: ["inventory.stock.read"] });

  // La guarda se evalua con la compania bloqueada: primero el bloqueo y despues la lectura del actor.
  assert.deepEqual(world.journal, [
    `lock:${COMPANY}`,
    "membership.findByCompanyAndUser",
    `unlock:${COMPANY}`,
  ]);
  assert.equal(world.roles.calls.insert, 1);
  assert.equal(world.unitOfWork.calls.runLocked, 1);
});

test("a refused createRole writes nothing and still holds the company lock", async () => {
  const world = aWorld();

  await rejectsWith(
    world.create({ actorUserId: ADMIN_USER, permissionKeys: ["inventory.stock.transfer"] }),
    "RoleEscalationDeniedError",
  );

  assert.deepEqual(world.journal, [
    `lock:${COMPANY}`,
    "membership.findByCompanyAndUser",
    `unlock:${COMPANY}`,
  ]);
  assert.equal(world.roles.calls.insert, 0);
});

test("deleteRole refuses the ownership role even when it is not marked as a system role", async () => {
  const ownership = buildRole({
    id: "r-ownership",
    companyId: COMPANY,
    name: "dueno",
    permissionKeys: [],
  });
  const world = aWorld({ roles: [...standardRoles(), ownership] });

  await rejectsWith(
    world.remove({ roleId: "r-ownership", ownerRoleId: "r-ownership" }),
    "OwnershipRoleNotDeletableError",
  );
  assert.equal(world.roles.calls.delete, 0);
  assert.notEqual(world.roles.byId("r-ownership"), null);
});

test("deleteRole refuses a role whose keys the actor does not hold", async () => {
  const world = aWorld();

  // A2/D23: borrar el rol que concede la clave que no se tiene es disponer del acceso de otro.
  await rejectsWith(
    world.remove({ actorUserId: ADMIN_USER, roleId: WIDE_ROLE }),
    "RoleEscalationDeniedError",
  );
  assert.equal(world.roles.calls.delete, 0);
  assert.notEqual(world.roles.byId(WIDE_ROLE), null);
});

test("updateRolePermissions refuses the ownership role even when it is not a system role", async () => {
  const ownership = buildRole({
    id: "r-ownership",
    companyId: COMPANY,
    name: "dueno",
    permissionKeys: [],
  });
  const world = aWorld({ roles: [...standardRoles(), ownership] });

  await rejectsWith(
    world.update({ roleId: "r-ownership", ownerRoleId: "r-ownership", permissionKeys: [] }),
    "OwnershipRoleNotEditableError",
  );
  await rejectsWith(
    world.update({ roleId: "r-ownership", ownerRoleId: "r-ownership", name: "otro" }),
    "OwnershipRoleNotEditableError",
  );
  assert.equal(world.roles.calls.update, 0);
});

test("disablePermission refuses a key the actor does not hold", async () => {
  const world = aWorld();

  // A2/D23: desactivar una clave que no se tiene apaga el acceso de otro desde un conjunto que no la
  // alcanza. La negativa tiene nombre propio porque no es la guarda `disableable` de D21.
  await rejectsWith(
    world.disable({ actorUserId: ADMIN_USER, permissionKey: "inventory.stock.transfer" }),
    "PermissionEscalationDeniedError",
  );
  assert.equal(world.companyPermissions.calls.disable, 0);
});

test("enablePermission refuses a key the actor does not hold", async () => {
  const world = aWorld();

  await rejectsWith(
    world.enable({ actorUserId: ADMIN_USER, permissionKey: "contability.entry.write" }),
    "PermissionEscalationDeniedError",
  );
  assert.equal(world.companyPermissions.calls.enable, 0);
});

test("permission toggles run inside the company lock", async () => {
  const world = aWorld();

  await world.disable({ permissionKey: "inventory.stock.read" });

  // S2: la guarda se evalua con la compania bloqueada; sin bloqueo dos decisiones de catalogo
  // concurrentes se cruzan con la resolucion de permisos que las lee.
  assert.deepEqual(world.journal, [
    `lock:${COMPANY}`,
    "membership.findByCompanyAndUser",
    `unlock:${COMPANY}`,
  ]);
  assert.deepEqual(world.unitOfWork.locks, [COMPANY]);
});

test("updateRolePermissions resolves the actor and the role under the lock", async () => {
  const world = aWorld();

  await world.update({ roleId: ADMIN_ROLE, permissionKeys: [] });

  assert.deepEqual(world.journal, [
    `lock:${COMPANY}`,
    "membership.findByCompanyAndUser",
    `unlock:${COMPANY}`,
  ]);
  assert.deepEqual(world.unitOfWork.locks, [COMPANY]);
});
