import assert from "node:assert/strict";
import test from "node:test";

import { INVITATION_TTL_MS } from "../../dist/index.js";
import { buildMembership } from "./company-fakes.mjs";
import {
  buildInvitation,
  createInvitationWorld,
  OWNER_ROLE,
  OWNER_USER,
} from "./invitation-world.mjs";

const COMPANY = "company-1";

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

test("resendInvitation revokes the pending one and issues a new token", async () => {
  const world = createInvitationWorld({ maxUsers: 5 });
  await world.seedInvitation({ roleIds: ["r-accountant"] });

  const { invitation, token } = await world.resend();

  // La vieja queda revocada y la nueva pending, con el mismo correo y los mismos roles.
  assert.equal(world.invitations.byId("invitation-1").status, "revoked");
  assert.equal(world.invitations.byId("invitation-1").occupiesSeat, false);
  assert.equal(invitation.status, "pending");
  assert.equal(invitation.email, "invited@example.com");
  assert.deepEqual(invitation.roleIds, ["r-accountant"]);
  assert.equal(Object.hasOwn(invitation, "tokenHash"), false);
  const stored = world.invitations.byId(invitation.id);
  assert.notEqual(world.invitations.byId("invitation-1").tokenHash, stored.tokenHash);
  assert.equal(stored.tokenHash, await world.tokens.hash(token));
  assert.equal(
    new Date(invitation.expiresAt).getTime(),
    world.clock.now().getTime() + INVITATION_TTL_MS,
  );
});

test("resendInvitation does not move the seat count and never reads the limit", async () => {
  // El asiento reservado no se mueve: se revoca y la reposicion lo toma en la misma unidad bloqueada,
  // asi que no hay numero que contar ni limite que consultar.
  const world = createInvitationWorld({ maxUsers: 1 });
  await world.seedInvitation();
  const reservedBefore = world.invitations.pendingCount(COMPANY);

  await world.resend();

  assert.equal(reservedBefore, 1);
  assert.equal(world.invitations.pendingCount(COMPANY), 1);
  assert.equal(world.seats.calls.maxUsers, 0);
  assert.equal(world.pendingInvitations.calls.countPendingByCompany, 0);
  assert.deepEqual(world.journal, [
    `lock:${COMPANY}`,
    "company.findById",
    "membership.findByCompanyAndUser",
    "invitation.findById",
    "invitation.update",
    "invitation.insert",
    `unlock:${COMPANY}`,
  ]);
});

test("resendInvitation runs inside the company lock", async () => {
  const world = createInvitationWorld();
  await world.seedInvitation();
  world.journal.length = 0;

  await world.resend();

  assert.deepEqual(world.unitOfWork.locks, [COMPANY]);
});

test("resendInvitation refuses an invitation that already expired", async () => {
  // L17: primero vence y despues se revoca. Reenviar una vencida dejaria un registro que dice
  // "revocada" cuando en realidad vencio.
  const world = createInvitationWorld({ now: "2024-05-02T00:00:00.000Z" });
  await world.seedInvitation();
  world.clock.advance(8 * 24 * 60 * 60 * 1000);

  await rejectsWith(world.resend(), "InvitationExpiredError");

  assert.equal(world.invitations.calls.insert, 0);
  assert.equal(world.invitations.byId("invitation-1").status, "pending");
});

test("resendInvitation refuses an invitation outside the company", async () => {
  const world = createInvitationWorld({
    memberships: [
      buildMembership({
        id: "membership-owner-2",
        companyId: "company-2",
        userId: OWNER_USER,
        roleIds: [OWNER_ROLE],
      }),
    ],
  });
  await world.seedInvitation({ id: "invitation-1" });

  await rejectsWith(world.resend({ invitationId: "invitation-9" }), "InvitationNotFoundError");
  await rejectsWith(
    world.resend({
      companyId: "company-2",
      ownerRoleId: OWNER_ROLE,
      invitationId: "invitation-1",
      actor: { companyId: "company-2", userId: OWNER_USER, membershipId: "membership-owner-2" },
    }),
    "InvitationNotFoundError",
  );
  assert.equal(world.invitations.calls.insert, 0);
});

test("revokeInvitation frees the seat so the company can invite again", async () => {
  // S15/D19: mientras la invitacion esta pendiente, el unico asiento libre esta reservado y nadie mas
  // entra. Revocarla lo libera, y el mismo cupo admite la siguiente. El owner ocupa el otro asiento.
  const world = createInvitationWorld({ maxUsers: 2 });
  await world.seedInvitation({ email: "first@example.com" });

  await rejectsWith(world.invite({ email: "second@example.com" }), "SeatLimitReachedError");

  const { invitation } = await world.revoke();

  assert.equal(invitation.status, "revoked");
  assert.equal(world.invitations.byId(invitation.id).occupiesSeat, false);
  assert.equal(world.invitations.pendingCount(COMPANY), 0);

  const second = await world.invite({ email: "second@example.com" });

  assert.equal(second.invitation.status, "pending");
  assert.equal(world.invitations.pendingCount(COMPANY), 1);
});

test("revokeInvitation also frees the seat a membership was waiting for", async () => {
  // El mismo efecto sobre el borde del cupo: el owner + 1 membresia + 1 pendiente con limite 3 es el
  // limite exacto.
  const world = createInvitationWorld({
    maxUsers: 3,
    memberships: [buildMembership({ id: "membership-1", userId: "user-1" })],
  });
  await world.seedInvitation();

  await rejectsWith(world.invite({ email: "other@example.com" }), "SeatLimitReachedError");
  await world.revoke();
  await world.invite({ email: "other@example.com" });

  assert.equal(world.invitations.pendingCount(COMPANY), 1);
});

test("revokeInvitation runs inside the company lock and touches no seat port", async () => {
  const world = createInvitationWorld();
  await world.seedInvitation();
  world.journal.length = 0;

  await world.revoke();

  // Revocar libera un asiento, asi que serializa con invitar y con aceptar (D16, L25). No consulta el
  // limite: liberar lugar nunca puede pasarse del cupo.
  assert.deepEqual(world.journal, [
    `lock:${COMPANY}`,
    "company.findById",
    "membership.findByCompanyAndUser",
    "invitation.findById",
    "invitation.update",
    `unlock:${COMPANY}`,
  ]);
  assert.equal(world.seats.calls.maxUsers, 0);
});

test("revokeInvitation refuses an invitation that is no longer pending", async () => {
  const world = createInvitationWorld({
    invitations: [buildInvitation({ status: "accepted" })],
  });

  await rejectsWith(world.revoke(), "InvitationTransitionError");

  assert.equal(world.invitations.calls.update, 0);
  assert.equal(world.invitations.byId("invitation-1").status, "accepted");
});

test("revokeInvitation refuses an invitation that already expired", async () => {
  const world = createInvitationWorld({ now: "2024-05-02T00:00:00.000Z" });
  await world.seedInvitation();
  world.clock.advance(8 * 24 * 60 * 60 * 1000);

  await rejectsWith(world.revoke(), "InvitationExpiredError");
  assert.equal(world.invitations.calls.update, 0);
});

test("resendInvitation requires the actor context and writes nothing without it", async () => {
  const world = createInvitationWorld();
  await world.seedInvitation();

  await rejectsWith(world.resend({ actor: null }), "ActorContextRequiredError");
  await rejectsWith(
    world.resend({ actor: { companyId: "company-2", userId: OWNER_USER, membershipId: "m-9" } }),
    "ActorCompanyMismatchError",
  );

  assert.equal(world.invitations.byId("invitation-1").status, "pending");
  assert.equal(world.invitations.calls.update, 0);
  assert.equal(world.invitations.calls.insert, 0);
});

test("resendInvitation revalidates the invited roles against the company", async () => {
  const missing = createInvitationWorld({ roles: [{ id: OWNER_ROLE }] });
  await missing.seedInvitation({ roleIds: ["r-member"] });

  await rejectsWith(missing.resend(), "RoleNotFoundError");
  assert.equal(missing.invitations.byId("invitation-1").status, "pending");
  assert.equal(missing.invitations.calls.update, 0);

  const owner = createInvitationWorld();
  await owner.seedInvitation({ roleIds: [OWNER_ROLE] });

  await rejectsWith(owner.resend(), "OwnershipRoleNotInvitableError");
  assert.equal(owner.invitations.byId("invitation-1").status, "pending");
  assert.equal(owner.tokens.calls.issue, 0);
});

test("resendInvitation refuses roles the actor can no longer grant", async () => {
  const world = createInvitationWorld({
    roles: [
      { id: OWNER_ROLE, permissionKeys: ["inventory.stock.read"] },
      { id: "r-member", permissionKeys: ["contability.entry.write"] },
    ],
  });
  await world.seedInvitation({ roleIds: ["r-member"] });

  await rejectsWith(world.resend(), "RoleEscalationDeniedError");

  assert.equal(world.invitations.byId("invitation-1").status, "pending");
  assert.equal(world.invitations.calls.update, 0);
  assert.equal(world.invitations.calls.insert, 0);
});

test("resendInvitation records the new inviter and the revocation instant", async () => {
  const world = createInvitationWorld();
  await world.seedInvitation();

  const { invitation } = await world.resend();

  const old = world.invitations.byId("invitation-1");
  assert.equal(old.status, "revoked");
  assert.equal(old.revokedAt.getTime(), world.clock.now().getTime());
  assert.equal(invitation.invitedByUserId, OWNER_USER);
});

test("revokeInvitation requires the actor context and records the revocation", async () => {
  const world = createInvitationWorld();
  await world.seedInvitation({ invitedByUserId: OWNER_USER });

  await rejectsWith(world.revoke({ actor: null }), "ActorContextRequiredError");
  await rejectsWith(
    world.revoke({ actor: { companyId: "company-2", userId: OWNER_USER, membershipId: "m-9" } }),
    "ActorCompanyMismatchError",
  );
  assert.equal(world.invitations.byId("invitation-1").status, "pending");

  const { invitation } = await world.revoke();

  assert.equal(invitation.status, "revoked");
  assert.equal(invitation.revokedAt, world.clock.now().toISOString());
  assert.equal(invitation.invitedByUserId, OWNER_USER);
});
