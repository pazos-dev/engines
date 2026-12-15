import assert from "node:assert/strict";

import { CompanyId, OwnershipError, RemoveMember } from "@pazos-dev/identity-core";

import { adapterOf, expectCompanyRowLocked } from "./helpers/adapter.mjs";
import { integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  T0,
  countWhere,
  fixedClock,
  membershipOf,
  roleIdOf,
  seedCompany,
  seedRole,
  seedUser,
} from "./helpers/identity.mjs";

// Los invariantes del owner bajo concurrencia real (S18, D22, D24).
//
// Dos owners que se quitan mutuamente es el mismo problema que el cupo: cada uno lee la coleccion, ve dos
// owners activos y los dos se creen autorizados. Lo que lo evita es el bloqueo de la fila de `company`
// (D24), que `PgCompanyUnitOfWork.runLocked` toma antes de la primera lectura. Aca se prueba de las dos
// formas: la sonda confirma que la coleccion se lee con la compania bloqueada, y el desenlace confirma
// que la compania termina con un owner activo y que la otra baja se rechaza con un error con nombre.
//
// Despues de la carrera queda un control positivo: la misma operacion, con un miembro que no es owner,
// entra sin problema. Sin ese control la prueba no distinguiria "la regla del owner nego" de "quitar
// miembros esta roto".

/** A2: el actor viaja como contexto —usuario y membresia— y el caso de uso lo valida contra la coleccion. */
function actorOf(companyId, membership) {
  return { companyId, userId: membership.userId.value, membershipId: membership.id.value };
}

function removing(adapter, companyId, ownerRoleId, target, actor) {
  return RemoveMember.execute(
    adapter.memberships,
    adapter.sessions,
    adapter.companies,
    adapter.companyWork,
    fixedClock(T0),
    {
      companyId,
      ownerRoleId,
      membershipId: target.id.value,
      actor: actorOf(companyId, actor),
    },
  );
}

async function outcomeOf(label, promise) {
  try {
    return { label, value: await promise };
  } catch (error) {
    return { label, error };
  }
}

integrationTest(
  "two owners removing each other: one goes, the other is refused, and the company keeps an owner",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const company = await seedCompany(pool);
      const first = await seedUser(pool);
      const second = await seedUser(pool, { email: "beto@example.com" });
      const plain = await seedUser(pool, { email: "caro@example.com" });
      const ownerRole = await seedRole(pool, {
        companyId: company.id,
        name: "Owner",
        isSystem: true,
      });
      const memberRole = await seedRole(pool, { companyId: company.id, name: "Member" });
      const adapter = adapterOf(pool, {
        onMembershipList: (locked) =>
          expectCompanyRowLocked(
            pool,
            locked,
            "quitar un owner lee la coleccion con la compania bloqueada (D24)",
          ),
      });

      const ownerOne = membershipOf({
        companyId: company.id,
        userId: first.id,
        roleIds: [ownerRole.id],
      });
      const ownerTwo = membershipOf({
        companyId: company.id,
        userId: second.id,
        roleIds: [ownerRole.id],
      });
      const plainMember = membershipOf({
        companyId: company.id,
        userId: plain.id,
        roleIds: [memberRole.id],
      });

      await adapter.memberships.insert(ownerOne);
      await adapter.memberships.insert(ownerTwo);
      await adapter.memberships.insert(plainMember);

      const results = await Promise.all([
        outcomeOf(
          "first-removes-second",
          removing(adapter, company.id, ownerRole.id, ownerTwo, ownerOne),
        ),
        outcomeOf(
          "second-removes-first",
          removing(adapter, company.id, ownerRole.id, ownerOne, ownerTwo),
        ),
      ]);
      const removed = results.filter((result) => result.value !== undefined);
      const refused = results.filter((result) => result.error !== undefined);

      assert.equal(
        removed.length,
        1,
        "una sola de las dos bajas puede entrar: sin lock entran las dos",
      );
      assert.equal(refused.length, 1, "la otra se rechaza con la regla del owner, no con un 23505");
      assert.ok(
        refused[0].error instanceof OwnershipError,
        "el rechazo es del dominio del ownership y no de la base (D22, D8)",
      );
      assert.equal(
        refused[0].error.name,
        "InactiveActorError",
        "el que pierde ya no gobierna: la membresia que se dio de baja fue la suya (L15)",
      );
      assert.equal(
        await countWhere(pool, "membership", "status = 'removed'", []),
        1,
        "solo una membresia quedo dada de baja",
      );

      const after = await adapter.plainMemberships.listByCompany(new CompanyId(company.id));
      const activeOwners = after.filter(
        (membership) => membership.isActive && membership.hasRole(roleIdOf(ownerRole.id)),
      );

      assert.equal(activeOwners.length, 1, "la compania no se quedo sin gobierno (S18)");

      // Control positivo: la misma operacion, sobre un miembro que no es owner, entra.
      const survivor = activeOwners[0];
      const plainAfter = after.find((membership) => membership.id.value === plainMember.id.value);

      assert.ok(plainAfter !== undefined);

      const removal = await removing(adapter, company.id, ownerRole.id, plainAfter, survivor);

      assert.equal(removal.membership.status, "removed", "un owner activo si puede dar de baja");
      assert.equal(await countWhere(pool, "membership", "status = 'active'", []), 1);
    });
  },
);
