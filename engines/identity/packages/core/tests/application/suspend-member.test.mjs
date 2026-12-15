import assert from "node:assert/strict";
import test from "node:test";

import { AddMember, Membership, OwnershipError, SuspendMember } from "../../dist/index.js";
import {
  buildMembership,
  createCompanyUnitOfWork,
  createMembershipRepository,
} from "./company-fakes.mjs";
import { createClock, createIdGenerator } from "./fakes.mjs";
import { createRoleReader } from "./role-reader-fakes.mjs";
import { createPendingInvitationReader, createSeatLimitReader } from "./seat-fakes.mjs";

const COMPANY = "company-1";
const OWNER_ROLE = "r-owner";

function setup(memberships = [], { maxUsers = 10 } = {}) {
  const journal = [];
  const world = {
    journal,
    clock: createClock(),
    memberships: createMembershipRepository(memberships, { journal }),
    roles: createRoleReader(),
    unitOfWork: createCompanyUnitOfWork({ journal }),
    seats: createSeatLimitReader(maxUsers, { journal }),
    invitations: createPendingInvitationReader(0, { journal }),
  };

  world.suspend = (input = {}) =>
    SuspendMember.execute(world.memberships, world.unitOfWork, {
      companyId: COMPANY,
      ownerRoleId: OWNER_ROLE,
      membershipId: "membership-2",
      ...input,
    });

  world.add = (input = {}) =>
    AddMember.execute(
      world.memberships,
      world.roles,
      world.seats,
      world.invitations,
      world.unitOfWork,
      createIdGenerator("added"),
      world.clock,
      { companyId: COMPANY, userId: "user-new", roleIds: ["r-member"], ...input },
    );

  /** Los asientos ocupados hoy: activas + suspendidas, que es lo mismo que dice D19/D26. */
  world.seatsInUse = () =>
    world.memberships.all().filter((membership) => membership.occupiesSeat).length;

  return world;
}

function anOwner(id, userId) {
  return buildMembership({ id, userId, roleIds: [OWNER_ROLE] });
}

function aMember(id, userId, status) {
  return buildMembership({ id, userId, roleIds: ["r-member"], status });
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

test("suspendMember suspends an active membership", async () => {
  const world = setup([anOwner("membership-1", "user-1"), aMember("membership-2", "user-2")]);

  const { membership } = await world.suspend();

  assert.ok(membership instanceof Membership);
  assert.equal(membership.status, "suspended");
  assert.equal(world.memberships.byId("membership-2").status, "suspended");
  assert.equal(world.memberships.calls.update, 1);
});

test("suspendMember does not free a seat and therefore never reads the seat limit", async () => {
  // S20/D26: suspender es reversible y sigue ocupando cupo; solo la baja definitiva lo libera. Si
  // hubiera chequeo de cupo, suspender seria la forma de esquivar el limite del plan.
  const world = setup([anOwner("membership-1", "user-1"), aMember("membership-2", "user-2")], {
    maxUsers: 2,
  });
  const before = world.seatsInUse();

  await world.suspend();

  assert.equal(world.seatsInUse(), before);
  assert.equal(world.seatsInUse(), 2);
  assert.equal(world.seats.calls.maxUsers, 0);
  assert.equal(world.invitations.calls.countPendingByCompany, 0);
  assert.ok(!world.journal.includes("seat-limit.maxUsers"));

  // Y la plaza sigue tomada: con el limite lleno, un alta nueva se rechaza igual.
  await rejectsWith(world.add(), "SeatLimitReachedError");
});

test("suspendMember loads every membership of the company under the lock", async () => {
  const world = setup([anOwner("membership-1", "user-1"), aMember("membership-2", "user-2")]);

  await world.suspend();

  // El invariante del owner se decide sobre la coleccion entera, nunca sobre una fila.
  assert.deepEqual(world.journal, [
    `lock:${COMPANY}`,
    "membership.listByCompany",
    "membership.update",
    `unlock:${COMPANY}`,
  ]);
  assert.equal(world.memberships.calls.listByCompany, 1);
  assert.deepEqual(world.unitOfWork.locks, [COMPANY]);
  assert.equal(world.unitOfWork.calls.runLocked, 1);
});

test("suspendMember suspends an owner while another active owner remains", async () => {
  const world = setup([
    anOwner("membership-1", "user-1"),
    buildMembership({ id: "membership-2", userId: "user-2", roleIds: [OWNER_ROLE] }),
  ]);

  await world.suspend();

  assert.equal(world.memberships.byId("membership-2").status, "suspended");
  assert.equal(world.memberships.byId("membership-1").status, "active");
});

test("suspendMember refuses to suspend the last active owner", async () => {
  // S18/D22: la compania nunca se queda sin un owner activo. Suspender al ultimo lo dejaria en cero,
  // asi que la operacion se rechaza con el error del dominio y no escribe nada.
  const world = setup([anOwner("membership-1", "user-1"), aMember("membership-2", "user-2")]);

  await assert.rejects(world.suspend({ membershipId: "membership-1" }), (error) => {
    assert.ok(error instanceof OwnershipError);
    assert.equal(error.name, "NoActiveOwnerError");
    return true;
  });
  assert.equal(world.memberships.calls.update, 0);
  assert.equal(world.memberships.byId("membership-1").status, "active");
});

test("suspendMember refuses a membership that is not active any more", async () => {
  const world = setup([
    anOwner("membership-1", "user-1"),
    aMember("membership-2", "user-2", "suspended"),
  ]);

  // La transicion la decide el agregado (D30): la matriz de estados no se repite con un `if`.
  await rejectsWith(world.suspend(), "MembershipTransitionError");
  assert.equal(world.memberships.calls.update, 0);
});

test("suspendMember refuses a membership that does not belong to the company", async () => {
  const world = setup([
    anOwner("membership-1", "user-1"),
    aMember("membership-2", "user-2"),
    buildMembership({ id: "membership-other", companyId: "company-2", userId: "user-3" }),
  ]);

  await rejectsWith(world.suspend({ membershipId: "membership-other" }), "UnknownMembershipError");
  assert.equal(world.memberships.calls.update, 0);
});
