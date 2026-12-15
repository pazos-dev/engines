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

const COMPANY = "company-1";
const OWNER_ROLE = "r-owner";

function setup(memberships = []) {
  const journal = [];
  const world = {
    journal,
    clock: createClock(),
    memberships: createMembershipRepository(memberships, { journal }),
    companies: createCompanyRepository([buildCompany({ id: COMPANY })], { journal }),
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

function aMembership(id, userId, roleIds, status) {
  return buildMembership({ id, userId, roleIds, status });
}

function rolesOf(world, membershipId) {
  return world.memberships
    .byId(membershipId)
    .roleIds.map((roleId) => roleId.value)
    .toSorted();
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

test("transferOwnership moves the owner role from one membership to the other", async () => {
  const world = setup([
    aMembership("membership-1", "user-1", [OWNER_ROLE]),
    aMembership("membership-2", "user-2", ["r-member"]),
  ]);

  const { memberships } = await world.transfer();

  assert.deepEqual(memberships.map((membership) => membership.id.value).toSorted(), [
    "membership-1",
    "membership-2",
  ]);
  assert.deepEqual(rolesOf(world, "membership-1"), []);
  // El destino conserva sus otros roles (S19): el ownership se suma a lo que ya tenia y se resta al
  // que transfiere.
  assert.deepEqual(rolesOf(world, "membership-2"), ["r-member", OWNER_ROLE]);
});

test("transferOwnership persists both changed memberships inside the lock", async () => {
  const world = setup([
    aMembership("membership-1", "user-1", [OWNER_ROLE]),
    aMembership("membership-2", "user-2", ["r-member"]),
  ]);

  await world.transfer();

  assert.deepEqual(world.journal, [
    `lock:${COMPANY}`,
    "company.findById",
    "membership.listByCompany",
    "membership.update",
    "membership.update",
    `unlock:${COMPANY}`,
  ]);
  assert.equal(world.memberships.calls.update, 2);
  assert.deepEqual(world.unitOfWork.locks, [COMPANY]);
});

test("transferOwnership keeps exactly one active owner when there was one", async () => {
  const world = setup([
    aMembership("membership-1", "user-1", [OWNER_ROLE]),
    aMembership("membership-2", "user-2", ["r-member"]),
  ]);

  await world.transfer();

  const owners = world.memberships
    .all()
    .filter(
      (membership) =>
        membership.isActive && membership.roleIds.some((roleId) => roleId.value === OWNER_ROLE),
    );

  assert.deepEqual(
    owners.map((membership) => membership.id.value),
    ["membership-2"],
  );
});

test("transferOwnership refuses a target that is not active", async () => {
  // D22: el destino tiene que estar activo. Una membresia suspendida sigue ocupando cupo (S20) pero no
  // puede recibir el gobierno de la compania.
  const world = setup([
    aMembership("membership-1", "user-1", [OWNER_ROLE]),
    aMembership("membership-2", "user-2", ["r-member"], "suspended"),
  ]);

  await assert.rejects(world.transfer(), (error) => {
    assert.ok(error instanceof OwnershipError);
    assert.equal(error.name, "OwnershipTransferTargetNotActiveError");
    return true;
  });
  assert.equal(world.memberships.calls.update, 0);
});

test("transferOwnership refuses an actor who is not an active owner", async () => {
  // Un owner suspendido conserva el rol pero no gobierna (L15): hay otro owner activo, asi que la
  // coleccion esta sana, y la transferencia se rechaza por quien la pide.
  const world = setup([
    aMembership("membership-1", "user-1", [OWNER_ROLE], "suspended"),
    aMembership("membership-2", "user-2", [OWNER_ROLE]),
    aMembership("membership-3", "user-3", ["r-member"]),
  ]);

  await rejectsWith(
    world.transfer({
      toMembershipId: "membership-3",
      actor: { companyId: COMPANY, userId: "user-1", membershipId: "membership-1" },
    }),
    "OwnershipTransferRequiresOwnerError",
  );
  assert.equal(world.memberships.calls.update, 0);
});

test("transferOwnership refuses a target who already holds the owner role", async () => {
  const world = setup([
    aMembership("membership-1", "user-1", [OWNER_ROLE]),
    aMembership("membership-2", "user-2", [OWNER_ROLE]),
  ]);

  // Sumar un owner es asignar el rol, no transferir: la transferencia es un traspaso explicito.
  await rejectsWith(world.transfer(), "OwnershipTransferTargetAlreadyOwnerError");
  assert.equal(world.memberships.calls.update, 0);
});

test("transferOwnership refuses a membership that is not in the company", async () => {
  const world = setup([
    aMembership("membership-1", "user-1", [OWNER_ROLE]),
    aMembership("membership-2", "user-2", ["r-member"]),
  ]);

  await rejectsWith(
    world.transfer({ toMembershipId: "membership-unknown" }),
    "UnknownMembershipError",
  );
  assert.equal(world.memberships.calls.update, 0);
});
