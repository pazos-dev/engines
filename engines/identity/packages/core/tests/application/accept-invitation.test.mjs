import assert from "node:assert/strict";
import test from "node:test";

import { Membership, User } from "../../dist/index.js";
import { buildMembership } from "./company-fakes.mjs";
import { buildUser, createInvitationWorld, OWNER_ROLE, OWNER_USER } from "./invitation-world.mjs";

const COMPANY = "company-1";
const INVITED = "invited@example.com";

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

test("acceptInvitation creates the user unverified and the membership active with the invited roles", async () => {
  // D40: el correo del invitado todavia no tiene usuario, asi que la aceptacion lo crea **sin
  // verificar** y emite su desafio de verificacion. D32: el correo lo manda el host, con el token
  // que el core devuelve.
  const world = createInvitationWorld({ maxUsers: 5 });
  await world.seedInvitation({ roleIds: ["r-accountant", "r-member"] });

  const { invitation, user, membership, emailVerificationToken } = await world.accept();

  assert.ok(user instanceof User);
  assert.equal(user.email.value, INVITED);
  assert.equal(user.status, "active");
  assert.equal(user.emailVerifiedAt, null);
  assert.equal(user.isEmailVerified, false);
  assert.equal(world.users.calls.insert, 1);

  assert.ok(membership instanceof Membership);
  assert.equal(membership.companyId.value, COMPANY);
  assert.equal(membership.userId.value, user.id.value);
  assert.equal(membership.status, "active");
  assert.deepEqual(
    membership.roleIds.map((roleId) => roleId.value),
    ["r-accountant", "r-member"],
  );

  assert.equal(invitation.status, "accepted");
  assert.equal(world.invitations.byId("invitation-1").status, "accepted");

  assert.equal(typeof emailVerificationToken, "string");
  const challenges = world.challenges.forUser(user.id, "verify_email");
  assert.equal(challenges.length, 1);
  assert.equal(challenges[0].challenge.tokenHash, await world.tokens.hash(emailVerificationToken));
});

test("acceptInvitation reuses the user that already owns the email", async () => {
  // D40: si el correo ya existe, la aceptacion crea la membresia y **no** otro usuario, y no hay
  // desafio de verificacion que emitir.
  const world = createInvitationWorld({ users: [buildUser({ id: "user-known" })] });
  await world.seedInvitation();

  const { user, membership, emailVerificationToken } = await world.accept();

  assert.equal(user.id.value, "user-known");
  assert.equal(world.users.calls.insert, 0);
  assert.equal(membership.userId.value, "user-known");
  assert.equal(emailVerificationToken, null);
  assert.equal(world.challenges.size(), 0);
});

test("acceptInvitation checks no seat limit even when the company is above it", async () => {
  // D25, la regla que se rompe "arreglando": aceptar convierte una plaza **reservada** en membresia,
  // asi que el total no cambia. Con el plan reducido y la compania por encima del cupo las
  // invitaciones ya emitidas se aceptan igual; lo que se bloquea es emitir nuevas.
  const world = createInvitationWorld({
    maxUsers: 1,
    memberships: [
      buildMembership({ id: "membership-1", userId: "user-1" }),
      buildMembership({ id: "membership-2", userId: "user-2" }),
      buildMembership({ id: "membership-3", userId: "user-3", status: "suspended" }),
    ],
  });
  await world.seedInvitation();

  const { membership } = await world.accept();

  assert.equal(membership.status, "active");
  // El owner de la compania y las tres membresias: la aceptacion no suma un asiento, convierte la
  // reserva que ya estaba contada.
  assert.equal(world.seatsInUse(), 5);
  // Ni el limite ni el conteo: sin lecturas de cupo no hay chequeo posible.
  assert.equal(world.seats.calls.maxUsers, 0);
  assert.equal(world.pendingInvitations.calls.countPendingByCompany, 0);
});

test("acceptInvitation runs inside the company lock of the invitation", async () => {
  const world = createInvitationWorld();
  await world.seedInvitation();
  world.journal.length = 0;

  await world.accept();

  // D16 y D24: aceptar es una mutacion con asiento de por medio, asi que serializa por compania; una
  // segunda aceptacion del mismo token espera a la primera y muere en el unico uso.
  assert.deepEqual(world.unitOfWork.locks, [COMPANY]);
  // A2/S2: los roles invitados se revalidan contra la compania adentro del bloqueo, antes de escribir
  // nada; el owner de la compania ya estaba en la base y no se toca.
  assert.deepEqual(world.journal, [
    "invitation.findByTokenHash",
    `lock:${COMPANY}`,
    "company.findById",
    "invitation.findById",
    "membership.existsByCompanyAndUser",
    "membership.insert",
    "invitation.update",
    `unlock:${COMPANY}`,
  ]);
});

test("acceptInvitation refuses an expired invitation and writes nothing", async () => {
  const world = createInvitationWorld({ now: "2024-05-02T00:00:00.000Z" });
  await world.seedInvitation();
  world.clock.advance(8 * 24 * 60 * 60 * 1000);

  await rejectsWith(world.accept(), "InvitationExpiredError");

  assert.equal(world.memberships.calls.insert, 0);
  assert.equal(world.users.calls.insert, 0);
  assert.equal(world.invitations.byId("invitation-1").status, "pending");
});

test("acceptInvitation is single use: the same token cannot accept twice", async () => {
  const world = createInvitationWorld();
  await world.seedInvitation();

  await world.accept();
  await rejectsWith(world.accept(), "InvitationTransitionError");

  assert.equal(world.invitations.byId("invitation-1").status, "accepted");
  // El owner de la compania y la membresia que creo la primera aceptacion: la segunda no agrega otra.
  assert.equal(world.memberships.size(), 2);
  assert.equal(world.users.calls.insert, 1);
});

test("acceptInvitation refuses a token that matches no invitation", async () => {
  const world = createInvitationWorld();

  await rejectsWith(world.accept({ token: "token-unknown" }), "InvitationTokenNotFoundError");

  assert.equal(world.invitations.calls.findById, 0);
  assert.equal(world.memberships.calls.insert, 0);
});

test("acceptInvitation refuses a user who already has a membership in the company", async () => {
  // El unico `membership(company_id, user_id)` de D35 no distingue estados: la fila de una baja sigue
  // ahi (D41). Reactivar es otra operacion, y la invitacion no se consume para que el host pueda
  // revocarla y liberar el lugar.
  const world = createInvitationWorld({
    users: [buildUser({ id: "user-1" })],
    memberships: [buildMembership({ id: "membership-1", userId: "user-1", status: "removed" })],
  });
  await world.seedInvitation();

  await rejectsWith(world.accept(), "MembershipAlreadyExistsError");

  assert.equal(world.memberships.size(), 2);
  assert.equal(world.invitations.byId("invitation-1").status, "pending");
});

test("acceptInvitation records the acceptance instant and preserves the inviter", async () => {
  const world = createInvitationWorld();
  await world.seedInvitation({ invitedByUserId: OWNER_USER });

  const { invitation } = await world.accept();

  assert.equal(invitation.acceptedAt, world.clock.now().toISOString());
  assert.equal(invitation.invitedByUserId, OWNER_USER);
  assert.equal(Object.hasOwn(invitation, "tokenHash"), false);
  assert.equal(
    world.invitations.byId("invitation-1").acceptedAt.getTime(),
    new Date(invitation.acceptedAt).getTime(),
  );
});

test("acceptInvitation rejects roles whose permissions now exceed the persisted inviter", async () => {
  const world = createInvitationWorld({
    roles: [
      { id: OWNER_ROLE, permissionKeys: ["inventory.stock.read"] },
      { id: "r-member", permissionKeys: ["inventory.stock.read"] },
    ],
  });
  await world.seedInvitation({ invitedByUserId: OWNER_USER, roleIds: ["r-member"] });

  // El rol cambio entre la emision y la aceptacion: ahora concede mas de lo que el emisor alcanza.
  world.roles.set({
    id: "r-member",
    permissionKeys: ["inventory.stock.read", "contability.entry.write"],
  });

  await rejectsWith(world.accept(), "RoleEscalationDeniedError");

  assert.equal(world.memberships.calls.insert, 0);
  assert.equal(world.users.calls.insert, 0);
  assert.equal(world.invitations.byId("invitation-1").status, "pending");
});

test("acceptInvitation refuses an invitation whose inviter is no longer eligible", async () => {
  const suspended = createInvitationWorld({
    memberships: [
      buildMembership({
        id: "membership-inviter",
        userId: "user-inviter",
        roleIds: [OWNER_ROLE],
        status: "suspended",
      }),
    ],
  });
  await suspended.seedInvitation({ invitedByUserId: "user-inviter" });

  await rejectsWith(suspended.accept(), "InvitationInviterNotEligibleError");
  assert.equal(suspended.memberships.calls.insert, 0);
  assert.equal(suspended.invitations.byId("invitation-1").status, "pending");

  const missing = createInvitationWorld();
  await missing.seedInvitation({ invitedByUserId: "user-ghost" });

  await rejectsWith(missing.accept(), "InvitationInviterNotEligibleError");
  assert.equal(missing.memberships.calls.insert, 0);
});

test("acceptInvitation refuses an invitation that promises the ownership role", async () => {
  const world = createInvitationWorld();
  await world.seedInvitation({ roleIds: [OWNER_ROLE] });

  await rejectsWith(world.accept(), "OwnershipRoleNotInvitableError");

  assert.equal(world.memberships.calls.insert, 0);
  assert.equal(world.invitations.byId("invitation-1").status, "pending");
});

test("acceptInvitation rejects a suspended or deleted existing account without touching it", async () => {
  for (const status of ["suspended", "deleted"]) {
    const world = createInvitationWorld({ users: [buildUser({ id: "user-known", status })] });
    await world.seedInvitation();

    await rejectsWith(world.accept(), "InvitationRecipientNotActiveError");

    assert.equal(world.users.calls.insert, 0, `${status}: no crea otro usuario`);
    assert.equal(world.users.calls.update, 0, `${status}: no reescribe la cuenta`);
    assert.equal(world.memberships.calls.insert, 0, `${status}: no crea membresia`);
    assert.equal(world.challenges.size(), 0, `${status}: no emite desafio`);
    assert.equal(world.invitations.byId("invitation-1").status, "pending");
  }
});

test("acceptInvitation never touches credentials, verification or sessions of an existing account", async () => {
  for (const emailVerifiedAt of [undefined, new Date("2024-01-01T00:00:00.000Z")]) {
    const known = buildUser({ id: "user-known", emailVerifiedAt });
    const world = createInvitationWorld({ users: [known] });
    await world.seedInvitation();

    const { user, membership, emailVerificationToken } = await world.accept();

    assert.equal(user.id.value, "user-known");
    assert.equal(user.status, "active");
    assert.equal(user.emailVerifiedAt?.getTime(), emailVerifiedAt?.getTime());
    assert.equal(emailVerificationToken, null);
    assert.equal(world.users.calls.insert, 0);
    assert.equal(world.users.calls.update, 0);
    assert.equal(world.challenges.size(), 0);
    assert.equal(membership.userId.value, "user-known");
  }
});
