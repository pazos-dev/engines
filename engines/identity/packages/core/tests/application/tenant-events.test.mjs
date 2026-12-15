import assert from "node:assert/strict";
import test from "node:test";

import {
  AddMember,
  CreateCompany,
  LeaveCompany,
  PermissionCatalog,
  RemoveMember,
  SuspendCompany,
  TransferOwnership,
} from "../../dist/index.js";
import { createCompanyPermissionRepository, createRoleRepository } from "./authorization-fakes.mjs";
import {
  buildCompany,
  buildMembership,
  createCompanyRepository,
  createCompanyUnitOfWork,
  createMembershipRepository,
} from "./company-fakes.mjs";
import { assertFrozenEvents, eventTypes, onlyEvent } from "./event-assertions.mjs";
import {
  buildUser,
  createClock,
  createIdGenerator,
  createSessionRepository,
  createUserRepository,
} from "./fakes.mjs";
import { createRoleReader } from "./role-reader-fakes.mjs";
import {
  createPendingInvitationReader,
  createSeatLimitReader,
  createSeatUsageQueries,
} from "./seat-fakes.mjs";

/**
 * Los eventos de la tenencia (T13, D36): alta de compania, suspension, y el ciclo de una membresia.
 *
 * Los eventos viajan en el **mismo** objeto que el hecho que los produjo, asi que la prueba mira el
 * resultado del caso de uso y nunca un bus: no hay bus (D36).
 */

const COMPANY = "company-1";
const OWNER_ROLE = "r-owner";
const NOW = new Date("2024-05-01T00:00:00.000Z");
const CATALOG = new PermissionCatalog([{ key: "inventory.stock.read" }]);

/** El actor de estas pruebas: el owner de la compania, con su membresia y su usuario (A2). */
const OWNER_ACTOR = { companyId: COMPANY, userId: "user-1", membershipId: "membership-1" };

function setup({ companies = [], memberships = [], maxUsers = 10 } = {}) {
  const journal = [];
  const membershipRepository = createMembershipRepository(memberships, { journal });
  const companiesRepository = createCompanyRepository(companies, { journal });

  return {
    journal,
    clock: createClock(NOW),
    ids: createIdGenerator("id"),
    companies: companiesRepository,
    memberships: membershipRepository,
    membershipExistence: membershipRepository,
    sessions: createSessionRepository(),
    roles: createRoleRepository(),
    users: createUserRepository([buildUser()]),
    roleReader: createRoleReader(),
    companyPermissions: createCompanyPermissionRepository(),
    catalog: CATALOG,
    unitOfWork: createCompanyUnitOfWork({ journal }),
    seats: createSeatLimitReader(maxUsers, { journal }),
    seatUsage: createSeatUsageQueries(
      (companyId) =>
        membershipRepository.all().filter((m) => m.companyId.equals(companyId) && m.occupiesSeat)
          .length,
      { journal },
    ),
    invitations: createPendingInvitationReader(0, { journal }),
  };
}

function anOwner(id = "membership-1", userId = "user-1") {
  return buildMembership({ id, userId, roleIds: [OWNER_ROLE] });
}

test("createCompany returns CompanyCreated and MemberJoined, in that order", async () => {
  const world = setup();

  const { company, membership, events } = await CreateCompany.execute(
    world.companies,
    world.memberships,
    world.roles,
    world.users,
    world.unitOfWork,
    world.ids,
    world.clock,
    {
      name: "Acme",
      ownerUserId: "user-1",
      roles: [{ name: "Owner", isOwner: true }],
    },
  );

  assert.deepEqual(eventTypes(events), ["CompanyCreated", "MemberJoined"]);
  assert.equal(events[0].companyId, company.id.value);
  assert.equal(events[0].occurredAt, NOW.getTime());
  assert.equal(events[1].companyId, company.id.value);
  assert.equal(events[1].membershipId, membership.id.value);
  assert.equal(events[1].userId, "user-1");
});

test("suspendCompany returns a CompanySuspended event for the company it suspended", async () => {
  const world = setup({ companies: [buildCompany({ id: COMPANY })] });

  const { company, events } = await SuspendCompany.execute(
    world.companies,
    world.sessions,
    world.unitOfWork,
    world.clock,
    { companyId: COMPANY },
  );
  const event = onlyEvent(events);

  assert.equal(event.type, "CompanySuspended");
  assert.equal(event.companyId, company.id.value);
  assert.equal(event.occurredAt, NOW.getTime());
});

test("a company transition the aggregate refuses returns no events and writes nothing", async () => {
  const world = setup({ companies: [buildCompany({ id: COMPANY, status: "archived" })] });

  await assert.rejects(
    SuspendCompany.execute(world.companies, world.sessions, world.unitOfWork, world.clock, {
      companyId: COMPANY,
    }),
    (error) => {
      assert.equal(error.name, "CompanyTransitionError");
      assert.ok(!("events" in error), "a rejection must not carry events");
      return true;
    },
  );

  assert.equal(world.companies.calls.update, 0);
  assert.equal(world.companies.byId(COMPANY).status, "archived");
});

test("addMember returns a MemberJoined event for the membership it wrote", async () => {
  const world = setup({
    companies: [buildCompany({ id: COMPANY })],
    memberships: [anOwner()],
  });

  const { membership, events } = await AddMember.execute(
    world.memberships,
    world.membershipExistence,
    world.roleReader,
    world.seats,
    world.seatUsage,
    world.invitations,
    world.companyPermissions,
    world.catalog,
    world.companies,
    world.users,
    world.unitOfWork,
    world.ids,
    world.clock,
    {
      companyId: COMPANY,
      ownerRoleId: OWNER_ROLE,
      userId: "user-new",
      roleIds: ["r-member"],
      actor: OWNER_ACTOR,
    },
  );
  const event = onlyEvent(events);

  assert.equal(event.type, "MemberJoined");
  assert.equal(event.companyId, COMPANY);
  assert.equal(event.membershipId, membership.id.value);
  assert.equal(event.userId, "user-new");
});

test("removeMember returns a MemberRemoved event for the membership it removed", async () => {
  const world = setup({
    companies: [buildCompany({ id: COMPANY })],
    memberships: [anOwner(), buildMembership({ id: "membership-2", userId: "user-2" })],
  });

  const { membership, events } = await RemoveMember.execute(
    world.memberships,
    world.sessions,
    world.companies,
    world.unitOfWork,
    world.clock,
    {
      companyId: COMPANY,
      ownerRoleId: OWNER_ROLE,
      membershipId: "membership-2",
      actor: OWNER_ACTOR,
    },
  );
  const event = onlyEvent(events);

  assert.equal(event.type, "MemberRemoved");
  assert.equal(event.membershipId, membership.id.value);
  assert.equal(event.userId, "user-2");
});

test("leaveCompany returns a MemberRemoved event for the membership that left", async () => {
  const world = setup({
    companies: [buildCompany({ id: COMPANY })],
    memberships: [anOwner(), buildMembership({ id: "membership-2", userId: "user-2" })],
  });

  const { membership, events } = await LeaveCompany.execute(
    world.memberships,
    world.sessions,
    world.companies,
    world.unitOfWork,
    world.clock,
    { companyId: COMPANY, ownerRoleId: OWNER_ROLE, membershipId: "membership-2" },
  );
  const event = onlyEvent(events);

  assert.equal(event.type, "MemberRemoved");
  assert.equal(event.membershipId, membership.id.value);
});

test("transferOwnership returns OwnershipTransferred with both ends of the handover", async () => {
  const world = setup({
    companies: [buildCompany({ id: COMPANY })],
    memberships: [
      anOwner("membership-1", "user-1"),
      buildMembership({ id: "membership-2", userId: "user-2" }),
    ],
  });

  const { events } = await TransferOwnership.execute(
    world.memberships,
    world.companies,
    world.unitOfWork,
    world.clock,
    {
      companyId: COMPANY,
      ownerRoleId: OWNER_ROLE,
      toMembershipId: "membership-2",
      actor: OWNER_ACTOR,
    },
  );
  const event = onlyEvent(events);

  assert.equal(event.type, "OwnershipTransferred");
  assert.equal(event.companyId, COMPANY);
  assert.equal(event.fromMembershipId, "membership-1");
  assert.equal(event.toMembershipId, "membership-2");
  assert.equal(event.occurredAt, NOW.getTime());
  assertFrozenEvents(events);
});
