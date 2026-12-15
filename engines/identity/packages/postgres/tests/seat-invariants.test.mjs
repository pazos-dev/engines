import assert from "node:assert/strict";

import {
  AcceptInvitation,
  AddMember,
  InviteMember,
  RemoveMember,
  RevokeInvitation,
  SuspendMember,
} from "@pazos-dev/identity-core";

import { adapterOf, expectCompanyRowLocked, seatLimitReader } from "./helpers/adapter.mjs";
import { integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  T0,
  at,
  companyIdOf,
  countRows,
  countWhere,
  fixedClock,
  membershipOf,
  roleIdOf,
  seedCompany,
  seedRole,
  seedUser,
} from "./helpers/identity.mjs";

// El cupo contra PostgreSQL real (S10, S15, D16, D19, D24, D25, D26).
//
// Una transaccion sola no serializa: lo que serializa es el `FOR UPDATE` sobre la fila de `company` que
// toma `PgCompanyUnitOfWork.runLocked` antes del trabajo. Por eso cada prueba aca pide dos llamadas
// reales a la vez y despues mira la base: cuantas invitaciones quedaron, cuantas membresias y quien
// termino con el asiento. La sonda de `expectCompanyRowLocked` agrega el otro medio: en el instante en
// que el caso de uso lee `maxUsers` y la coleccion, la fila esta bloqueada por esa transaccion.
//
// Ninguna prueba duerme para ordenar la carrera: las dos llamadas se lanzan juntas y el resultado lo
// decide la base, no el orden en que el proceso las atendio.

/** A2: el actor de estas pruebas es la membresia del owner que la compania ya tiene. */
function actorOf(company, membership) {
  return {
    companyId: company.id,
    userId: membership.userId.value,
    membershipId: membership.id.value,
  };
}

function inviting(adapter, company, ownerRoleId, ownerMembership, email) {
  return InviteMember.execute(
    adapter.memberships,
    adapter.roles,
    adapter.seats,
    adapter.seatUsage,
    adapter.pendingInvitations,
    adapter.invitations,
    adapter.companyPermissions,
    adapter.catalog,
    adapter.companies,
    adapter.users,
    adapter.companyWork,
    adapter.tokens,
    adapter.ids,
    fixedClock(T0),
    {
      companyId: company.id,
      ownerRoleId,
      email,
      roleIds: [],
      actor: actorOf(company, ownerMembership),
    },
  );
}

function adding(adapter, company, ownerRoleId, ownerMembership, userId) {
  return AddMember.execute(
    adapter.memberships,
    adapter.membershipExistence,
    adapter.roles,
    adapter.seats,
    adapter.seatUsage,
    adapter.pendingInvitations,
    adapter.companyPermissions,
    adapter.catalog,
    adapter.companies,
    adapter.users,
    adapter.companyWork,
    adapter.ids,
    fixedClock(T0),
    {
      companyId: company.id,
      ownerRoleId,
      userId,
      roleIds: [],
      actor: actorOf(company, ownerMembership),
    },
  );
}

/** El desenlace de una llamada, con su etiqueta: una carrera se lee por lo que le paso a cada una. */
async function outcomeOf(label, promise) {
  try {
    return { label, value: await promise };
  } catch (error) {
    return { label, error };
  }
}

const entered = (results) => results.filter((result) => result.value !== undefined);
const refused = (results) => results.filter((result) => result.error !== undefined);

const seatProbe = (pool, companyId) =>
  expectCompanyRowLocked(pool, companyId, "el cupo se lee con la compania bloqueada (D16, D24)");

integrationTest(
  "two invitations racing for the last seat: one enters and the other is refused",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const company = await seedCompany(pool);
      const owner = await seedUser(pool);
      const ownerRole = await seedRole(pool, {
        companyId: company.id,
        name: "Owner",
        isSystem: true,
      });
      const adapter = adapterOf(pool, {
        seats: seatLimitReader(2, (locked) => seatProbe(pool, locked)),
      });

      // Un asiento ocupado de dos: queda exactamente uno libre, y lo pelean las dos invitaciones.
      const ownerMembership = membershipOf({
        companyId: company.id,
        userId: owner.id,
        roleIds: [ownerRole.id],
      });

      await adapter.memberships.insert(ownerMembership);

      const results = await Promise.all([
        outcomeOf(
          "ana@example.com",
          inviting(adapter, company, ownerRole.id, ownerMembership, "ana@example.com"),
        ),
        outcomeOf(
          "beto@example.com",
          inviting(adapter, company, ownerRole.id, ownerMembership, "beto@example.com"),
        ),
      ]);

      assert.equal(
        entered(results).length,
        1,
        "con un asiento libre entra una sola invitacion (D16)",
      );
      assert.equal(refused(results).length, 1, "la otra se rechaza con un error del motor");
      assert.equal(
        refused(results)[0].error.name,
        "SeatLimitReachedError",
        "el rechazo es la regla del cupo, no un choque de la base",
      );
      assert.equal(
        await countWhere(pool, "invitation", "status = 'pending'", []),
        1,
        "la reserva quedo escrita una sola vez",
      );
      assert.equal(
        await adapter.pendingInvitations.countPendingByCompany(companyIdOf(company.id), at(0)),
        1,
        "el puerto de pendientes cuenta lo que la base tiene",
      );
      assert.equal(await countRows(pool, "membership"), 1, "nadie mas entro a la compania");

      // Control positivo: el mismo llamado entra en cuanto el asiento se libera, asi que el rechazo de
      // arriba fue por el cupo y no porque invitar este roto en esta compania.
      await RevokeInvitation.execute(
        adapter.memberships,
        adapter.roles,
        adapter.invitations,
        adapter.companyPermissions,
        adapter.catalog,
        adapter.companies,
        adapter.users,
        adapter.companyWork,
        fixedClock(T0),
        {
          companyId: company.id,
          invitationId: entered(results)[0].value.invitation.id,
          actor: actorOf(company, ownerMembership),
        },
      );

      const invited = await inviting(
        adapter,
        company,
        ownerRole.id,
        ownerMembership,
        refused(results)[0].label,
      );

      assert.equal(invited.invitation.status, "pending");
      assert.equal(
        await adapter.pendingInvitations.countPendingByCompany(companyIdOf(company.id), at(0)),
        1,
        "el lugar liberado lo tomo la invitacion que antes no entraba",
      );
    });
  },
);

integrationTest(
  "two additions racing for the last seat: one enters and the other is refused",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const company = await seedCompany(pool);
      const owner = await seedUser(pool);
      const first = await seedUser(pool, { email: "first@example.com" });
      const second = await seedUser(pool, { email: "second@example.com" });
      const ownerRole = await seedRole(pool, {
        companyId: company.id,
        name: "Owner",
        isSystem: true,
      });
      const adapter = adapterOf(pool, {
        seats: seatLimitReader(2, (locked) => seatProbe(pool, locked)),
      });
      const ownerMembership = membershipOf({
        companyId: company.id,
        userId: owner.id,
        roleIds: [ownerRole.id],
      });

      await adapter.memberships.insert(ownerMembership);

      const results = await Promise.all([
        outcomeOf(first.id, adding(adapter, company, ownerRole.id, ownerMembership, first.id)),
        outcomeOf(second.id, adding(adapter, company, ownerRole.id, ownerMembership, second.id)),
      ]);

      assert.equal(
        entered(results).length,
        1,
        "con un asiento libre entra una sola membresia (D16)",
      );
      assert.equal(refused(results).length, 1, "la otra alta se rechaza con un error del motor");
      assert.equal(refused(results)[0].error.name, "SeatLimitReachedError");
      assert.equal(await countRows(pool, "membership"), 2, "la compania quedo con su cupo exacto");

      // Control positivo: la baja definitiva libera el asiento, y la alta que se nego entra.
      const winner = entered(results)[0];

      await RemoveMember.execute(
        adapter.memberships,
        adapter.sessions,
        adapter.companies,
        adapter.companyWork,
        fixedClock(T0),
        {
          companyId: company.id,
          ownerRoleId: ownerRole.id,
          membershipId: winner.value.membership.id.value,
          actor: actorOf(company, ownerMembership),
        },
      );

      const joined = await adding(
        adapter,
        company,
        ownerRole.id,
        ownerMembership,
        refused(results)[0].label,
      );

      assert.equal(joined.membership.status, "active");
      assert.equal(
        await countWhere(pool, "membership", "status <> 'removed'", []),
        2,
        "la compania vuelve a tener dos asientos ocupados, no tres: la baja no ocupa (D22, D41)",
      );
      assert.equal(
        await countRows(pool, "membership"),
        3,
        "la historia de la baja se conserva (D41)",
      );
    });
  },
);

integrationTest(
  "accepting an invitation does not consume a seat when the plan shrank below the limit",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const company = await seedCompany(pool);
      const owner = await seedUser(pool);
      const ownerRole = await seedRole(pool, {
        companyId: company.id,
        name: "Owner",
        isSystem: true,
      });
      const limit = { seats: 2 };
      const adapter = adapterOf(pool, {
        seats: seatLimitReader(
          () => limit.seats,
          (locked) => seatProbe(pool, locked),
        ),
      });
      const ownerMembership = membershipOf({
        companyId: company.id,
        userId: owner.id,
        roleIds: [ownerRole.id],
      });

      await adapter.memberships.insert(ownerMembership);

      // La invitacion se emitio cuando el plan tenia lugar para uno (el owner ocupa el otro).
      const issued = await inviting(
        adapter,
        company,
        ownerRole.id,
        ownerMembership,
        "guest@example.com",
      );

      // El plan se reduce: la compania queda con un asiento y una reserva viva, o sea por encima del
      // cupo. Es exactamente el caso que D25 describe.
      limit.seats = 1;

      // Control de que el cupo se sigue midiendo: invitar ahora se rechaza (D16).
      await assert.rejects(
        () => inviting(adapter, company, ownerRole.id, ownerMembership, "late@example.com"),
        (error) => {
          assert.equal(error.name, "SeatLimitReachedError");
          return true;
        },
        "una reserva nueva no entra en una compania por encima del cupo",
      );

      // D25: la que ya se emitio se acepta igual, porque convierte su reserva en membresia y no agrega
      // un asiento. Si `AcceptInvitation` mirara el cupo, esta linea se caeria.
      const accepted = await AcceptInvitation.execute(
        adapter.users,
        adapter.memberships,
        adapter.membershipExistence,
        adapter.roles,
        { ownerRoleId: async () => roleIdOf(ownerRole.id) },
        adapter.companies,
        adapter.invitations,
        adapter.challenges,
        adapter.companyPermissions,
        adapter.catalog,
        adapter.companyWork,
        adapter.tokens,
        adapter.ids,
        fixedClock(T0),
        { token: issued.token },
      );

      assert.equal(accepted.invitation.status, "accepted", "la invitacion emitida antes se canjea");
      assert.equal(accepted.membership.status, "active");
      assert.equal(
        await countRows(pool, "membership"),
        2,
        "la reserva se convirtio en membresia, sin sumar un asiento mas",
      );
      assert.equal(
        await adapter.pendingInvitations.countPendingByCompany(companyIdOf(company.id), at(0)),
        0,
        "ya no hay reservas: el total de asientos no cambio, siguio siendo uno",
      );
      assert.equal(await countWhere(pool, "invitation", "status = 'pending'", []), 0);
    });
  },
);

integrationTest("suspending a member does not free a seat, removing it does", async () => {
  await withAdapterDatabase(async ({ pool }) => {
    const company = await seedCompany(pool);
    const owner = await seedUser(pool);
    const member = await seedUser(pool, { email: "luis@example.com" });
    const ownerRole = await seedRole(pool, {
      companyId: company.id,
      name: "Owner",
      isSystem: true,
    });
    const memberRole = await seedRole(pool, { companyId: company.id, name: "Member" });
    const adapter = adapterOf(pool, {
      seats: seatLimitReader(2, (locked) => seatProbe(pool, locked)),
    });
    const ownerMembership = membershipOf({
      companyId: company.id,
      userId: owner.id,
      roleIds: [ownerRole.id],
    });
    const memberMembership = membershipOf({
      companyId: company.id,
      userId: member.id,
      roleIds: [memberRole.id],
    });

    await adapter.memberships.insert(ownerMembership);
    await adapter.memberships.insert(memberMembership);

    // Control positivo: con el cupo lleno, invitar se rechaza.
    await assert.rejects(
      () => inviting(adapter, company, ownerRole.id, ownerMembership, "early@example.com"),
      (error) => {
        assert.equal(error.name, "SeatLimitReachedError");
        return true;
      },
      "el cupo esta lleno antes de suspender",
    );

    const suspended = await SuspendMember.execute(
      adapter.memberships,
      adapter.sessions,
      adapter.companies,
      adapter.companyWork,
      fixedClock(T0),
      {
        companyId: company.id,
        ownerRoleId: ownerRole.id,
        membershipId: memberMembership.id.value,
        actor: actorOf(company, ownerMembership),
      },
    );

    assert.equal(suspended.membership.status, "suspended");

    // D26: la suspension no libera el lugar. Una invitacion nueva sigue sin entrar, que es lo que impide
    // usar suspensiones para esquivar el limite del plan.
    await assert.rejects(
      () =>
        inviting(adapter, company, ownerRole.id, ownerMembership, "after-suspension@example.com"),
      (error) => {
        assert.equal(error.name, "SeatLimitReachedError");
        return true;
      },
      "suspender no libera cupo (S20, D26)",
    );
    assert.equal(await countRows(pool, "membership"), 2, "la membresia suspendida sigue ocupando");

    // Control positivo: la baja definitiva es la unica que libera el asiento.
    await RemoveMember.execute(
      adapter.memberships,
      adapter.sessions,
      adapter.companies,
      adapter.companyWork,
      fixedClock(T0),
      {
        companyId: company.id,
        ownerRoleId: ownerRole.id,
        membershipId: memberMembership.id.value,
        actor: actorOf(company, ownerMembership),
      },
    );

    const invited = await inviting(
      adapter,
      company,
      ownerRole.id,
      ownerMembership,
      "after-suspension@example.com",
    );

    assert.equal(invited.invitation.status, "pending", "con el asiento libre la invitacion entra");
  });
});
