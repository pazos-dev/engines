import assert from "node:assert/strict";
import test from "node:test";

import {
  AddMember,
  DeleteUser,
  Login,
  PermissionCatalog,
  RoleId,
  SuspendUser,
} from "../../dist/index.js";
import { createAuditWriter } from "./audit-fakes.mjs";
import { createCompanyPermissionRepository } from "./authorization-fakes.mjs";
import {
  buildCompany,
  buildMembership,
  createCompanyRepository,
  createCompanyUnitOfWork,
  createMembershipRepository,
} from "./company-fakes.mjs";
import {
  buildCredential,
  buildUser,
  createClock,
  createCredentialRepository,
  createIdGenerator,
  createMembershipReader,
  createPasswordHasher,
  createSessionRepository,
  createTokenGenerator,
  createUserRepository,
} from "./fakes.mjs";
import { createRoleReader } from "./role-reader-fakes.mjs";
import { aWorld } from "./role-world.mjs";
import {
  createPendingInvitationReader,
  createSeatLimitReader,
  createSeatUsageQueries,
} from "./seat-fakes.mjs";

const NOW = new Date("2024-05-01T00:00:00.000Z");
const PASSWORD = "correct horse";
const EMAIL = "ana@example.com";
const COMPANY = "company-1";
const OWNER_ROLE = "r-owner";
const OWNER_USER = "user-owner";
const OWNER_MEMBERSHIP = "membership-owner";
const CATALOG = new PermissionCatalog([{ key: "inventory.stock.read" }]);

function rejectsWith(promise, name) {
  return assert.rejects(promise, (error) => {
    assert.ok(error instanceof Error, `expected an Error, got ${typeof error}`);
    assert.equal(error.name, name);
    return true;
  });
}

function legacyUserUnitOfWork() {
  const calls = { runLocked: 0 };

  return {
    calls,
    async run(work) {
      return work();
    },
    async runLocked(_userId, work) {
      calls.runLocked += 1;
      return work();
    },
  };
}

function companyLockingUnitOfWork() {
  const calls = { runLocked: 0, runLockedWithCompanies: [] };

  return {
    calls,
    async run(work) {
      return work();
    },
    async runLocked(_userId, work) {
      calls.runLocked += 1;
      return work();
    },
    async runLockedWithCompanies(_userId, companyIds, work) {
      calls.runLockedWithCompanies.push(companyIds.map((companyId) => companyId.value));
      return work();
    },
  };
}

function loginWorld({ unitOfWork }) {
  const hasher = createPasswordHasher();

  return {
    unitOfWork,
    hasher,
    ids: createIdGenerator("session"),
    tokens: createTokenGenerator(),
    clock: createClock(NOW),
    users: createUserRepository([buildUser({ id: "user-1", email: EMAIL, emailVerifiedAt: NOW })]),
    credentials: createCredentialRepository([
      buildCredential({ passwordHash: hasher.encode(PASSWORD) }),
    ]),
    memberships: createMembershipReader([
      buildMembership({ id: "m-1", companyId: COMPANY, userId: "user-1" }),
    ]),
    companies: createCompanyRepository([buildCompany({ id: COMPANY })]),
    sessions: createSessionRepository([]),
  };
}

function loginIn(world) {
  return Login.execute(
    world.unitOfWork,
    world.users,
    world.credentials,
    world.memberships,
    world.companies,
    world.sessions,
    world.hasher,
    world.tokens,
    world.ids,
    world.clock,
    { email: EMAIL, password: PASSWORD, companyId: COMPANY },
  );
}

function lifecycleWorld({ unitOfWork, companyIds = [COMPANY] }) {
  return {
    unitOfWork,
    clock: createClock(NOW),
    users: createUserRepository([buildUser({ id: "user-1", email: EMAIL })]),
    memberships: createMembershipRepository(
      companyIds.map((companyId, index) =>
        buildMembership({
          id: `m-${index + 1}`,
          companyId,
          userId: "user-1",
          roleIds: ["r-member"],
        }),
      ),
    ),
    owners: { ownerRoleId: async () => new RoleId(OWNER_ROLE) },
    sessions: createSessionRepository([]),
  };
}

function suspendIn(world) {
  return SuspendUser.execute(
    world.unitOfWork,
    world.users,
    world.memberships,
    world.owners,
    world.sessions,
    world.clock,
    { userId: "user-1" },
  );
}

function deleteIn(world) {
  return DeleteUser.execute(
    world.unitOfWork,
    world.users,
    world.memberships,
    world.owners,
    world.sessions,
    world.clock,
    { userId: "user-1" },
  );
}

// --- N8: ownership rejections are audited ------------------------------------------------------

test("assignRole audits the rejected ownership grant when the target user is not active", async () => {
  const audit = createAuditWriter();
  const world = aWorld({ audit });
  const target = buildMembership({
    id: "m-target",
    companyId: "c-1",
    userId: "user-8",
    roleIds: ["r-reader"],
  });
  await world.memberships.insert(target);
  await world.users.update(
    buildUser({ id: "user-8", email: "user-eight@example.com", status: "suspended" }),
  );

  await rejectsWith(
    world.assign({
      membershipId: "m-target",
      roleId: "r-owner",
      correlationId: "corr-assign-owner-inactive",
    }),
    "OwnershipTransferTargetNotActiveError",
  );

  const rejected = audit.of("role.assigned", "rejected");
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].actorUserId, "user-1");
  assert.equal(rejected[0].companyId, "c-1");
  assert.equal(rejected[0].resourceId, "m-target");
  assert.equal(rejected[0].correlationId, "corr-assign-owner-inactive");
  assert.equal(audit.of("role.assigned", "accepted").length, 0);
});

test("addMember audits the rejected ownership join when the target user is not active", async () => {
  const audit = createAuditWriter();
  const journal = [];
  const memberships = createMembershipRepository(
    [
      buildMembership({
        id: OWNER_MEMBERSHIP,
        companyId: COMPANY,
        userId: OWNER_USER,
        roleIds: [OWNER_ROLE],
      }),
    ],
    { journal },
  );
  const world = {
    audit,
    ids: createIdGenerator("id"),
    clock: createClock(NOW),
    companies: createCompanyRepository([buildCompany({ id: COMPANY })], { journal }),
    users: createUserRepository([
      buildUser({ id: OWNER_USER, email: "owner@example.com" }),
      buildUser({ id: "user-new", email: "new@example.com", status: "suspended" }),
    ]),
    memberships,
    roles: createRoleReader([{ id: OWNER_ROLE, permissionKeys: ["inventory.stock.read"] }]),
    companyPermissions: createCompanyPermissionRepository(),
    unitOfWork: createCompanyUnitOfWork({ journal }),
    seats: createSeatLimitReader(10),
    seatUsage: createSeatUsageQueries(() => 1),
    invitations: createPendingInvitationReader(0),
  };

  await rejectsWith(
    AddMember.execute(
      world.memberships,
      world.memberships,
      world.roles,
      world.seats,
      world.seatUsage,
      world.invitations,
      world.companyPermissions,
      CATALOG,
      world.companies,
      world.users,
      world.unitOfWork,
      world.ids,
      world.clock,
      {
        companyId: COMPANY,
        ownerRoleId: OWNER_ROLE,
        userId: "user-new",
        roleIds: [OWNER_ROLE],
        actor: { companyId: COMPANY, userId: OWNER_USER, membershipId: OWNER_MEMBERSHIP },
        correlationId: "corr-add-owner-inactive",
      },
      audit,
    ),
    "OwnershipTransferTargetNotActiveError",
  );

  const rejected = audit.of("member.joined", "rejected");
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].actorUserId, OWNER_USER);
  assert.equal(rejected[0].companyId, COMPANY);
  assert.equal(rejected[0].resourceId, "id-1");
  assert.equal(rejected[0].correlationId, "corr-add-owner-inactive");
  assert.equal(audit.of("member.joined", "accepted").length, 0);
});

// --- N10: company locking is required on the user unit of work ---------------------------------

test("user locking paths fail closed when the adapter cannot lock companies", async () => {
  const legacy = legacyUserUnitOfWork();
  const login = loginWorld({ unitOfWork: legacy });

  await assert.rejects(
    () => loginIn(login),
    (error) => {
      assert.ok(error instanceof Error);
      return true;
    },
  );
  assert.equal(legacy.calls.runLocked, 0);
  assert.equal(login.sessions.calls.insert, 0);

  const suspend = lifecycleWorld({ unitOfWork: legacy });

  await assert.rejects(
    () => suspendIn(suspend),
    (error) => {
      assert.ok(error instanceof Error);
      return true;
    },
  );
  assert.equal(legacy.calls.runLocked, 0);
  assert.equal(suspend.users.byId("user-1").status, "active");
  assert.equal(suspend.users.calls.update, 0);

  const remove = lifecycleWorld({ unitOfWork: legacy });

  await assert.rejects(
    () => deleteIn(remove),
    (error) => {
      assert.ok(error instanceof Error);
      return true;
    },
  );
  assert.equal(legacy.calls.runLocked, 0);
  assert.equal(remove.users.byId("user-1").status, "active");
  assert.equal(remove.users.calls.update, 0);
});

test("login, suspendUser and deleteUser use the company-locking path", async () => {
  const loginUow = companyLockingUnitOfWork();
  await loginIn(loginWorld({ unitOfWork: loginUow }));
  assert.deepEqual(loginUow.calls.runLockedWithCompanies, [[COMPANY]]);
  assert.equal(loginUow.calls.runLocked, 0);

  const suspendUow = companyLockingUnitOfWork();
  await suspendIn(lifecycleWorld({ unitOfWork: suspendUow, companyIds: ["company-2", COMPANY] }));
  assert.deepEqual(suspendUow.calls.runLockedWithCompanies, [[COMPANY, "company-2"]]);
  assert.equal(suspendUow.calls.runLocked, 0);

  const deleteUow = companyLockingUnitOfWork();
  await deleteIn(lifecycleWorld({ unitOfWork: deleteUow, companyIds: ["company-2", COMPANY] }));
  assert.deepEqual(deleteUow.calls.runLockedWithCompanies, [[COMPANY, "company-2"]]);
  assert.equal(deleteUow.calls.runLocked, 0);
});
