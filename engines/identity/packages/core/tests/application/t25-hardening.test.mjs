import assert from "node:assert/strict";
import test from "node:test";

import {
  ChangePassword,
  CompanyId,
  DeleteUser,
  RemoveMember,
  RevokeAllSessions,
  RevokeSession,
  RoleId,
  SuspendMember,
  SuspendUser,
  TransferOwnership,
} from "../../dist/index.js";
import { createAuditWriter } from "./audit-fakes.mjs";
import {
  buildCompany,
  buildMembership,
  createCompanyRepository,
  createCompanyUnitOfWork,
  createMembershipRepository,
} from "./company-fakes.mjs";
import {
  buildCredential,
  buildSession,
  buildUser,
  createClock,
  createCredentialRepository,
  createPasswordHasher,
  createSessionRepository,
  createTokenGenerator,
  createUnitOfWork,
  createUserRepository,
  createUserUnitOfWork,
} from "./fakes.mjs";
import { createInvitationWorld } from "./invitation-world.mjs";
import { aWorld } from "./role-world.mjs";

const NOW = new Date("2024-05-01T00:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const NOW_PLUS = new Date(NOW.getTime() + 60_000);
const PASSWORD = "correct horse";
const COMPANY = "company-1";
const OTHER = "company-2";
const OWNER_ROLE = "r-owner";

function ownerRoleReader(companyIds = [COMPANY]) {
  return {
    async ownerRoleId(companyId) {
      if (!companyIds.includes(companyId.value)) {
        throw new Error(`no owner role configured for ${companyId.value}`);
      }

      return new RoleId(OWNER_ROLE);
    },
  };
}

async function futureSession(tokens, overrides = {}) {
  return buildSession({
    id: "session-future",
    userId: "user-1",
    companyId: COMPANY,
    tokenHash: await tokens.hash("future"),
    issuedAt: NOW_PLUS,
    expiresAt: new Date(NOW_PLUS.getTime() + HOUR),
    absoluteExpiresAt: new Date(NOW_PLUS.getTime() + 7 * 24 * HOUR),
    ...overrides,
  });
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name, `expected ${name}, got ${error.name}: ${error.message}`);
    return true;
  });
}

// --- N1: stale clock revocation ----------------------------------------------------------------

test("revokeSession and revokeAllSessions revoke a session issued ahead of the supplied clock", async () => {
  const tokens = createTokenGenerator();
  const future = await futureSession(tokens);
  const sessions = createSessionRepository([future]);
  const clock = createClock(NOW);

  const revoked = await RevokeSession.execute(
    sessions,
    clock,
    { actorUserId: "user-1", sessionId: future.id.value },
    undefined,
    undefined,
    createUnitOfWork(),
  );

  assert.equal(revoked.session.revokedAt, NOW.toISOString());

  const other = createSessionRepository([await futureSession(tokens, { id: "session-future-2" })]);
  const all = await RevokeAllSessions.execute(
    other,
    clock,
    { userId: "user-1" },
    undefined,
    createUnitOfWork(),
  );

  assert.equal(all.revokedSessions, 1);
});

test("changePassword revokes a session issued ahead of the supplied clock", async () => {
  const tokens = createTokenGenerator();
  const hasher = createPasswordHasher();
  const future = await futureSession(tokens);
  const sessions = createSessionRepository([future]);
  const users = createUserRepository([buildUser({ id: "user-1" })]);
  const credentials = createCredentialRepository([
    buildCredential({ passwordHash: hasher.encode(PASSWORD), updatedAt: NOW }),
  ]);

  const result = await ChangePassword.execute(
    createUserUnitOfWork({ resources: [users, credentials, sessions] }),
    users,
    credentials,
    sessions,
    hasher,
    createClock(NOW),
    { userId: "user-1", currentPassword: PASSWORD, newPassword: "battery staple" },
  );

  assert.equal(result.revokedSessions, 1);
  assert.ok(sessions.byId("session-future").revokedAt instanceof Date);
});

// --- N2: ownership promotion race --------------------------------------------------------------

test("suspendUser and deleteUser lock every company the user belongs to, not only owned ones", async () => {
  for (const action of ["suspend", "delete"]) {
    const journal = [];
    const memberships = createMembershipRepository(
      [
        buildMembership({ id: "m-1", companyId: COMPANY, userId: "user-1", roleIds: ["r-member"] }),
        buildMembership({
          id: "m-2",
          companyId: OTHER,
          userId: "user-1",
          roleIds: [OWNER_ROLE],
        }),
        buildMembership({
          id: "m-3",
          companyId: OTHER,
          userId: "user-2",
          roleIds: [OWNER_ROLE],
        }),
      ],
      { journal },
    );
    const world = {
      clock: createClock(NOW),
      users: createUserRepository([
        buildUser({ id: "user-1", email: "one@example.com" }),
        buildUser({ id: "user-2", email: "two@example.com" }),
      ]),
      memberships,
      sessions: createSessionRepository([], journal),
      owners: ownerRoleReader([COMPANY, OTHER]),
      unitOfWork: createUserUnitOfWork({ journal }),
    };
    const run = () =>
      action === "suspend"
        ? SuspendUser.execute(
            world.unitOfWork,
            world.users,
            world.memberships,
            world.owners,
            world.sessions,
            world.clock,
            { userId: "user-1" },
          )
        : DeleteUser.execute(
            world.unitOfWork,
            world.users,
            world.memberships,
            world.owners,
            world.sessions,
            world.clock,
            { userId: "user-1" },
          );

    await run();

    assert.deepEqual(world.unitOfWork.companyLocks.toSorted(), [COMPANY, OTHER]);
  }
});

test("transferOwnership refuses a target whose user account is suspended", async () => {
  const journal = [];
  const memberships = createMembershipRepository(
    [
      buildMembership({ id: "m-1", companyId: COMPANY, userId: "user-1", roleIds: [OWNER_ROLE] }),
      buildMembership({ id: "m-2", companyId: COMPANY, userId: "user-2", roleIds: [] }),
    ],
    { journal },
  );
  const users = createUserRepository([
    buildUser({ id: "user-1", email: "one@example.com" }),
    buildUser({ id: "user-2", email: "two@example.com", status: "suspended" }),
  ]);

  await rejectsWith(
    TransferOwnership.execute(
      memberships,
      createCompanyRepository([buildCompany({ id: COMPANY })]),
      createCompanyUnitOfWork({ journal }),
      createClock(NOW),
      {
        companyId: COMPANY,
        ownerRoleId: OWNER_ROLE,
        toMembershipId: "m-2",
        actor: { companyId: COMPANY, userId: "user-1", membershipId: "m-1" },
      },
      undefined,
      undefined,
      users,
    ),
    "OwnershipTransferTargetNotActiveError",
  );
  assert.equal(memberships.calls.update, 0);
});

test("assignRole refuses to promote a suspended target user into the owner role", async () => {
  const world = aWorld();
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
    world.assign({ membershipId: "m-target", roleId: OWNER_ROLE }),
    "OwnershipTransferTargetNotActiveError",
  );
  const stored = await world.memberships.findById(new CompanyId("c-1"), target.id);
  assert.equal(stored.hasRole(new RoleId(OWNER_ROLE)), false);
});

// --- N3: suspended actor on member paths ------------------------------------------------------

function memberWorld({ actorStatus = "active" } = {}) {
  const journal = [];
  const memberships = createMembershipRepository(
    [
      buildMembership({
        id: "m-owner",
        companyId: COMPANY,
        userId: "user-1",
        roleIds: [OWNER_ROLE],
      }),
      buildMembership({
        id: "m-actor",
        companyId: COMPANY,
        userId: "user-2",
        roleIds: ["r-admin"],
      }),
      buildMembership({
        id: "m-target",
        companyId: COMPANY,
        userId: "user-3",
        roleIds: ["r-member"],
      }),
    ],
    { journal },
  );
  return {
    journal,
    clock: createClock(NOW),
    companies: createCompanyRepository([buildCompany({ id: COMPANY })], { journal }),
    memberships,
    sessions: createSessionRepository([], journal),
    users: createUserRepository([
      buildUser({ id: "user-1", email: "owner@example.com" }),
      buildUser({ id: "user-2", email: "admin@example.com", status: actorStatus }),
      buildUser({ id: "user-3", email: "target@example.com" }),
    ]),
    owners: ownerRoleReader([COMPANY]),
    unitOfWork: createCompanyUnitOfWork({ journal }),
  };
}

test("removeMember and suspendMember refuse an actor whose user account was suspended", async () => {
  for (const action of ["remove", "suspend"]) {
    const world = memberWorld({ actorStatus: "suspended" });
    const input = {
      companyId: COMPANY,
      ownerRoleId: OWNER_ROLE,
      membershipId: "m-target",
      actor: { companyId: COMPANY, userId: "user-2", membershipId: "m-actor" },
    };
    const run = () =>
      action === "remove"
        ? RemoveMember.execute(
            world.memberships,
            world.sessions,
            world.companies,
            world.unitOfWork,
            world.clock,
            input,
            undefined,
            world.users,
          )
        : SuspendMember.execute(
            world.memberships,
            world.sessions,
            world.companies,
            world.unitOfWork,
            world.clock,
            input,
            undefined,
            world.users,
          );

    await rejectsWith(run(), "InactiveActorError");
    assert.equal(world.memberships.byId("m-target").status, "active");
  }
});

test("a user suspended through suspendUser cannot later remove or transfer with that membership", async () => {
  const world = memberWorld();
  world.users = createUserRepository([
    buildUser({ id: "user-1", email: "owner@example.com" }),
    buildUser({ id: "user-2", email: "admin@example.com" }),
    buildUser({ id: "user-3", email: "target@example.com" }),
    buildUser({ id: "user-4", email: "owner2@example.com" }),
  ]);
  await world.memberships.insert(
    buildMembership({
      id: "m-owner-2",
      companyId: COMPANY,
      userId: "user-4",
      roleIds: [OWNER_ROLE],
    }),
  );

  await SuspendUser.execute(
    createUserUnitOfWork({ journal: world.journal, resources: [world.users] }),
    world.users,
    world.memberships,
    world.owners,
    world.sessions,
    world.clock,
    { userId: "user-2" },
  );

  await rejectsWith(
    RemoveMember.execute(
      world.memberships,
      world.sessions,
      world.companies,
      world.unitOfWork,
      world.clock,
      {
        companyId: COMPANY,
        ownerRoleId: OWNER_ROLE,
        membershipId: "m-target",
        actor: { companyId: COMPANY, userId: "user-2", membershipId: "m-actor" },
      },
      undefined,
      world.users,
    ),
    "InactiveActorError",
  );

  await SuspendUser.execute(
    createUserUnitOfWork({ journal: world.journal, resources: [world.users] }),
    world.users,
    world.memberships,
    world.owners,
    world.sessions,
    world.clock,
    { userId: "user-1" },
  );

  await rejectsWith(
    TransferOwnership.execute(
      world.memberships,
      world.companies,
      world.unitOfWork,
      world.clock,
      {
        companyId: COMPANY,
        ownerRoleId: OWNER_ROLE,
        toMembershipId: "m-target",
        actor: { companyId: COMPANY, userId: "user-1", membershipId: "m-owner" },
      },
      undefined,
      undefined,
      world.users,
    ),
    "InactiveActorError",
  );
});

// --- N4: rejected audit of a new invited user -------------------------------------------------

test("acceptInvitation rejection audit does not reference a newly created user", async () => {
  const audit = createAuditWriter();
  const world = createInvitationWorld({ audit, maxUsers: 5 });
  await world.seedInvitation({ email: "guest@example.com", roleIds: ["r-member"] });
  const original = world.memberships;
  world.memberships = {
    ...original,
    async insert() {
      throw new Error("membership insert failed");
    },
  };

  await assert.rejects(world.accept(), /membership insert failed/);
  const rejected = audit.of("invitation.accepted", "rejected");
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].actorUserId, undefined);
});
