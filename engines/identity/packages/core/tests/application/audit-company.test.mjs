import assert from "node:assert/strict";
import test from "node:test";

import {
  AddMember,
  ArchiveCompany,
  CreateCompany,
  LeaveCompany,
  PermissionCatalog,
  RemoveMember,
  SuspendCompany,
  SuspendMember,
  TransferOwnership,
} from "../../dist/index.js";
import { createAuditWriter } from "./audit-fakes.mjs";
import { createCompanyPermissionRepository, createRoleRepository } from "./authorization-fakes.mjs";
import {
  buildCompany,
  buildMembership,
  createCompanyRepository,
  createCompanyUnitOfWork,
  createMembershipRepository,
} from "./company-fakes.mjs";
import {
  buildSession,
  buildUser,
  createClock,
  createIdGenerator,
  createSessionRepository,
  createTokenGenerator,
  createUserRepository,
} from "./fakes.mjs";
import { createRoleReader } from "./role-reader-fakes.mjs";
import { assertNoForbiddenFields } from "./event-assertions.mjs";
import {
  createPendingInvitationReader,
  createSeatLimitReader,
  createSeatUsageQueries,
} from "./seat-fakes.mjs";

const COMPANY = "company-1";
const OWNER_ROLE = "r-owner";
const OWNER_USER = "user-owner";
const OWNER_MEMBERSHIP = "membership-owner";

function assertClean(entries, values = []) {
  for (const entry of entries) {
    assertNoForbiddenFields(entry);
    const serialized = JSON.stringify(entry);

    for (const value of values) {
      assert.ok(!serialized.includes(value), `audit leaks a sensitive value: ${serialized}`);
    }
  }
}

function memberWorld({
  audit = createAuditWriter(),
  memberships = [],
  roles,
  sessions = [],
  seats = 10,
  withOwner = true,
} = {}) {
  const owner = buildMembership({
    id: OWNER_MEMBERSHIP,
    companyId: COMPANY,
    userId: OWNER_USER,
    roleIds: [OWNER_ROLE],
  });
  const membershipRepository = createMembershipRepository(
    withOwner ? [owner, ...memberships] : memberships,
  );
  const world = {
    audit,
    ids: createIdGenerator("id"),
    clock: createClock(),
    companies: createCompanyRepository([buildCompany({ id: COMPANY })]),
    users: createUserRepository([
      buildUser({ id: OWNER_USER, email: "owner@example.com" }),
      buildUser({ id: "user-new", email: "new@example.com" }),
      buildUser({ id: "user-1", email: "user-one@example.com" }),
    ]),
    memberships: membershipRepository,
    membershipExistence: membershipRepository,
    sessions: createSessionRepository(sessions),
    roles: createRoleReader(
      roles ?? [
        { id: OWNER_ROLE, permissionKeys: ["inventory.stock.read"] },
        { id: "r-member" },
        { id: "r-wide", permissionKeys: ["contability.entry.write"] },
      ],
    ),
    companyPermissions: createCompanyPermissionRepository(),
    catalog: new PermissionCatalog([
      { key: "inventory.stock.read" },
      { key: "contability.entry.write" },
    ]),
    unitOfWork: createCompanyUnitOfWork(),
    seats: createSeatLimitReader(seats),
    seatUsage: createSeatUsageQueries(
      (companyId) =>
        membershipRepository.all().filter((m) => m.companyId.equals(companyId) && m.occupiesSeat)
          .length,
    ),
    invitations: createPendingInvitationReader(0),
    actor: { companyId: COMPANY, userId: OWNER_USER, membershipId: OWNER_MEMBERSHIP },
  };

  world.add = (input = {}) =>
    AddMember.execute(
      world.memberships,
      world.membershipExistence,
      world.roles,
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
        ...input,
        actor: Object.hasOwn(input, "actor") ? input.actor : world.actor,
      },
      world.audit,
    );

  world.remove = (input = {}) =>
    RemoveMember.execute(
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
        actor: Object.hasOwn(input, "actor")
          ? input.actor
          : { companyId: COMPANY, userId: "user-1", membershipId: "membership-1" },
      },
      world.audit,
    );

  world.leave = (input = {}) =>
    LeaveCompany.execute(
      world.memberships,
      world.sessions,
      world.companies,
      world.unitOfWork,
      world.clock,
      { companyId: COMPANY, ownerRoleId: OWNER_ROLE, membershipId: "membership-2", ...input },
      world.audit,
    );

  world.suspendMember = (input = {}) =>
    SuspendMember.execute(
      world.memberships,
      world.sessions,
      world.companies,
      world.unitOfWork,
      world.clock,
      {
        companyId: COMPANY,
        ownerRoleId: OWNER_ROLE,
        membershipId: "membership-2",
        actor: { companyId: COMPANY, userId: "user-1", membershipId: "membership-1" },
        ...input,
      },
      world.audit,
    );

  world.transfer = (input = {}) =>
    TransferOwnership.execute(
      world.memberships,
      world.companies,
      world.unitOfWork,
      world.clock,
      {
        companyId: COMPANY,
        ownerRoleId: OWNER_ROLE,
        toMembershipId: "membership-2",
        actor: { companyId: COMPANY, userId: "user-1", membershipId: "membership-1" },
        ...input,
      },
      world.audit,
    );

  return world;
}

function ownerMembership(id, userId) {
  return buildMembership({ id, companyId: COMPANY, userId, roleIds: [OWNER_ROLE] });
}

function member(id, userId, roleIds = ["r-member"], status) {
  return buildMembership({ id, companyId: COMPANY, userId, roleIds, status });
}

test("createCompany audits the company and the owner membership inside the transaction", async () => {
  const audit = createAuditWriter();
  const world = {
    audit,
    ids: createIdGenerator("id"),
    clock: createClock(),
    companies: createCompanyRepository([]),
    memberships: createMembershipRepository([]),
    roles: createRoleRepository([]),
    users: createUserRepository([buildUser()]),
    unitOfWork: createCompanyUnitOfWork(),
    seats: createSeatLimitReader(5),
  };

  const result = await CreateCompany.execute(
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
      correlationId: "corr-create-company",
    },
    world.seats,
    audit,
  );

  const created = audit.of("company.created", "accepted");
  assert.equal(created.length, 1);
  assert.equal(created[0].companyId, result.company.id.value);
  assert.equal(created[0].actorUserId, "user-1");
  assert.equal(created[0].resourceId, result.company.id.value);
  assert.equal(created[0].correlationId, "corr-create-company");
  assert.equal(audit.of("member.joined", "accepted").length, 1);
  assert.equal(audit.of("member.joined")[0].resourceId, result.membership.id.value);
  assertClean(audit.entries, []);
});

test("addMember audits the accepted join and the denied escalation", async () => {
  const audit = createAuditWriter();
  const world = memberWorld({ audit });

  await world.add({ correlationId: "corr-add" });
  const added = audit.of("member.joined", "accepted");
  assert.equal(added.length, 1);
  assert.equal(added[0].actorUserId, OWNER_USER);
  assert.equal(added[0].companyId, COMPANY);
  assert.equal(added[0].correlationId, "corr-add");

  await assert.rejects(
    world.add({ userId: "user-wide", roleIds: ["r-wide"], correlationId: "corr-escalate" }),
    (error) => error.name === "RoleEscalationDeniedError",
  );
  const denied = audit.of("member.joined", "rejected");
  assert.equal(denied.length, 1);
  assert.equal(denied[0].result, "rejected");
  assert.equal(denied[0].correlationId, "corr-escalate");
});

test("removeMember and leaveCompany audit accepted removals and ownership denials", async () => {
  const audit = createAuditWriter();
  const tokens = createTokenGenerator();
  const world = memberWorld({
    audit,
    withOwner: false,
    memberships: [ownerMembership("membership-1", "user-1"), member("membership-2", "user-2")],
    sessions: [
      buildSession({
        id: "session-target",
        userId: "user-2",
        companyId: COMPANY,
        tokenHash: await tokens.hash("a"),
      }),
    ],
  });

  await world.remove({ correlationId: "corr-remove" });
  const removed = audit.of("member.removed", "accepted");
  assert.equal(removed.length, 1);
  assert.equal(removed[0].actorUserId, "user-1");
  assert.equal(removed[0].resourceId, "membership-2");
  assert.equal(removed[0].correlationId, "corr-remove");
  assert.equal(audit.of("session.revoked", "accepted").length, 1);

  await assert.rejects(
    world.remove({
      membershipId: "membership-1",
      actor: { companyId: COMPANY, userId: "user-1", membershipId: "membership-1" },
      correlationId: "corr-remove-denied",
    }),
    (error) => error.name === "LastActiveOwnerCannotBeRemovedError",
  );
  assert.equal(audit.of("member.removed", "rejected").length, 1);

  const leaving = memberWorld({
    audit,
    withOwner: false,
    memberships: [ownerMembership("membership-1", "user-1"), member("membership-2", "user-2")],
  });
  await leaving.leave({ correlationId: "corr-leave" });
  const left = audit.of("member.removed", "accepted");
  assert.equal(left.length, 2);
  assert.equal(left[1].actorUserId, "user-2");
  assert.equal(left[1].correlationId, "corr-leave");

  await assert.rejects(
    leaving.leave({ membershipId: "membership-1", correlationId: "corr-leave-denied" }),
    (error) => error.name === "LastActiveOwnerCannotLeaveError",
  );
  const denied = audit.of("member.removed", "rejected");
  assert.equal(denied.length, 2);
  assert.equal(denied[1].correlationId, "corr-leave-denied");
  assertClean(audit.entries, []);
});

test("suspendMember audits the accepted suspension and denied ownership change", async () => {
  const audit = createAuditWriter();
  const world = memberWorld({
    audit,
    withOwner: false,
    memberships: [ownerMembership("membership-1", "user-1"), member("membership-2", "user-2")],
  });

  await world.suspendMember({ correlationId: "corr-suspend" });
  const suspended = audit.of("member.suspended", "accepted");
  assert.equal(suspended.length, 1);
  assert.equal(suspended[0].actorUserId, "user-1");
  assert.equal(suspended[0].resourceId, "membership-2");
  assert.equal(suspended[0].correlationId, "corr-suspend");

  await assert.rejects(
    world.suspendMember({ membershipId: "membership-1", correlationId: "corr-suspend-denied" }),
    (error) => error.name === "NoActiveOwnerError",
  );
  assert.equal(audit.of("member.suspended", "rejected").length, 1);
});

test("transferOwnership audits the accepted transfer and denied non-owner", async () => {
  const audit = createAuditWriter();
  const world = memberWorld({
    audit,
    withOwner: false,
    memberships: [
      ownerMembership("membership-1", "user-1"),
      member("membership-2", "user-2"),
      member("membership-3", "user-3", ["r-admin"]),
    ],
  });

  await world.transfer({ correlationId: "corr-transfer" });
  const transferred = audit.of("ownership.transferred", "accepted");
  assert.equal(transferred.length, 1);
  assert.equal(transferred[0].actorUserId, "user-1");
  assert.equal(transferred[0].companyId, COMPANY);
  assert.equal(transferred[0].resourceId, COMPANY);
  assert.equal(transferred[0].correlationId, "corr-transfer");

  await assert.rejects(
    world.transfer({
      toMembershipId: "membership-2",
      actor: { companyId: COMPANY, userId: "user-3", membershipId: "membership-3" },
      correlationId: "corr-transfer-denied",
    }),
    (error) => error.name === "OwnershipTransferRequiresOwnerError",
  );
  assert.equal(audit.of("ownership.transferred", "rejected").length, 1);
});

test("company lifecycle audits accepted transitions and every revoked session", async () => {
  const audit = createAuditWriter();
  const tokens = createTokenGenerator();
  const session = buildSession({
    id: "session-a",
    userId: "user-1",
    companyId: COMPANY,
    tokenHash: await tokens.hash("a"),
  });
  const setup = () => ({
    companies: createCompanyRepository([buildCompany({ id: COMPANY })]),
    sessions: createSessionRepository([session]),
    unitOfWork: createCompanyUnitOfWork(),
    clock: createClock(),
  });

  const suspended = setup();
  await SuspendCompany.execute(
    suspended.companies,
    suspended.sessions,
    suspended.unitOfWork,
    suspended.clock,
    { companyId: COMPANY, correlationId: "corr-suspend-company" },
    audit,
  );
  const companySuspended = audit.of("company.suspended", "accepted");
  assert.equal(companySuspended.length, 1);
  assert.equal(companySuspended[0].companyId, COMPANY);
  assert.equal(companySuspended[0].resourceId, COMPANY);
  assert.equal(companySuspended[0].correlationId, "corr-suspend-company");
  assert.equal(audit.of("session.revoked", "accepted").length, 1);

  const archived = setup();
  await ArchiveCompany.execute(
    archived.companies,
    archived.sessions,
    archived.unitOfWork,
    archived.clock,
    { companyId: COMPANY, correlationId: "corr-archive-company" },
    audit,
  );
  const companyArchived = audit.of("company.archived", "accepted");
  assert.equal(companyArchived.length, 1);
  assert.equal(companyArchived[0].resourceId, COMPANY);
  assert.equal(companyArchived[0].correlationId, "corr-archive-company");
  assertClean(audit.entries, []);
});
