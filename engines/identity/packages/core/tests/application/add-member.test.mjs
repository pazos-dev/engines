import assert from "node:assert/strict";
import test from "node:test";

import { AddMember, Membership, RemoveMember } from "../../dist/index.js";
import {
  buildMembership,
  createBarrier,
  createCompanyUnitOfWork,
  createMembershipRepository,
} from "./company-fakes.mjs";
import { createClock, createIdGenerator } from "./fakes.mjs";
import { createRoleReader } from "./role-reader-fakes.mjs";
import { createPendingInvitationReader, createSeatLimitReader } from "./seat-fakes.mjs";

const COMPANY = "company-1";

/**
 * Una compania con su cupo. `maxUsers` es lo que el host resuelve por el plan (D18) y `pending` son
 * las invitaciones pendientes ya emitidas, que reservan lugar desde que se emiten (S15, D19).
 */
function setup({ maxUsers = 10, memberships = [], pending = 0, barrier, roles } = {}) {
  const journal = [];
  const world = {
    journal,
    ids: createIdGenerator("id"),
    clock: createClock(),
    memberships: createMembershipRepository(memberships, { journal }),
    roles: createRoleReader(roles),
    unitOfWork: createCompanyUnitOfWork({ journal, barrier }),
    seats: createSeatLimitReader(maxUsers, { journal }),
    invitations: createPendingInvitationReader(pending, { journal }),
  };

  world.add = (input = {}) =>
    AddMember.execute(
      world.memberships,
      world.roles,
      world.seats,
      world.invitations,
      world.unitOfWork,
      world.ids,
      world.clock,
      { companyId: COMPANY, userId: "user-new", roleIds: ["r-member"], ...input },
    );

  /** Los asientos ocupados hoy, contados como manda D19/D26. */
  world.seatsInUse = () =>
    world.memberships.all().filter((membership) => membership.occupiesSeat).length;

  return world;
}

function anActive(id, userId, roleIds = ["r-member"], status) {
  return buildMembership({ id, userId, roleIds, status });
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

test("addMember inserts an active membership with the roles the caller passes", async () => {
  const world = setup();

  const { membership } = await world.add({ roleIds: ["r-member", "r-accountant"] });

  assert.ok(membership instanceof Membership);
  assert.equal(membership.id.value, world.ids.issued[0]);
  assert.equal(membership.companyId.value, COMPANY);
  assert.equal(membership.userId.value, "user-new");
  assert.equal(membership.status, "active");
  assert.ok(membership.occupiesSeat);
  assert.deepEqual(
    membership.roleIds.map((roleId) => roleId.value),
    ["r-member", "r-accountant"],
  );
  assert.equal(world.memberships.calls.insert, 1);
  assert.equal(world.memberships.size(), 1);
});

test("addMember reads the seat limit and counts seats inside the company lock", async () => {
  const world = setup();

  await world.add();

  // D16: primero el bloqueo, despues `maxUsers`, despues el conteo. Contar antes de bloquear —o leer
  // el plan antes— deja que dos altas simultaneas lean el mismo numero y entren las dos.
  assert.deepEqual(world.journal, [
    `lock:${COMPANY}`,
    "seat-limit.maxUsers",
    "membership.listByCompany",
    "invitation.countPendingByCompany",
    "membership.insert",
    `unlock:${COMPANY}`,
  ]);
  assert.deepEqual(world.unitOfWork.locks, [COMPANY]);
  assert.equal(world.seats.calls.maxUsers, 1);
  assert.equal(world.invitations.calls.countPendingByCompany, 1);
  assert.equal(world.invitations.calls.now.length, 1);
});

test("addMember counts active and suspended memberships and pending invitations as seats", async () => {
  // D19/D26: una suspendida sigue ocupando lugar y una invitacion pendiente reserva el suyo desde que
  // se emite. Con 1 activa + 1 suspendida + 2 pendientes, la compania tiene 4 asientos tomados.
  const world = setup({
    maxUsers: 5,
    memberships: [
      anActive("membership-1", "user-1", ["r-owner"]),
      anActive("membership-2", "user-2", ["r-member"], "suspended"),
    ],
    pending: 2,
  });

  await world.add();

  assert.equal(world.seatsInUse(), 3);
  assert.equal(world.memberships.size(), 3);
});

test("addMember refuses a company that already occupies all its seats", async () => {
  // Exactamente en el limite: 2 membresias que ocupan cupo + 1 invitacion pendiente con limite 3.
  const world = setup({
    maxUsers: 3,
    memberships: [
      anActive("membership-1", "user-1", ["r-owner"]),
      anActive("membership-2", "user-2", ["r-member"], "suspended"),
    ],
    pending: 1,
  });

  await rejectsWith(world.add(), "SeatLimitReachedError");

  assert.equal(world.memberships.calls.insert, 0);
  assert.equal(world.memberships.size(), 2);
});

test("addMember accepts the seat just below the limit and refuses the one over it", async () => {
  const below = setup({ maxUsers: 4, pending: 3 });

  await below.add();
  assert.equal(below.memberships.size(), 1);

  const atTheLimit = setup({ maxUsers: 3, pending: 3 });

  await rejectsWith(atTheLimit.add(), "SeatLimitReachedError");
  assert.equal(atTheLimit.memberships.size(), 0);
});

test("addMember names the seat limit and never the plan", async () => {
  const world = setup({ maxUsers: 7, pending: 7 });

  // El plan es del host (D18): el motor conoce un numero y lo dice, pero no nombra ni interpreta el
  // plan, el estado de la suscripcion ni el proveedor de pagos (S3, S4, D5).
  await assert.rejects(world.add(), (error) => {
    assert.equal(error.name, "SeatLimitReachedError");
    assert.match(error.message, /7/);
    assert.doesNotMatch(error.message, /plan|subscription|billing/i);
    return true;
  });
});

test("addMember refuses a company whose limit is zero", async () => {
  // El host puede responder cero (D18) y el motor no interpreta ese cero: es un cupo sin lugares.
  const world = setup({ maxUsers: 0 });

  await rejectsWith(world.add(), "SeatLimitReachedError");
  assert.equal(world.memberships.calls.insert, 0);
});

test("addMember refuses a role that is not in the company and writes nothing", async () => {
  const world = setup();

  await rejectsWith(world.add({ roleIds: ["r-member", "r-unknown"] }), "RoleNotFoundError");

  assert.equal(world.memberships.calls.insert, 0);
  assert.equal(world.memberships.size(), 0);
});

test("addMember refuses a role with the same id from another company", async () => {
  const world = setup({ roles: [{ id: "r-member", companyId: "company-2" }] });

  await rejectsWith(world.add(), "RoleNotFoundError");
  assert.equal(world.memberships.calls.insert, 0);
});

test("addMember maps a raced existing membership outcome", async () => {
  const world = setup();
  const existing = anActive("membership-existing", "user-new");
  world.memberships = {
    ...world.memberships,
    async insert() {
      return { status: "alreadyExists", membership: existing };
    },
  };

  await rejectsWith(world.add(), "MembershipAlreadyExistsError");
});

test("addMember refuses a user who already has a membership in the company", async () => {
  const world = setup({ memberships: [anActive("membership-1", "user-new")] });

  await rejectsWith(world.add(), "MembershipAlreadyExistsError");

  assert.equal(world.memberships.calls.insert, 0);
  assert.equal(world.memberships.size(), 1);
});

test("addMember refuses a user whose membership in the company was removed", async () => {
  // El unico `membership(company_id, user_id)` de D35 no distingue estados: la fila de una baja sigue
  // ahi (D41 conserva el historial) y una segunda alta la violaria. Reactivar es otra operacion.
  const world = setup({
    memberships: [anActive("membership-1", "user-new", ["r-member"], "removed")],
  });

  await rejectsWith(world.add(), "MembershipAlreadyExistsError");
  assert.equal(world.memberships.calls.insert, 0);
});

test("addMember holds the seat limit when two adds run at the same time", async () => {
  // D16: con una plaza libre, dos altas simultaneas no pueden entrar las dos. La barrera pone las dos
  // operaciones en vuelo antes de que ninguna tome el bloqueo y la cola del bloqueo decide el orden:
  // determinista, sin `sleep` (L11).
  const world = setup({
    maxUsers: 2,
    memberships: [anActive("membership-1", "user-1", ["r-owner"])],
    barrier: createBarrier(2),
  });

  const outcomes = await Promise.allSettled([
    world.add({ userId: "user-a" }),
    world.add({ userId: "user-b" }),
  ]);
  const fulfilled = outcomes.filter((outcome) => outcome.status === "fulfilled");
  const rejected = outcomes.filter((outcome) => outcome.status === "rejected");

  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.name, "SeatLimitReachedError");
  assert.equal(world.memberships.size(), 2);
  assert.equal(world.seatsInUse(), 2);
  assert.equal(world.unitOfWork.calls.runLocked, 2);
});

test("addMember takes the seat that a definitive removal freed", async () => {
  // El par de D26: suspender no libera el asiento que la baja definitiva si libera. Con el cupo lleno
  // el alta se rechaza hasta que la baja ocurre, y entonces entra.
  const world = setup({
    maxUsers: 2,
    memberships: [
      anActive("membership-1", "user-1", ["r-owner"]),
      anActive("membership-2", "user-2"),
    ],
  });

  await rejectsWith(world.add({ userId: "user-new" }), "SeatLimitReachedError");

  await RemoveMember.execute(world.memberships, world.unitOfWork, world.clock, {
    companyId: COMPANY,
    ownerRoleId: "r-owner",
    membershipId: "membership-2",
    actorMembershipId: "membership-1",
  });

  await world.add({ userId: "user-new" });

  assert.equal(world.seatsInUse(), 2);
  assert.equal(world.memberships.byId("membership-2").status, "removed");
});
