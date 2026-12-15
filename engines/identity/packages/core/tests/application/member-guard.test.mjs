import assert from "node:assert/strict";
import test from "node:test";

import { OwnershipError, TransferOwnership } from "../../dist/index.js";
import {
  buildCompany,
  buildMembership,
  createCompanyRepository,
  createCompanyUnitOfWork,
  createMembershipRepository,
} from "./company-fakes.mjs";
import { createClock } from "./fakes.mjs";
import { COMPANY, createInvitationWorld, OWNER_ROLE, OWNER_USER } from "./invitation-world.mjs";

/**
 * Las guardas de A2 y A3 en los caminos que dan acceso a la compania: invitar, aceptar y transferir.
 *
 * Complementa a `invite-member.test.mjs` y `accept-invitation.test.mjs`, que prueban el ciclo de vida:
 * aca se afirma que ninguno de los tres entrega privilegios sin actor —o sin que el rol exista
 * todavia—, que era el hueco de S2.
 */

const OTHER_COMPANY = "company-2";

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

test("inviteMember refuses a role that grants a key the actor does not have", async () => {
  const world = createInvitationWorld({
    maxUsers: 5,
    roles: [
      { id: OWNER_ROLE, permissionKeys: ["inventory.stock.read"] },
      { id: "r-member" },
      { id: "r-wide", permissionKeys: ["inventory.stock.read", "contability.entry.write"] },
    ],
  });

  // A2/D23: la invitacion es uno de los caminos que concede privilegios, no solo `AssignRole`.
  await rejectsWith(world.invite({ roleIds: ["r-wide"] }), "RoleEscalationDeniedError");
  assert.equal(world.invitations.calls.insert, 0);
  assert.equal(world.tokens.calls.issue, 0);
});

test("inviteMember refuses to promise the ownership role, even from an active owner", async () => {
  const world = createInvitationWorld({ maxUsers: 5 });

  // A3/S9: la aceptacion no pasa por ninguna regla del ownership. Se entrega el gobierno sobre una
  // membresia que existe, por `AssignRole` o `TransferOwnership`, nunca a un correo.
  await rejectsWith(world.invite({ roleIds: [OWNER_ROLE] }), "OwnershipRoleNotInvitableError");
  assert.equal(world.invitations.calls.insert, 0);
  assert.equal(world.tokens.calls.issue, 0);
});

test("inviteMember refuses a missing or foreign actor context", async () => {
  const world = createInvitationWorld({ maxUsers: 5 });

  await rejectsWith(world.invite({ actor: null }), "ActorContextRequiredError");
  await rejectsWith(
    world.invite({ actor: { companyId: OTHER_COMPANY, userId: OWNER_USER, membershipId: "m-9" } }),
    "ActorCompanyMismatchError",
  );
  assert.equal(world.invitations.calls.insert, 0);
});

test("inviteMember refuses an inactive actor", async () => {
  const world = createInvitationWorld({
    maxUsers: 5,
    memberships: [
      buildMembership({
        id: "membership-1",
        userId: "user-1",
        roleIds: [OWNER_ROLE],
        status: "suspended",
      }),
    ],
    actor: { companyId: COMPANY, userId: "user-1", membershipId: "membership-1" },
  });

  await rejectsWith(world.invite(), "ActorMembershipInactiveError");
  assert.equal(world.invitations.calls.insert, 0);
});

test("acceptInvitation revalidates the invited roles against the company at accept time", async () => {
  // S2/D35: entre la emision y la aceptacion la fila pudo quedar apuntando a un rol de otra compania.
  // Aceptar no escribe una referencia que la clave foranea compuesta rechazaria al final.
  const world = createInvitationWorld({
    maxUsers: 5,
    roles: [{ id: OWNER_ROLE }, { id: "r-member" }],
  });
  await world.seedInvitation({ roleIds: ["r-member", "r-other-company"] });

  await rejectsWith(world.accept(), "RoleNotFoundError");

  assert.equal(world.memberships.calls.insert, 0);
  assert.equal(world.users.calls.insert, 0);
  assert.equal(world.invitations.byId("invitation-1").status, "pending");
});

test("acceptInvitation refuses a role that was deleted between issue and accept", async () => {
  const world = createInvitationWorld({ maxUsers: 5, roles: [{ id: OWNER_ROLE }] });
  await world.seedInvitation({ roleIds: ["r-member"] });

  // El rol se borro despues de emitir: aceptar le daria a la persona un rol que ya no existe.
  await rejectsWith(world.accept(), "RoleNotFoundError");
  assert.equal(world.memberships.calls.insert, 0);
  assert.equal(world.users.calls.insert, 0);
});

test("acceptInvitation still accepts the roles that the company keeps", async () => {
  const world = createInvitationWorld({ maxUsers: 5 });
  await world.seedInvitation({ roleIds: ["r-member"] });

  // Control positivo de la revalidacion: el mismo camino, con un rol vigente, entra.
  const { membership } = await world.accept();

  assert.equal(membership.status, "active");
  assert.equal(world.invitations.byId("invitation-1").status, "accepted");
});

function transferWorld(memberships) {
  const journal = [];
  const world = {
    journal,
    clock: createClock(),
    memberships: createMembershipRepository(memberships, { journal }),
    companies: createCompanyRepository([buildCompany({ id: COMPANY })]),
    unitOfWork: createCompanyUnitOfWork({ journal }),
  };

  world.transfer = (input = {}) =>
    TransferOwnership.execute(world.memberships, world.companies, world.unitOfWork, world.clock, {
      companyId: COMPANY,
      ownerRoleId: OWNER_ROLE,
      toMembershipId: "membership-2",
      actor: { companyId: COMPANY, userId: "user-1", membershipId: "membership-1" },
      ...input,
    });

  return world;
}

test("transferOwnership resolves the actor inside the lock and refuses a foreign context", async () => {
  const world = transferWorld([
    buildMembership({ id: "membership-1", userId: "user-1", roleIds: [OWNER_ROLE] }),
    buildMembership({ id: "membership-2", userId: "user-2", roleIds: ["r-member"] }),
  ]);

  await rejectsWith(
    world.transfer({ actor: { companyId: OTHER_COMPANY, userId: "user-1", membershipId: "m-1" } }),
    "ActorCompanyMismatchError",
  );
  await rejectsWith(world.transfer({ actor: null }), "ActorContextRequiredError");

  assert.equal(world.memberships.calls.update, 0);
  assert.deepEqual(world.unitOfWork.locks, [COMPANY, COMPANY]);
});

test("transferOwnership refuses a context that declares another user's membership", async () => {
  const world = transferWorld([
    buildMembership({ id: "membership-1", userId: "user-1", roleIds: [OWNER_ROLE] }),
    buildMembership({ id: "membership-2", userId: "user-2", roleIds: [OWNER_ROLE] }),
    buildMembership({ id: "membership-3", userId: "user-3", roleIds: ["r-member"] }),
  ]);

  await rejectsWith(
    world.transfer({
      toMembershipId: "membership-3",
      actor: { companyId: COMPANY, userId: "user-1", membershipId: "membership-2" },
    }),
    "ActorMembershipMismatchError",
  );
  assert.equal(world.memberships.calls.update, 0);
});

test("transferOwnership hands the ownership to the target only for the actor", async () => {
  const world = transferWorld([
    buildMembership({ id: "membership-1", userId: "user-1", roleIds: [OWNER_ROLE] }),
    buildMembership({ id: "membership-2", userId: "user-2", roleIds: ["r-member"] }),
  ]);

  await world.transfer();

  // El que cede es el actor: no hay forma de nombrar a otro owner como origen (A2).
  assert.deepEqual(
    world.memberships.byId("membership-1").roleIds.map((roleId) => roleId.value),
    [],
  );
  assert.deepEqual(
    world.memberships.byId("membership-2").roleIds.map((roleId) => roleId.value),
    ["r-member", OWNER_ROLE],
  );
});

test("a non-owner cannot take the ownership away from an owner through the transfer", async () => {
  const world = transferWorld([
    buildMembership({ id: "membership-1", userId: "user-1", roleIds: [OWNER_ROLE] }),
    buildMembership({ id: "membership-2", userId: "user-2", roleIds: ["r-member"] }),
  ]);

  await assert.rejects(
    world.transfer({
      actor: { companyId: COMPANY, userId: "user-2", membershipId: "membership-2" },
    }),
    (error) => {
      assert.ok(error instanceof OwnershipError);
      assert.equal(error.name, "OwnershipTransferRequiresOwnerError");
      return true;
    },
  );
  assert.deepEqual(
    world.memberships.byId("membership-1").roleIds.map((roleId) => roleId.value),
    [OWNER_ROLE],
  );
  assert.equal(world.memberships.calls.update, 0);
});
