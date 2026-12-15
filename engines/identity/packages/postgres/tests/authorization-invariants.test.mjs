import assert from "node:assert/strict";

import {
  AssignRole,
  Authorization,
  DisablePermission,
  EnablePermission,
  GetEffectivePermissions,
  PermissionCatalog,
} from "@pazos-dev/identity-core";

import { adapterOf } from "./helpers/adapter.mjs";
import { PG_ERROR, expectCode, integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  T0,
  companyIdOf,
  countWhere,
  fixedClock,
  membershipOf,
  roleIdOf,
  seedCompany,
  seedPermission,
  seedRole,
  seedUser,
} from "./helpers/identity.mjs";

// D35 en la base y D23/D17/D21 en la aplicacion, contra PostgreSQL real.
//
// Tres cosas que solo se pueden probar con el adaptador de verdad: que una membresia de la compania A no
// puede llevar un rol de B porque lo rechaza una clave foranea compuesta, que la guarda anti-escalada
// compara conjuntos de claves y no nombres de rol, y que un permiso desactivado por la compania deja de
// conceder aunque el rol lo siga nombrando.

const CATALOG = new PermissionCatalog([
  { key: "identity.role.manage" },
  { key: "inventory.stock.read" },
]);

function permissionsOf(adapter, companyId, userId, catalog = CATALOG) {
  return GetEffectivePermissions.execute(
    adapter.memberships,
    adapter.roles,
    adapter.companyPermissions,
    catalog,
    { companyId, userId },
  );
}

integrationTest(
  "a membership of one company cannot hold a role of another, through the repository",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const company = await seedCompany(pool);
      const other = await seedCompany(pool, { name: "Other", slug: "other" });
      const role = await seedRole(pool, { companyId: company.id, name: "Owner", isSystem: true });
      const foreignRole = await seedRole(pool, {
        companyId: other.id,
        name: "Owner",
        isSystem: true,
      });
      const user = await seedUser(pool);
      const adapter = adapterOf(pool);
      const membership = membershipOf({
        companyId: company.id,
        userId: user.id,
        roleIds: [role.id],
      });

      await adapter.memberships.insert(membership);

      // Control positivo: con un rol de su propia compania la fila se escribe y se lee entera.
      const stored = await adapter.memberships.findById(companyIdOf(company.id), membership.id);

      assert.deepEqual(
        stored.roleIds.map((roleId) => roleId.value),
        [role.id],
        "la membresia se guarda con su rol cuando el rol es de su compania",
      );

      // D35: la pareja (company_id, role_id) de `membership_role` apunta a `(company_id, id)` de `role`,
      // asi que un rol de otro inquilino lo rechaza PostgreSQL y no el caso de uso. La escritura va
      // adentro de la unidad de trabajo porque `update` reescribe los roles y esa composicion es del
      // llamador, tal como la documenta el repositorio.
      await expectCode(
        adapter.companyWork.runLocked(companyIdOf(company.id), () =>
          adapter.memberships.update(membership.assignRole(roleIdOf(foreignRole.id))),
        ),
        PG_ERROR.FOREIGN_KEY_VIOLATION,
        "un rol de otra compania (D35)",
      );

      const after = await adapter.memberships.findById(companyIdOf(company.id), membership.id);

      assert.deepEqual(
        after.roleIds.map((roleId) => roleId.value),
        [role.id],
        "la fila quedo como estaba: la escritura rechazada no dejo rastro",
      );
      assert.equal(
        await countWhere(pool, "membership_role", "role_id = $1", [foreignRole.id]),
        0,
        "el rol ajeno no se asigno a nadie",
      );
    });
  },
);

integrationTest(
  "an actor cannot assign a role whose keys exceed its own, and the guard is D23",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const company = await seedCompany(pool);
      const actor = await seedUser(pool);
      const target = await seedUser(pool, { email: "target@example.com" });
      const adapter = adapterOf(pool, { catalog: CATALOG });

      for (const key of CATALOG.keys()) {
        await seedPermission(pool, key);
      }

      const ownerRole = await seedRole(pool, {
        companyId: company.id,
        name: "Owner",
        isSystem: true,
        permissionKeys: ["identity.role.manage", "inventory.stock.read"],
      });
      const adminRole = await seedRole(pool, {
        companyId: company.id,
        name: "Admin",
        permissionKeys: ["identity.role.manage"],
      });
      const stockRole = await seedRole(pool, {
        companyId: company.id,
        name: "Stock",
        permissionKeys: ["inventory.stock.read"],
      });
      const actorMembership = membershipOf({
        companyId: company.id,
        userId: actor.id,
        roleIds: [adminRole.id],
      });
      const targetMembership = membershipOf({ companyId: company.id, userId: target.id });

      await adapter.memberships.insert(actorMembership);
      await adapter.memberships.insert(targetMembership);

      // A2: el actor entra como contexto y la guarda lo resuelve adentro del bloqueo de la compania.
      const actorOf = (membership) => ({
        companyId: company.id,
        userId: membership.userId.value,
        membershipId: membership.id.value,
      });
      const assigning = (roleId, asMembership = actorMembership) =>
        AssignRole.execute(
          adapter.roles,
          adapter.memberships,
          adapter.companyPermissions,
          CATALOG,
          adapter.companies,
          adapter.users,
          adapter.companyWork,
          fixedClock(new Date("2026-05-01T12:00:00.000Z")),
          {
            companyId: company.id,
            membershipId: targetMembership.id.value,
            roleId,
            ownerRoleId: ownerRole.id,
            actor: actorOf(asMembership),
          },
        );

      // El rol `owner` nombra una clave que el actor no tiene: la negativa es la guarda de D23, y no un
      // orden de escritura que dio la casualidad de protegerlo.
      await assert.rejects(
        () => assigning(ownerRole.id),
        (error) => {
          assert.equal(error.name, "RoleEscalationDeniedError");
          return true;
        },
        "nadie asigna un rol con permisos que exceden los propios (D23)",
      );
      assert.equal(
        await countWhere(pool, "membership_role", "membership_id = $1", [
          targetMembership.id.value,
        ]),
        0,
        "la asignacion negada no escribio ninguna fila",
      );

      // Control positivo 1: el mismo actor, el mismo destino y la misma llamada entran con un rol cuyas
      // claves estan dentro de las suyas. La diferencia entre los dos desenlaces es el conjunto de claves.
      const allowed = await assigning(adminRole.id);

      assert.ok(allowed.membership.hasRole(roleIdOf(adminRole.id)));

      // Control 2 (A3): se le da al actor el rol que le faltaba —por el repositorio, como haria el host al
      // sembrar— y su conjunto de claves pasa a alcanzar el del rol `owner`. La asignacion sigue negada:
      // el gobierno no se decide con claves, y este actor no es un owner.
      const withStock = await adapter.memberships.findById(
        companyIdOf(company.id),
        actorMembership.id,
      );

      await adapter.memberships.update(withStock.assignRole(roleIdOf(stockRole.id)));

      const escalated = await permissionsOf(adapter, company.id, actor.id);

      assert.deepEqual(
        escalated.permissions.keys(),
        ["identity.role.manage", "inventory.stock.read"],
        "el actor ahora si alcanza el conjunto del rol `owner`",
      );

      await assert.rejects(
        () => assigning(ownerRole.id),
        (error) => {
          assert.equal(error.name, "OwnershipGrantRequiresOwnerError");
          return true;
        },
        "un actor que no es owner no entrega el rol `owner` aunque tenga todas las claves (A3)",
      );

      // Control positivo 3: la misma llamada, el mismo destino y el mismo rol entran cuando quien asigna
      // es un owner activo. Lo unico que cambio es la membresia del actor.
      const ownerUser = await seedUser(pool, { email: "owner@example.com" });
      const ownerMembership = membershipOf({
        companyId: company.id,
        userId: ownerUser.id,
        roleIds: [ownerRole.id],
      });

      await adapter.memberships.insert(ownerMembership);

      const granted = await assigning(ownerRole.id, ownerMembership);

      assert.ok(granted.membership.hasRole(roleIdOf(ownerRole.id)));
    });
  },
);

integrationTest(
  "a permission disabled by the company denies even though the role holds it",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const key = "inventory.stock.read";
      const company = await seedCompany(pool);
      const user = await seedUser(pool);
      const catalog = new PermissionCatalog([{ key }]);
      const adapter = adapterOf(pool, { catalog });

      await seedPermission(pool, key);

      const role = await seedRole(pool, {
        companyId: company.id,
        name: "Reader",
        permissionKeys: [key],
      });
      const membership = membershipOf({
        companyId: company.id,
        userId: user.id,
        roleIds: [role.id],
      });

      await adapter.memberships.insert(membership);

      // Control positivo: con el permiso habilitado, el rol concede la clave.
      const enabled = await permissionsOf(adapter, company.id, user.id, catalog);

      assert.equal(
        Authorization.can(enabled.permissions, key),
        true,
        "un rol con la clave la concede mientras la compania no la desactive",
      );
      assert.deepEqual(enabled.permissions.keys(), [key]);

      await DisablePermission.execute(
        adapter.companyPermissions,
        adapter.memberships,
        adapter.roles,
        catalog,
        adapter.companies,
        adapter.users,
        adapter.companyWork,
        fixedClock(T0),
        {
          companyId: company.id,
          permissionKey: key,
          actor: {
            companyId: company.id,
            userId: user.id,
            membershipId: membership.id.value,
          },
        },
      );

      // S17/D21: desactivar no borra la asignacion, pero la clave deja de conceder.
      const disabled = await permissionsOf(adapter, company.id, user.id, catalog);

      assert.equal(
        Authorization.can(disabled.permissions, key),
        false,
        "un permiso desactivado por la compania no concede aunque el rol lo tenga",
      );
      assert.deepEqual(
        disabled.permissions.keys(),
        [],
        "el contexto efectivo no contiene la clave desactivada",
      );
      assert.throws(
        () => Authorization.require(disabled.permissions, key),
        (error) => {
          assert.equal(error.name, "PermissionDeniedError");
          return true;
        },
        "require nombra la clave que falta",
      );

      const stillAssigned = await adapter.roles.findById(
        companyIdOf(company.id),
        roleIdOf(role.id),
      );

      assert.ok(
        stillAssigned.hasPermission(key),
        "desactivar no toca el rol: la asignacion sobrevive (D21)",
      );

      // Control positivo: habilitar restaura sin perder nada.
      await EnablePermission.execute(
        adapter.companyPermissions,
        adapter.memberships,
        adapter.roles,
        catalog,
        adapter.companies,
        adapter.users,
        adapter.companyWork,
        fixedClock(T0),
        {
          companyId: company.id,
          permissionKey: key,
          actor: {
            companyId: company.id,
            userId: user.id,
            membershipId: membership.id.value,
          },
        },
      );

      const restored = await permissionsOf(adapter, company.id, user.id, catalog);

      assert.equal(Authorization.can(restored.permissions, key), true);
      assert.deepEqual(restored.permissions.keys(), [key]);
    });
  },
);
