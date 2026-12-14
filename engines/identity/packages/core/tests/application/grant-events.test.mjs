import assert from "node:assert/strict";
import test from "node:test";

import { assertCarriesNoSecret, onlyEvent } from "./event-assertions.mjs";
import {
  buildUser,
  createInvitationWorld,
  INVITED,
  INVITED_TOKEN,
  COMPANY as INVITATION_COMPANY,
} from "./invitation-world.mjs";
import {
  ADMIN_ROLE,
  ADMIN_USER,
  aWorld,
  COMPANY,
  OWNER_USER,
  READER_ROLE,
  WIDE_ROLE,
} from "./role-world.mjs";

/**
 * Los eventos de la invitacion y de la administracion de roles (T13, D36).
 *
 * La invitacion es el caso que mas se puede romper: es el unico hecho que tiene un secreto en la mano
 * al mismo tiempo que un correo en claro, y ninguno de los dos puede salir en el evento (D32, D37).
 */

test("inviteMember returns a MemberInvited event that names the invitation and its roles only", async () => {
  const world = createInvitationWorld({ maxUsers: 3 });

  const { invitation, events } = await world.invite({ roleIds: ["r-accountant", "r-member"] });
  const event = onlyEvent(events);

  assert.equal(event.type, "MemberInvited");
  assert.equal(event.companyId, INVITATION_COMPANY);
  assert.equal(event.invitationId, invitation.id.value);
  assert.deepEqual(event.roleIds, ["r-accountant", "r-member"]);
  assert.equal(event.expiresAt, invitation.expiresAt.getTime());
  assert.deepEqual(Object.keys(event).toSorted(), [
    "companyId",
    "expiresAt",
    "invitationId",
    "occurredAt",
    "roleIds",
    "type",
  ]);
});

test("the invitation event carries neither the invited email nor the token", async () => {
  const world = createInvitationWorld({ maxUsers: 3 });

  const { token, events } = await world.invite({ email: INVITED });

  assertCarriesNoSecret(events, [token, await world.tokens.hash(token), INVITED]);
});

test("resendInvitation returns a fresh MemberInvited for the invitation that replaced the old one", async () => {
  const world = createInvitationWorld({ maxUsers: 3 });
  await world.seedInvitation();
  const previous = world.invitations.byId("invitation-1");

  const { invitation, token, events } = await world.resend();
  const event = onlyEvent(events);

  assert.equal(event.type, "MemberInvited");
  assert.equal(event.invitationId, invitation.id.value);
  assert.notEqual(invitation.id.value, previous.id.value);
  assertCarriesNoSecret(events, [token, await world.tokens.hash(token), INVITED]);
});

test("acceptInvitation returns a MemberJoined event for the membership it created", async () => {
  const world = createInvitationWorld({ maxUsers: 3 });
  await world.seedInvitation();

  const { user, membership, events } = await world.accept();
  const event = onlyEvent(events);

  assert.equal(event.type, "MemberJoined");
  assert.equal(event.companyId, INVITATION_COMPANY);
  assert.equal(event.membershipId, membership.id.value);
  assert.equal(event.userId, user.id.value);
  assertCarriesNoSecret(events, [INVITED_TOKEN, await world.tokens.hash(INVITED_TOKEN), INVITED]);
});

test("assignRole returns a RoleAssigned event for the role it assigned", async () => {
  const world = aWorld();

  const { membership, events } = await world.assign();
  const event = onlyEvent(events);

  assert.equal(event.type, "RoleAssigned");
  assert.equal(event.companyId, COMPANY);
  assert.equal(event.membershipId, membership.id.value);
  assert.equal(event.roleId, READER_ROLE);
  assert.equal(event.occurredAt, world.clock.now().getTime());
});

test("updateRolePermissions returns a RolePermissionsChanged event with the keys the role kept", async () => {
  const world = aWorld();

  const { role, events } = await world.update({
    roleId: ADMIN_ROLE,
    actorUserId: OWNER_USER,
    permissionKeys: ["inventory.stock.read", "inventory.stock.transfer"],
  });
  const event = onlyEvent(events);

  assert.equal(event.type, "RolePermissionsChanged");
  assert.equal(event.companyId, COMPANY);
  assert.equal(event.roleId, role.id.value);
  assert.deepEqual(event.permissionKeys, ["inventory.stock.read", "inventory.stock.transfer"]);
});

test("a refused grant returns no events and does not touch the roles", async () => {
  const world = aWorld();

  const error = await world
    .assign({ actorUserId: ADMIN_USER, roleId: WIDE_ROLE })
    .catch((caught) => caught);

  assert.equal(error.name, "RoleEscalationDeniedError");
  assert.ok(!("events" in error), "a rejection must not carry events");
  assert.deepEqual(
    world.memberships.byId("m-2").roleIds.map((roleId) => roleId.value),
    [ADMIN_ROLE],
  );
});

test("an invitation the aggregate refuses returns no events", async () => {
  const world = createInvitationWorld({ maxUsers: 0, users: [buildUser()] });

  const error = await world.invite().catch((caught) => caught);

  assert.equal(error.name, "SeatLimitReachedError");
  assert.ok(!("events" in error), "a rejection must not carry events");
  assert.equal(world.invitations.size(), 0);
});
