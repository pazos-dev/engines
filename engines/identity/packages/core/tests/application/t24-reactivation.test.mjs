import assert from "node:assert/strict";
import test from "node:test";

import {
  PermissionCatalog,
  ReactivateCompany,
  ReactivateMember,
  RoleId,
} from "../../dist/index.js";
import { createAuditWriter } from "./audit-fakes.mjs";
import {
  buildRole,
  createCompanyPermissionRepository,
  createRoleRepository,
} from "./authorization-fakes.mjs";
import {
  buildCompany,
  buildMembership,
  createCompanyRepository,
  createCompanyUnitOfWork,
  createMembershipRepository,
} from "./company-fakes.mjs";
import { buildUser, createClock, createUserRepository } from "./fakes.mjs";

const COMPANY = "company-1";
const OWNER_ROLE = "r-owner";
const OWNER_USER = "user-owner";
const OWNER_MEMBERSHIP = "m-owner";
const WRITE = "identity.company.settings.write";
const CATALOG = new PermissionCatalog([{ key: WRITE, disableable: false }]);

function companyWorld(
  status,
  audit = createAuditWriter(),
  { roleKeys = [WRITE], membershipRoleIds = [OWNER_ROLE] } = {},
) {
  const journal = [];
  const memberships = createMembershipRepository(
    [
      buildMembership({
        id: OWNER_MEMBERSHIP,
        companyId: COMPANY,
        userId: OWNER_USER,
        roleIds: membershipRoleIds,
      }),
    ],
    { journal },
  );

  return {
    audit,
    journal,
    clock: createClock(),
    companies: createCompanyRepository([buildCompany({ id: COMPANY, status })], { journal }),
    memberships,
    owners: { ownerRoleId: async () => new RoleId(OWNER_ROLE) },
    roles: createRoleRepository(
      [buildRole({ id: OWNER_ROLE, companyId: COMPANY, name: "Owner", permissionKeys: roleKeys })],
      { memberships },
    ),
    companyPermissions: createCompanyPermissionRepository(),
    catalog: CATALOG,
    users: createUserRepository([buildUser({ id: OWNER_USER, email: "owner@example.com" })]),
    unitOfWork: createCompanyUnitOfWork({ journal }),
    actor: { companyId: COMPANY, userId: OWNER_USER, membershipId: OWNER_MEMBERSHIP },
  };
}

function memberWorld({
  companyStatus,
  memberships = [],
  audit = createAuditWriter(),
  actor = { companyId: COMPANY, userId: OWNER_USER, membershipId: OWNER_MEMBERSHIP },
} = {}) {
  const journal = [];
  const membershipRepository = createMembershipRepository(memberships, { journal });

  return {
    audit,
    journal,
    clock: createClock(),
    memberships: membershipRepository,
    companies: createCompanyRepository([buildCompany({ id: COMPANY, status: companyStatus })], {
      journal,
    }),
    unitOfWork: createCompanyUnitOfWork({ journal }),
    users: createUserRepository([
      buildUser({ id: OWNER_USER, email: "owner@example.com" }),
      buildUser({ id: "user-target", email: "target@example.com" }),
      buildUser({ id: "user-admin", email: "admin@example.com" }),
    ]),
    owners: { ownerRoleId: async () => new RoleId(OWNER_ROLE) },
    actor,
  };
}

function reactivateCompany(world, input = {}) {
  return ReactivateCompany.execute(
    world.companies,
    world.memberships,
    world.users,
    world.roles,
    world.companyPermissions,
    world.catalog,
    world.unitOfWork,
    world.clock,
    { companyId: COMPANY, actor: world.actor, ...input },
    world.audit,
    world.owners,
  );
}

function reactivateMember(world, input = {}) {
  return ReactivateMember.execute(
    world.memberships,
    world.companies,
    world.unitOfWork,
    world.clock,
    {
      companyId: COMPANY,
      ownerRoleId: OWNER_ROLE,
      membershipId: "m-target",
      actor: world.actor,
      ...input,
    },
    world.audit,
  );
}

function ownerMembership(id, userId, status) {
  return buildMembership({
    id,
    companyId: COMPANY,
    userId,
    roleIds: [OWNER_ROLE],
    status,
  });
}

function member(id, userId, roleIds, status) {
  return buildMembership({
    id,
    companyId: COMPANY,
    userId,
    roleIds: roleIds ?? ["r-member"],
    status,
  });
}

test("reactivateCompany reactivates a suspended company under its lock and audits it", async () => {
  const audit = createAuditWriter();
  const world = companyWorld("suspended", audit);

  const result = await reactivateCompany(world);

  assert.equal(result.company.status, "active");
  assert.deepEqual(result.events, []);
  assert.equal(world.companies.byId(COMPANY).status, "active");
  assert.deepEqual(world.journal, [
    `lock:${COMPANY}`,
    "company.findById",
    "membership.findByCompanyAndUser",
    "company.update",
    `unlock:${COMPANY}`,
  ]);
  const accepted = audit.of("company.reactivated", "accepted");
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].companyId, COMPANY);
  assert.equal(accepted[0].actorUserId, OWNER_USER);
});

test("reactivateCompany requires an actor context with permission or active ownership", async () => {
  const missing = companyWorld("suspended");
  await assert.rejects(reactivateCompany(missing, { actor: null }), (error) => {
    assert.equal(error.name, "ActorContextRequiredError");
    return true;
  });
  assert.equal(missing.companies.byId(COMPANY).status, "suspended");
  assert.equal(missing.audit.of("company.reactivated", "rejected").length, 1);

  const denied = companyWorld("suspended", createAuditWriter(), {
    roleKeys: [],
    membershipRoleIds: ["r-member"],
  });
  await assert.rejects(reactivateCompany(denied), (error) => {
    assert.equal(error.name, "PermissionDeniedError");
    return true;
  });
  assert.equal(denied.companies.byId(COMPANY).status, "suspended");
  assert.equal(denied.audit.of("company.reactivated", "rejected").length, 1);
});

test("reactivateCompany allows an active owner even without the settings key", async () => {
  const world = companyWorld("suspended", createAuditWriter(), { roleKeys: [] });

  const result = await reactivateCompany(world);

  assert.equal(result.company.status, "active");
  assert.equal(world.companies.byId(COMPANY).status, "active");
  assert.equal(world.audit.of("company.reactivated", "accepted").length, 1);
});

test("reactivateCompany refuses active and archived companies with the domain transition", async () => {
  for (const status of ["active", "archived"]) {
    const audit = createAuditWriter();
    const world = companyWorld(status, audit);

    await assert.rejects(reactivateCompany(world), (error) => {
      assert.equal(error.name, "CompanyTransitionError");
      return true;
    });
    assert.equal(world.companies.calls.update, 0);
    assert.equal(audit.of("company.reactivated", "rejected").length, 1);
  }
});

test("reactivateMember reactivates a suspended membership under the company lock", async () => {
  const audit = createAuditWriter();
  const world = memberWorld({
    companyStatus: "active",
    audit,
    memberships: [
      ownerMembership(OWNER_MEMBERSHIP, OWNER_USER),
      member("m-target", "user-target", ["r-member"], "suspended"),
    ],
  });

  const result = await reactivateMember(world, { correlationId: "corr-reactivate" });

  assert.equal(result.membership.status, "active");
  assert.deepEqual(result.events, []);
  assert.equal(world.memberships.byId("m-target").status, "active");
  const accepted = audit.of("member.reactivated", "accepted");
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].companyId, COMPANY);
  assert.equal(accepted[0].resourceId, "m-target");
  assert.equal(accepted[0].correlationId, "corr-reactivate");
});

test("reactivateMember refuses invalid source states and inactive actors, auditing the denial", async () => {
  const invalid = [
    { status: "active", name: "MembershipTransitionError" },
    { status: "removed", name: "MembershipTransitionError" },
  ];

  for (const entry of invalid) {
    const audit = createAuditWriter();
    const world = memberWorld({
      companyStatus: "active",
      audit,
      memberships: [
        ownerMembership(OWNER_MEMBERSHIP, OWNER_USER),
        member("m-target", "user-target", ["r-member"], entry.status),
      ],
    });

    await assert.rejects(reactivateMember(world), (error) => {
      assert.equal(error.name, entry.name);
      return true;
    });
    assert.equal(audit.of("member.reactivated", "rejected").length, 1);
  }

  const suspendedActor = createAuditWriter();
  const world = memberWorld({
    companyStatus: "active",
    audit: suspendedActor,
    memberships: [
      ownerMembership(OWNER_MEMBERSHIP, OWNER_USER),
      member("m-admin", "user-admin", ["r-admin"], "suspended"),
      member("m-target", "user-target", ["r-member"], "suspended"),
    ],
    actor: { companyId: COMPANY, userId: "user-admin", membershipId: "m-admin" },
  });

  await assert.rejects(reactivateMember(world), (error) => {
    assert.equal(error.name, "InactiveActorError");
    return true;
  });
  assert.equal(world.memberships.byId("m-target").status, "suspended");
  assert.equal(suspendedActor.of("member.reactivated", "rejected").length, 1);
});

test("reactivateMember protects owners from non-owner actors", async () => {
  const audit = createAuditWriter();
  const world = memberWorld({
    companyStatus: "active",
    audit,
    memberships: [
      ownerMembership(OWNER_MEMBERSHIP, OWNER_USER),
      ownerMembership("m-target-owner", "user-target", "suspended"),
      member("m-admin", "user-admin", ["r-admin"], "active"),
    ],
    actor: { companyId: COMPANY, userId: "user-admin", membershipId: "m-admin" },
  });

  await assert.rejects(reactivateMember(world, { membershipId: "m-target-owner" }), (error) => {
    assert.equal(error.name, "AdminCannotChangeOwnerError");
    return true;
  });
  assert.equal(world.memberships.byId("m-target-owner").status, "suspended");
});

test("reactivateMember refuses a suspended company with a named error", async () => {
  const audit = createAuditWriter();
  const world = memberWorld({
    companyStatus: "suspended",
    audit,
    memberships: [
      ownerMembership(OWNER_MEMBERSHIP, OWNER_USER),
      member("m-target", "user-target", ["r-member"], "suspended"),
    ],
  });

  await assert.rejects(reactivateMember(world), (error) => {
    assert.equal(error.name, "CompanyNotActiveError");
    return true;
  });
  assert.equal(world.memberships.byId("m-target").status, "suspended");
  assert.equal(audit.of("member.reactivated", "rejected").length, 1);
});
