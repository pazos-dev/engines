import assert from "node:assert/strict";
import test from "node:test";

import { INVITATION_TTL_MS, Invitation } from "../../dist/index.js";
import { buildMembership } from "./company-fakes.mjs";
import { createInvitationWorld } from "./invitation-world.mjs";

const COMPANY = "company-1";

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

test("inviteMember reserves a seat with a hashed token and hands the raw token to the host", async () => {
  const world = createInvitationWorld({ maxUsers: 3 });

  const { invitation, token } = await world.invite({
    email: "Ana@Example.COM",
    roleIds: ["r-accountant", "r-member"],
  });

  assert.ok(invitation instanceof Invitation);
  assert.equal(invitation.id.value, world.ids.issued[0]);
  assert.equal(invitation.companyId.value, COMPANY);
  // El correo se guarda normalizado: es la clave sobre la que despues se resuelve al aceptar (D40).
  assert.equal(invitation.email.value, "ana@example.com");
  assert.equal(invitation.status, "pending");
  assert.ok(invitation.occupiesSeat);
  assert.deepEqual(
    invitation.roleIds.map((roleId) => roleId.value),
    ["r-accountant", "r-member"],
  );

  // El token crudo se entrega una sola vez; lo que se persiste es su hash (D19, D32).
  assert.equal(invitation.tokenHash, await world.tokens.hash(token));
  assert.notEqual(invitation.tokenHash, token);
  assert.equal(world.invitations.size(), 1);
  assert.equal(world.invitations.byId(invitation.id.value).tokenHash, invitation.tokenHash);
});

test("inviteMember gives the invitation the TTL constant measured for it", async () => {
  const world = createInvitationWorld();

  const { invitation } = await world.invite();

  assert.equal(invitation.expiresAt.getTime(), world.clock.now().getTime() + INVITATION_TTL_MS);
  // Vencida a los siete dias: el borde lo decide el agregado, no este caso de uso.
  assert.equal(invitation.isExpiredAt(new Date(invitation.expiresAt.getTime() - 1)), false);
  assert.equal(invitation.isExpiredAt(invitation.expiresAt), true);
});

test("inviteMember resolves the actor and reads the seat limit inside the company lock", async () => {
  const world = createInvitationWorld({ maxUsers: 5 });

  await world.invite();

  // A2/D16: primero el bloqueo, despues el actor, despues `maxUsers`, despues el conteo, y recien ahi
  // la escritura. Resolver el actor antes del bloqueo dejaria actuar a una membresia que ya no esta.
  assert.deepEqual(world.journal, [
    `lock:${COMPANY}`,
    "membership.findByCompanyAndUser",
    "invitation.findPendingByEmail",
    "seat-limit.maxUsers",
    "membership.listByCompany",
    "invitation.countPendingByCompany",
    "invitation.insert",
    `unlock:${COMPANY}`,
  ]);
  assert.deepEqual(world.unitOfWork.locks, [COMPANY]);
  assert.deepEqual(world.pendingInvitations.calls.now, [world.clock.now()]);
});

test("inviteMember refuses a company whose seats are taken by memberships", async () => {
  const world = createInvitationWorld({
    maxUsers: 3,
    memberships: [
      buildMembership({ id: "membership-1", userId: "user-1" }),
      buildMembership({ id: "membership-2", userId: "user-2", status: "suspended" }),
    ],
  });

  await rejectsWith(world.invite(), "SeatLimitReachedError");

  assert.equal(world.invitations.calls.insert, 0);
  assert.equal(world.invitations.size(), 0);
});

test("inviteMember refuses a company whose last seat is reserved by a pending invitation", async () => {
  // S15/D19: una invitacion emitida reserva lugar desde que se emite, asi que el owner + 1 membresia
  // + 1 pendiente con limite 3 no deja entrar a nadie mas.
  const world = createInvitationWorld({
    maxUsers: 3,
    memberships: [buildMembership({ id: "membership-1", userId: "user-1" })],
  });
  await world.seedInvitation({ id: "invitation-1", email: "someone@example.com" });

  await rejectsWith(world.invite({ email: "other@example.com" }), "SeatLimitReachedError");

  assert.equal(world.invitations.size(), 1);
  assert.equal(world.invitations.calls.insert, 0);
});

test("inviteMember accepts the seat just below the limit and refuses the one over it", async () => {
  // El owner ocupa el primer asiento, asi que con limite 3 y una membresia mas queda uno libre.
  const below = createInvitationWorld({ maxUsers: 3, memberships: [buildMembership()] });

  await below.invite();
  assert.equal(below.invitations.pendingCount(COMPANY), 1);

  const atTheLimit = createInvitationWorld({ maxUsers: 2, memberships: [buildMembership()] });

  await rejectsWith(atTheLimit.invite(), "SeatLimitReachedError");
  assert.equal(atTheLimit.invitations.pendingCount(COMPANY), 0);
});

test("inviteMember counts a suspended membership as one seat, not zero and not two", async () => {
  // D26/S20: suspender no libera cupo, pero tampoco lo multiplica. El owner + una activa + una
  // suspendida son tres asientos; con limite 3 no entra una invitacion, con limite 4 si.
  const suspended = [buildMembership({ id: "membership-1", userId: "user-1" })];
  const withSuspension = [
    ...suspended,
    buildMembership({ id: "membership-2", userId: "user-2", status: "suspended" }),
  ];

  const full = createInvitationWorld({ maxUsers: 3, memberships: withSuspension });
  await rejectsWith(full.invite(), "SeatLimitReachedError");

  const roomForOne = createInvitationWorld({ maxUsers: 4, memberships: withSuspension });
  await roomForOne.invite();
  assert.equal(roomForOne.invitations.pendingCount(COMPANY), 1);
});

test("inviteMember refuses a malformed email before touching any port", async () => {
  const world = createInvitationWorld();

  await rejectsWith(world.invite({ email: "ana@" }), "InvalidEmailError");

  assert.deepEqual(world.journal, []);
  assert.equal(world.tokens.calls.issue, 0);
});

test("inviteMember refuses a role that is not in the company and writes nothing", async () => {
  const world = createInvitationWorld({ maxUsers: 5 });

  await rejectsWith(world.invite({ roleIds: ["r-member", "r-unknown"] }), "RoleNotFoundError");

  assert.equal(world.invitations.calls.insert, 0);
  assert.equal(world.invitations.size(), 0);
  assert.equal(world.tokens.calls.issue, 0);
});

test("inviteMember refuses a role with the same id from another company", async () => {
  const world = createInvitationWorld({
    maxUsers: 5,
    roles: [{ id: "r-member", companyId: "company-2" }],
  });

  await rejectsWith(world.invite(), "RoleNotFoundError");
  assert.equal(world.invitations.calls.insert, 0);
});

test("inviteMember does not count an expired pending invitation as a reserved seat", async () => {
  const world = createInvitationWorld({ maxUsers: 2 });
  await world.seedInvitation({ expiresAt: new Date("2024-04-30T00:00:00.000Z") });

  const { invitation } = await world.invite({ email: "new@example.com" });

  assert.equal(invitation.status, "pending");
  assert.equal(world.invitations.size(), 2);
  assert.equal(world.invitations.pendingCount(COMPANY, world.clock.now()), 1);
});

test("inviteMember names the seat limit and never the plan", async () => {
  const world = createInvitationWorld({ maxUsers: 0 });

  // El plan es del host (D18): el motor conoce un numero y lo dice, nada mas.
  await assert.rejects(world.invite(), (error) => {
    assert.equal(error.name, "SeatLimitReachedError");
    assert.match(error.message, /0/);
    assert.doesNotMatch(error.message, /plan|subscription|billing/i);
    return true;
  });
  assert.equal(world.tokens.calls.issue, 0);
});

test("inviteMember records the inviter user from the actor context", async () => {
  const world = createInvitationWorld({ maxUsers: 5 });

  const { invitation } = await world.invite();

  assert.equal(invitation.invitedByUserId?.value, "user-owner");
  assert.equal(world.invitations.byId(invitation.id.value).invitedByUserId.value, "user-owner");
});

test("inviteMember rejects a duplicate pending invitation for the same normalized email", async () => {
  const world = createInvitationWorld({ maxUsers: 5 });

  const first = await world.invite({ email: "Ana@Example.COM" });

  await rejectsWith(world.invite({ email: "ana@example.com" }), "InvitationAlreadyPendingError");

  assert.equal(world.invitations.size(), 1);
  assert.equal(world.invitations.byId(first.invitation.id.value).status, "pending");
  assert.equal(world.tokens.calls.issue, 1);
});

test("inviteMember supersedes an expired pending invitation for the same email", async () => {
  const world = createInvitationWorld({ maxUsers: 5 });
  await world.seedInvitation({ id: "invitation-old", email: "ana@example.com" });
  world.clock.advance(8 * 24 * 60 * 60 * 1000);

  const { invitation } = await world.invite({ email: "ana@example.com" });

  assert.equal(world.invitations.byId("invitation-old").status, "expired");
  assert.notEqual(invitation.id.value, "invitation-old");
  assert.equal(invitation.status, "pending");
  assert.equal(world.invitations.pendingCount(COMPANY, world.clock.now()), 1);
});
