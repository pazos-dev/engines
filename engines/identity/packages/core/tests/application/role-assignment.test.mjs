import assert from "node:assert/strict";
import test from "node:test";

import { RoleManagementError } from "../../dist/index.js";
import { buildRole } from "./authorization-fakes.mjs";
import { buildMembership, createBarrier } from "./company-fakes.mjs";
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
} from "./role-world.mjs";

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

test("assignRole assigns the role to the membership and persists it", async () => {
  const world = aWorld();

  const { membership } = await world.assign({ membershipId: "m-2", roleId: READER_ROLE });

  assert.deepEqual(
    membership.roleIds.map((roleId) => roleId.value),
    [ADMIN_ROLE, READER_ROLE],
  );
  assert.deepEqual(
    world.memberships.byId("m-2").roleIds.map((roleId) => roleId.value),
    [ADMIN_ROLE, READER_ROLE],
  );
  assert.equal(world.memberships.calls.update, 1);
});

test("assignRole assigns a role whose keys are all inside the set of the actor", async () => {
  const world = aWorld();

  // El admin solo tiene `identity.role.manage` e `inventory.stock.read`, y `r-reader` es exactamente
  // esa segunda clave: es subconjunto, asi que se puede asignar (D23).
  const { membership } = await world.assign({
    membershipId: "m-1",
    roleId: READER_ROLE,
    actorUserId: ADMIN_USER,
  });

  assert.deepEqual(
    membership.roleIds.map((roleId) => roleId.value),
    [OWNER_ROLE, READER_ROLE],
  );
});

test("assignRole refuses a role with a key the actor does not have", async () => {
  const world = aWorld();

  await assert.rejects(
    world.assign({ membershipId: "m-2", roleId: OWNER_ROLE, actorUserId: ADMIN_USER }),
    (error) => {
      assert.ok(error instanceof RoleManagementError);
      assert.equal(error.name, "RoleEscalationDeniedError");
      // Nombra el rol que se quizo asignar; nunca enumera el conjunto del actor (D23, D37).
      assert.match(error.message, /owner/);
      assert.doesNotMatch(error.message, /identity\.role\.manage/);
      assert.doesNotMatch(error.message, /inventory\.stock\.read/);
      return true;
    },
  );
  assert.equal(world.memberships.calls.update, 0);
  assert.deepEqual(
    world.memberships.byId("m-2").roleIds.map((roleId) => roleId.value),
    [ADMIN_ROLE],
  );
});

test("assignRole compares the set of keys, never the name of the role", async () => {
  const world = aWorld({
    roles: [
      ...standardRoles(),
      // Un rol que se llama `owner` y no es el rol de ownership: por nombre asustaria, por claves
      // esta dentro del conjunto del admin, asi que se asigna (D23).
      buildRole({
        id: "r-named-owner",
        companyId: COMPANY,
        name: "owner",
        permissionKeys: ["inventory.stock.read"],
      }),
    ],
  });

  const { membership } = await world.assign({
    membershipId: "m-2",
    roleId: "r-named-owner",
    actorUserId: ADMIN_USER,
  });

  assert.deepEqual(
    membership.roleIds.map((roleId) => roleId.value),
    [ADMIN_ROLE, "r-named-owner"],
  );
});

test("assignRole refuses a role that does not belong to the company", async () => {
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
  });

  await rejectsWith(world.assign({ roleId: "r-unknown" }), "RoleNotFoundError");
  // El id existe, pero en otro inquilino: no es alcanzable desde esta compania (D35, L15).
  await rejectsWith(world.assign({ roleId: "r-other" }), "RoleNotFoundError");
  assert.equal(world.memberships.calls.update, 0);
});

test("assignRole refuses a membership that is not in the company", async () => {
  const world = aWorld({
    memberships: [
      ...standardMemberships(),
      buildMembership({ id: "m-9", companyId: OTHER_COMPANY, userId: "user-9", roleIds: [] }),
    ],
  });

  await rejectsWith(world.assign({ membershipId: "m-unknown" }), "MembershipNotFoundError");
  await rejectsWith(world.assign({ membershipId: "m-9" }), "MembershipNotFoundError");
  assert.equal(world.memberships.calls.update, 0);
});

test("assigning the same role twice does not duplicate it", async () => {
  const world = aWorld();

  await world.assign({ membershipId: "m-2", roleId: READER_ROLE });
  const { membership } = await world.assign({ membershipId: "m-2", roleId: READER_ROLE });

  assert.deepEqual(
    membership.roleIds.map((roleId) => roleId.value),
    [ADMIN_ROLE, READER_ROLE],
  );
});

test("assignRole resolves the permissions of the actor once per request", async () => {
  const world = aWorld();

  await world.assign({ membershipId: "m-2", roleId: READER_ROLE, actorUserId: OWNER_USER });

  assert.equal(world.memberships.calls.findByCompanyAndUser, 1);
  assert.equal(world.roles.calls.findByIds, 1);
  assert.equal(world.roles.calls.findById, 1);
  assert.equal(world.companyPermissions.calls.listDisabled, 1);
  assert.deepEqual(world.roles.lastQuery.findById, { companyId: COMPANY, roleId: READER_ROLE });
});

test("revokeRole removes the role from the membership and persists it", async () => {
  const world = aWorld();

  const { membership } = await world.revoke({ membershipId: "m-2", roleId: ADMIN_ROLE });

  assert.deepEqual(membership.roleIds, []);
  assert.deepEqual(world.memberships.byId("m-2").roleIds, []);
  assert.equal(world.memberships.calls.update, 1);
});

test("revokeRole refuses a role with keys the actor does not have", async () => {
  const world = aWorld();

  // Un admin no dispone de un rol que no alcanza: quitarlo tambien es administrar privilegios (D23).
  await rejectsWith(
    world.revoke({ membershipId: "m-1", roleId: OWNER_ROLE, actorUserId: ADMIN_USER }),
    "RoleEscalationDeniedError",
  );
  assert.equal(world.memberships.calls.update, 0);
});

test("revokeRole refuses to take the ownership role away through the role api", async () => {
  const world = aWorld();

  // D22: sacar el rol `owner` es una operacion de ownership —`transferOwnership`, o la degradacion
  // del agregado—, no un `revokeRole` que podria dejar la compania sin owner activo.
  await rejectsWith(
    world.revoke({ membershipId: "m-1", roleId: OWNER_ROLE, actorUserId: OWNER_USER }),
    "OwnershipRoleNotRevocableError",
  );
  assert.equal(world.memberships.calls.update, 0);
});

test("revokeRole refuses a membership that is not in the company", async () => {
  const world = aWorld();

  await rejectsWith(world.revoke({ membershipId: "m-unknown" }), "MembershipNotFoundError");
  assert.equal(world.memberships.calls.update, 0);
});

test("the escalation guard refuses an actor without membership even for an empty role", async () => {
  const emptyRole = buildRole({ id: "r-empty", companyId: COMPANY, permissionKeys: [] });
  const world = aWorld({ roles: [...standardRoles(), emptyRole] });

  // A2: el contexto del actor se resuelve antes de tocar los roles, asi que sin membresia no hay
  // guarda que consultar y la negativa tiene nombre propio.
  await rejectsWith(
    world.assign({ membershipId: "m-2", roleId: "r-empty", actorUserId: "user-9" }),
    "ActorMembershipNotFoundError",
  );
  await rejectsWith(
    world.revoke({ membershipId: "m-2", roleId: "r-empty", actorUserId: "user-9" }),
    "ActorMembershipNotFoundError",
  );
  assert.equal(world.memberships.calls.update, 0);
});

test("the escalation guard refuses an inactive actor even for an empty role", async () => {
  const emptyRole = buildRole({ id: "r-empty", companyId: COMPANY, permissionKeys: [] });
  const suspended = buildMembership({
    id: "m-9",
    companyId: COMPANY,
    userId: "user-9",
    status: "suspended",
    roleIds: [OWNER_ROLE],
  });
  const world = aWorld({
    roles: [...standardRoles(), emptyRole],
    memberships: [...standardMemberships(), suspended],
  });

  // A2/L15: una membresia suspendida no actua, ni con el rol `owner` asignado y aunque el rol no
  // conceda nada. La negativa es del contexto del actor y no de la comparacion de claves.
  await rejectsWith(
    world.assign({ membershipId: "m-2", roleId: "r-empty", actorUserId: "user-9" }),
    "ActorMembershipInactiveError",
  );
  assert.equal(world.memberships.calls.update, 0);
});

test("assignRole and revokeRole serialize on the company lock", async () => {
  const assigner = aWorld();
  await assigner.assign({ membershipId: "m-2", roleId: READER_ROLE });
  const revoker = aWorld();
  await revoker.revoke({ membershipId: "m-2", roleId: ADMIN_ROLE });

  const expected = [
    `lock:${COMPANY}`,
    "membership.findByCompanyAndUser",
    "membership.findById",
    "membership.update",
    `unlock:${COMPANY}`,
  ];
  assert.deepEqual(assigner.journal, expected);
  assert.deepEqual(revoker.journal, expected);
  assert.deepEqual(assigner.unitOfWork.locks, [COMPANY]);
  assert.deepEqual(revoker.unitOfWork.locks, [COMPANY]);
});

test("concurrent assign and revoke do not lose each other's write", async () => {
  const world = aWorld({ barrier: createBarrier(2) });

  await Promise.all([
    world.assign({ membershipId: "m-2", roleId: READER_ROLE }),
    world.revoke({ membershipId: "m-2", roleId: ADMIN_ROLE }),
  ]);

  assert.deepEqual(
    world.memberships.byId("m-2").roleIds.map((roleId) => roleId.value),
    [READER_ROLE],
  );
  assert.equal(world.unitOfWork.calls.runLocked, 2);
});
