import assert from "node:assert/strict";
import test from "node:test";

import { LeaveCompany, OwnershipError } from "../../dist/index.js";
import {
  buildCompany,
  buildMembership,
  createCompanyRepository,
  createCompanyUnitOfWork,
  createMembershipRepository,
} from "./company-fakes.mjs";
import { createClock, createSessionRepository } from "./fakes.mjs";

const COMPANY = "company-1";
const OWNER_ROLE = "r-owner";

function setup(memberships = []) {
  const journal = [];
  const world = {
    journal,
    clock: createClock(),
    memberships: createMembershipRepository(memberships, { journal }),
    companies: createCompanyRepository([buildCompany({ id: COMPANY })], { journal }),
    sessions: createSessionRepository([], journal),
    unitOfWork: createCompanyUnitOfWork({ journal }),
  };

  world.leave = (input = {}) =>
    LeaveCompany.execute(
      world.memberships,
      world.sessions,
      world.companies,
      world.unitOfWork,
      world.clock,
      {
        companyId: COMPANY,
        ownerRoleId: OWNER_ROLE,
        membershipId: "membership-2",
        ...input,
      },
    );

  return world;
}

function anOwner(id, userId) {
  return buildMembership({ id, userId, roleIds: [OWNER_ROLE] });
}

function aMember(id, userId) {
  return buildMembership({ id, userId, roleIds: ["r-member"] });
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

test("leaveCompany removes the membership of the member who leaves", async () => {
  const world = setup([anOwner("membership-1", "user-1"), aMember("membership-2", "user-2")]);

  const { membership } = await world.leave();

  assert.equal(membership.id.value, "membership-2");
  assert.equal(membership.status, "removed");
  assert.equal(membership.occupiesSeat, false);
  assert.equal(world.memberships.byId("membership-2").status, "removed");
  assert.equal(world.memberships.calls.update, 1);
});

test("leaveCompany loads every membership of the company under the lock", async () => {
  const world = setup([anOwner("membership-1", "user-1"), aMember("membership-2", "user-2")]);

  await world.leave();

  assert.deepEqual(world.journal, [
    `lock:${COMPANY}`,
    "company.findById",
    "membership.listByCompany",
    "membership.update",
    "revokeByCompanyAndUser",
    `unlock:${COMPANY}`,
  ]);
  assert.deepEqual(world.unitOfWork.locks, [COMPANY]);
  assert.equal(world.unitOfWork.calls.runLocked, 1);
  assert.equal(world.unitOfWork.calls.run, 0);
});

test("leaveCompany refuses the last active owner", async () => {
  // S18/D22: el ultimo owner activo no abandona; primero transfiere. Deja el error del dominio, que
  // dice exactamente que hacer, y no escribe nada.
  const world = setup([anOwner("membership-1", "user-1"), aMember("membership-2", "user-2")]);

  await assert.rejects(world.leave({ membershipId: "membership-1" }), (error) => {
    assert.ok(error instanceof OwnershipError);
    assert.equal(error.name, "LastActiveOwnerCannotLeaveError");
    return true;
  });
  assert.equal(world.memberships.calls.update, 0);
  assert.equal(world.memberships.byId("membership-1").status, "active");
});

test("leaveCompany lets an owner leave while another active owner stays", async () => {
  const world = setup([anOwner("membership-1", "user-1"), anOwner("membership-2", "user-2")]);

  await world.leave({ membershipId: "membership-1" });

  assert.equal(world.memberships.byId("membership-1").status, "removed");
  assert.equal(world.memberships.byId("membership-2").status, "active");
  assert.equal(world.memberships.calls.update, 1);
});

test("leaveCompany refuses a membership that is not in the company", async () => {
  const world = setup([anOwner("membership-1", "user-1")]);

  await rejectsWith(world.leave({ membershipId: "membership-unknown" }), "UnknownMembershipError");
  assert.equal(world.memberships.calls.update, 0);
});
