import assert from "node:assert/strict";
import test from "node:test";

import { CompanyId, RoleManagementError } from "../../dist/index.js";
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
import { buildMembership } from "./company-fakes.mjs";
import { buildRole } from "./authorization-fakes.mjs";

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

test("createRole creates the role in the company of the actor with the keys it was given", async () => {
  const world = aWorld();

  const { role } = await world.create({
    name: "Contador",
    permissionKeys: ["inventory.stock.read", "contability.entry.write"],
  });

  assert.equal(role.id.value, "role-1");
  assert.equal(role.companyId.value, COMPANY);
  assert.equal(role.name, "Contador");
  // Un rol del inquilino no es un rol de sistema: los base los siembra el motor (D17).
  assert.equal(role.isSystem, false);
  assert.deepEqual(role.permissionKeys, ["inventory.stock.read", "contability.entry.write"]);
  assert.equal(world.roles.byId("role-1").name, "Contador");
  assert.equal(world.roles.calls.insert, 1);
});

test("createRole refuses a key the catalog does not register and writes nothing", async () => {
  const world = aWorld();

  await assert.rejects(
    world.create({ permissionKeys: ["inventory.stock.read", "inventory.stock.nope"] }),
    (error) => {
      // D17: una clave que no existe se rechaza al crear el rol, no se guarda en silencio.
      assert.equal(error.name, "UnknownPermissionKeyError");
      assert.match(error.message, /inventory\.stock\.nope/);
      return true;
    },
  );
  assert.equal(world.roles.calls.insert, 0);
  assert.equal(world.roles.size(), 4);
});

test("createRole refuses a key that the host retired from the catalog", async () => {
  const world = aWorld();

  // `inventory.stock.retired` no esta en el catalogo: es una fila retirada (D28), no una clave.
  await rejectsWith(
    world.create({ permissionKeys: ["inventory.stock.retired"] }),
    "UnknownPermissionKeyError",
  );
});

test("the same role name in two companies is two roles, each one scoped to its company", async () => {
  // Cada compania tiene su propio actor: el contexto de actor es de una compania (A2, D35).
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

  const first = await world.create({ companyId: COMPANY, name: "Contador" });
  const second = await world.create({
    companyId: OTHER_COMPANY,
    actorUserId: "user-9",
    name: "Contador",
  });

  // D35: el unico es `(company_id, nombre_normalizado)`, no el nombre.
  assert.notEqual(first.role.id.value, second.role.id.value);
  assert.equal(world.roles.byId(first.role.id.value).companyId.value, COMPANY);
  assert.equal(world.roles.byId(second.role.id.value).companyId.value, OTHER_COMPANY);

  const mine = await world.roles.listByCompany(new CompanyId(COMPANY));
  const theirs = await world.roles.listByCompany(new CompanyId(OTHER_COMPANY));

  assert.deepEqual(
    mine.filter((role) => role.name === "Contador").map((role) => role.id.value),
    [first.role.id.value],
  );
  assert.deepEqual(
    theirs.filter((role) => role.name === "Contador").map((role) => role.id.value),
    [second.role.id.value],
  );
});

test("updateRolePermissions replaces the key set of a role of the company", async () => {
  const world = aWorld();

  const { role } = await world.update({
    roleId: ADMIN_ROLE,
    actorUserId: OWNER_USER,
    permissionKeys: ["inventory.stock.transfer", "contability.entry.write"],
  });

  assert.deepEqual(role.permissionKeys, ["inventory.stock.transfer", "contability.entry.write"]);
  assert.deepEqual(world.roles.byId(ADMIN_ROLE).permissionKeys, [
    "inventory.stock.transfer",
    "contability.entry.write",
  ]);
  assert.equal(world.roles.calls.update, 1);
  assert.equal(world.roles.calls.insert, 0);
});

test("updateRolePermissions renames when a name comes and keeps the old one when it does not", async () => {
  const world = aWorld();

  const { role: kept } = await world.update({ roleId: WIDE_ROLE, permissionKeys: [] });

  assert.equal(kept.name, "contador");

  const { role: renamed } = await world.update({
    roleId: WIDE_ROLE,
    name: "Contador senior",
    permissionKeys: [],
  });

  assert.equal(renamed.name, "Contador senior");
  assert.equal(world.roles.byId(WIDE_ROLE).name, "Contador senior");
});

test("updateRolePermissions refuses to touch a system role, name or keys", async () => {
  const world = aWorld();

  await rejectsWith(
    world.update({ roleId: OWNER_ROLE, name: "dueno", permissionKeys: [] }),
    "SystemRoleNotEditableError",
  );
  assert.equal(world.roles.calls.update, 0);
  assert.equal(world.roles.byId(OWNER_ROLE).name, "owner");
  assert.equal(world.roles.byId(OWNER_ROLE).permissionKeys.length, 4);
});

test("updateRolePermissions refuses an unregistered key", async () => {
  const world = aWorld();

  await rejectsWith(
    world.update({ roleId: ADMIN_ROLE, permissionKeys: ["stock.read"] }),
    "UnknownPermissionKeyError",
  );
  assert.equal(world.roles.calls.update, 0);
});

test("updateRolePermissions refuses an actor adding keys it does not have", async () => {
  const world = aWorld();

  // D23: sin esto un admin se auto-promueve escribiendo las claves en su propio rol.
  await assert.rejects(
    world.update({
      roleId: ADMIN_ROLE,
      actorUserId: ADMIN_USER,
      permissionKeys: ["identity.role.manage", "inventory.stock.read", "contability.entry.write"],
    }),
    (error) => {
      assert.ok(error instanceof RoleManagementError);
      assert.equal(error.name, "RoleEscalationDeniedError");
      // El mensaje nombra el rol que se quizo escribir, nunca los permisos del actor.
      assert.match(error.message, /admin/);
      assert.doesNotMatch(error.message, /identity\.role\.manage/);
      assert.doesNotMatch(error.message, /inventory\.stock\.read/);
      return true;
    },
  );
  assert.equal(world.roles.calls.update, 0);
});

test("updateRolePermissions refuses a role that already exceeds the actor, even shrinking it", async () => {
  const world = aWorld();

  // El rol `contador` tiene `contability.entry.write`, que el admin no tiene: no lo toca ni para
  // achicarlo, porque achicarlo tambien es disponer de un privilegio ajeno (D23).
  await rejectsWith(
    world.update({
      roleId: WIDE_ROLE,
      actorUserId: ADMIN_USER,
      permissionKeys: ["inventory.stock.read"],
    }),
    "RoleEscalationDeniedError",
  );
  assert.equal(world.roles.calls.update, 0);
});

test("updateRolePermissions refuses a role that is not reachable from the company of the actor", async () => {
  // El rol existe, pero en la compania del actor no: el id solo no lo hace alcanzable (D35, L15).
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

  await rejectsWith(world.update({ roleId: "r-unknown" }), "RoleNotFoundError");
  await rejectsWith(
    world.update({ companyId: OTHER_COMPANY, actorUserId: "user-9", roleId: ADMIN_ROLE }),
    "RoleNotFoundError",
  );
  assert.equal(world.roles.calls.update, 0);
});

test("updateRolePermissions resolves the permissions of the actor once per request", async () => {
  const world = aWorld();

  await world.update({ roleId: ADMIN_ROLE, actorUserId: OWNER_USER, permissionKeys: [] });

  assert.equal(world.memberships.calls.findByCompanyAndUser, 1);
  assert.equal(world.roles.calls.findByIds, 1);
  assert.equal(world.roles.calls.findById, 1);
  assert.equal(world.companyPermissions.calls.listDisabled, 1);
});

test("updateRolePermissions scopes the role read to the company of the actor", async () => {
  const world = aWorld();

  await world.update({ roleId: ADMIN_ROLE });

  assert.deepEqual(world.roles.lastQuery.findById, { companyId: COMPANY, roleId: ADMIN_ROLE });
});

test("updateRolePermissions keeps the current keys when permissionKeys is absent", async () => {
  const world = aWorld();
  const before = world.roles.byId(ADMIN_ROLE).permissionKeys;

  const { role } = await world.update({
    roleId: ADMIN_ROLE,
    name: "Admin renombrado",
    permissionKeys: undefined,
  });

  assert.deepEqual(role.permissionKeys, before);
  assert.equal(role.name, "Admin renombrado");
  assert.deepEqual(world.roles.byId(ADMIN_ROLE).permissionKeys, before);
});

test("updateRolePermissions refuses an actor without membership even for an empty role", async () => {
  const emptyRole = buildRole({ id: "r-empty", companyId: COMPANY, permissionKeys: [] });
  const world = aWorld({ roles: [...standardRoles(), emptyRole] });

  // A2: sin actor resuelto no hay escritura, ni siquiera para un rol sin claves.
  await rejectsWith(
    world.update({ roleId: "r-empty", actorUserId: "user-9", permissionKeys: [] }),
    "ActorMembershipNotFoundError",
  );
  assert.equal(world.roles.calls.update, 0);
});

test("deleteRole deletes a role nobody is using", async () => {
  const world = aWorld();

  const { role } = await world.remove({ roleId: READER_ROLE });

  assert.equal(role.id.value, READER_ROLE);
  assert.equal(world.roles.byId(READER_ROLE), null);
  assert.equal(world.roles.calls.delete, 1);
  assert.deepEqual(world.roles.lastQuery.delete, { companyId: COMPANY, roleId: READER_ROLE });
});

test("deleteRole refuses a role with members and names how many use it", async () => {
  const world = aWorld({
    memberships: [
      ...standardMemberships(),
      buildMembership({ id: "m-8", companyId: COMPANY, userId: "user-8", roleIds: [ADMIN_ROLE] }),
    ],
  });

  await assert.rejects(world.remove({ roleId: ADMIN_ROLE }), (error) => {
    // D20/S16: el error dice cuantos miembros lo usan; el owner reasigna y vuelve a intentar.
    assert.equal(error.name, "RoleInUseError");
    assert.match(error.message, /2 members/);
    return true;
  });
  assert.equal(world.roles.byId(ADMIN_ROLE).id.value, ADMIN_ROLE);
  assert.equal(world.roles.calls.delete, 0);
});

test("deleteRole refuses a system role without deleting it", async () => {
  const world = aWorld();

  await rejectsWith(world.remove({ roleId: OWNER_ROLE }), "SystemRoleNotDeletableError");
  assert.equal(world.roles.calls.delete, 0);
  assert.notEqual(world.roles.byId(OWNER_ROLE), null);
});

test("deleteRole refuses a role that is not in the company of the actor", async () => {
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

  await rejectsWith(world.remove({ roleId: "r-unknown" }), "RoleNotFoundError");
  await rejectsWith(
    world.remove({ companyId: OTHER_COMPANY, actorUserId: "user-9", roleId: READER_ROLE }),
    "RoleNotFoundError",
  );
  assert.equal(world.roles.calls.delete, 0);
});

test("deleteRole asks for the member count of the role, in the company", async () => {
  const world = aWorld();

  await world.remove({ roleId: READER_ROLE });

  assert.equal(world.roles.calls.countMembers, 1);
  assert.deepEqual(world.roles.lastQuery.countMembers, {
    companyId: COMPANY,
    roleId: READER_ROLE,
  });
});
