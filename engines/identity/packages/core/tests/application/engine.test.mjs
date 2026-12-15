import assert from "node:assert/strict";
import test from "node:test";

import { createIdentityEngine, PermissionCatalog, RoleId } from "../../dist/index.js";
import {
  buildRole,
  createCompanyPermissionRepository,
  createPermissionRepository,
  createPermissionUnitOfWork,
  createRoleRepository,
} from "./authorization-fakes.mjs";
import { createIdentityChallengeRepository } from "./challenge-fakes.mjs";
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
  createIdGenerator,
  createPasswordHasher,
  createSessionRepository,
  createTokenGenerator,
  createUnitOfWork,
  createUserRepository,
} from "./fakes.mjs";
import { createInvitationRepository } from "./invitation-world.mjs";
import {
  createPendingInvitationReader,
  createSeatLimitReader,
  createSeatUsageQueries,
} from "./seat-fakes.mjs";

const NOW = new Date("2024-05-01T00:00:00.000Z");
const PASSWORD = "correct horse";
const EMAIL = "ana@example.com";

const ENGINE_METHODS = [
  "acceptInvitation",
  "addMember",
  "archiveCompany",
  "assignRole",
  "changeActiveCompany",
  "changePassword",
  "createCompany",
  "createRequestScope",
  "createRole",
  "deleteRole",
  "deleteUser",
  "disablePermission",
  "enablePermission",
  "getEffectivePermissions",
  "inviteMember",
  "leaveCompany",
  "listSessions",
  "login",
  "logout",
  "pruneSecurityAudit",
  "purgeConsumedChallenges",
  "purgeDeletedAccountSecrets",
  "purgeEndedSessions",
  "purgeExpiredIdempotencyKeys",
  "purgeExpiredInvitations",
  "reactivateCompany",
  "reactivateMember",
  "reactivateUser",
  "refresh",
  "register",
  "removeMember",
  "renameCompany",
  "requestPasswordReset",
  "resendInvitation",
  "resetPassword",
  "revokeAllSessions",
  "revokeInvitation",
  "revokeRole",
  "revokeSession",
  "suspendCompany",
  "suspendMember",
  "suspendUser",
  "syncPermissions",
  "transferOwnership",
  "updateCompanySettings",
  "updateRolePermissions",
  "updateUserSettings",
  "validateCompanyContext",
  "validateSession",
  "verifyEmail",
];

const CATALOG = new PermissionCatalog([
  { key: "inventory.stock.read" },
  { key: "contability.entry.write" },
]);

function createWorld({ sessionPolicy = undefined } = {}) {
  const clock = createClock(NOW);
  const hasher = createPasswordHasher();
  const tokens = createTokenGenerator();
  const ids = createIdGenerator("id");
  const users = createUserRepository([
    buildUser({ id: "user-1", email: EMAIL, emailVerifiedAt: NOW }),
  ]);
  const credentials = createCredentialRepository([
    buildCredential({ passwordHash: hasher.encode(PASSWORD) }),
  ]);
  const company = buildCompany({ id: "company-1" });
  const membership = buildMembership({
    id: "membership-1",
    companyId: "company-1",
    userId: "user-1",
    roleIds: ["r-owner"],
  });
  const memberships = createMembershipRepository([membership]);
  memberships.findByUserAndCompany = (companyId, userId) =>
    memberships.findByCompanyAndUser(companyId, userId);
  const roles = createRoleRepository(
    [
      buildRole({
        id: "r-owner",
        companyId: "company-1",
        permissionKeys: ["inventory.stock.read"],
      }),
    ],
    { memberships },
  );
  const companies = createCompanyRepository([company]);
  const sessions = createSessionRepository([]);
  const challenges = createIdentityChallengeRepository();
  const invitations = createInvitationRepository();
  const companyPermissions = createCompanyPermissionRepository();
  const permissions = createPermissionRepository();
  const seatUsage = createSeatUsageQueries(
    (companyId) =>
      memberships.all().filter((entry) => entry.companyId.equals(companyId) && entry.occupiesSeat)
        .length,
  );
  const maintenanceCalls = [];
  const maintenance = {
    async purgeEndedSessions(batch) {
      maintenanceCalls.push(["purgeEndedSessions", batch]);
      return 0;
    },
    async purgeExpiredInvitations(batch) {
      maintenanceCalls.push(["purgeExpiredInvitations", batch]);
      return 0;
    },
    async purgeConsumedChallenges(batch) {
      maintenanceCalls.push(["purgeConsumedChallenges", batch]);
      return 0;
    },
    async purgeExpiredIdempotencyKeys(batch) {
      maintenanceCalls.push(["purgeExpiredIdempotencyKeys", batch]);
      return 0;
    },
    async pruneSecurityAudit(batch) {
      maintenanceCalls.push(["pruneSecurityAudit", batch]);
      return 0;
    },
    async purgeDeletedAccountSecrets(limit) {
      maintenanceCalls.push(["purgeDeletedAccountSecrets", limit]);
      return 0;
    },
  };

  const ports = {
    companies,
    users,
    credentials,
    sessions,
    memberships,
    roles,
    companyPermissions,
    permissions,
    invitations,
    challenges,
    companyUnitOfWork: createCompanyUnitOfWork(),
    userUnitOfWork: createUnitOfWork(),
    permissionUnitOfWork: createPermissionUnitOfWork(),
    seats: createSeatLimitReader(10),
    seatUsage,
    membershipExistence: memberships,
    pendingInvitations: createPendingInvitationReader(
      (companyId, now) =>
        invitations
          .all()
          .filter(
            (invitation) =>
              invitation.companyId.equals(companyId) &&
              invitation.occupiesSeat &&
              !invitation.isExpiredAt(now),
          ).length,
    ),
    owners: { ownerRoleId: async () => new RoleId("r-owner") },
    maintenance,
    hasher,
    tokens,
    ids,
    clock,
  };

  const engine = createIdentityEngine({
    ports,
    config: {
      catalog: CATALOG,
      ...(sessionPolicy === undefined ? {} : { sessionPolicy }),
    },
  });

  return {
    clock,
    ports,
    engine,
    maintenanceCalls,
    sessions,
    users,
    companies,
  };
}

function login(world, input = {}) {
  return world.engine.login({
    email: EMAIL,
    password: PASSWORD,
    companyId: "company-1",
    ...input,
  });
}

test("createIdentityEngine wires every public use case as a bound method", () => {
  const world = createWorld();
  const { listSessions, validateSession, login: loginBound } = world.engine;

  assert.equal(typeof listSessions, "function");
  assert.equal(typeof validateSession, "function");
  assert.equal(typeof loginBound, "function");
  assert.deepEqual(Object.keys(world.engine).toSorted(), ENGINE_METHODS);
});

test("the factory forwards through the provided ports and the configured session policy", async () => {
  const world = createWorld({
    sessionPolicy: { maxActiveSessionsPerUser: 2, onLimit: "reject" },
  });
  const { login: loginBound, listSessions, validateSession } = world.engine;

  const first = await loginBound({
    email: EMAIL,
    password: PASSWORD,
    companyId: "company-1",
    deviceLabel: "mobile",
  });
  world.clock.advance(1000);
  const second = await loginBound({
    email: EMAIL,
    password: PASSWORD,
    companyId: "company-1",
    deviceLabel: "pc",
  });

  assert.equal(first.session.deviceLabel, "mobile");
  assert.equal(second.session.deviceLabel, "pc");
  assert.equal(world.sessions.size(), 2);
  assert.notEqual(first.session.id, second.session.id);

  await assert.rejects(
    loginBound({ email: EMAIL, password: PASSWORD, companyId: "company-1" }),
    (error) => error.name === "SessionLimitReachedError",
  );

  const listed = await listSessions({ userId: "user-1" });
  assert.deepEqual(
    listed.sessions.map((session) => [session.id, session.deviceLabel]),
    [
      [second.session.id, "pc"],
      [first.session.id, "mobile"],
    ],
  );

  const validated = await validateSession({ token: first.token });
  assert.equal(validated.session.id, first.session.id);
  assert.equal(Object.hasOwn(validated.session, "tokenHash"), false);
});

test("two engines built over separate ports share no state", async () => {
  const left = createWorld();
  const right = createWorld();

  const leftLogin = await login(left, { deviceLabel: "left" });
  await login(right, { deviceLabel: "right" });

  assert.equal(left.sessions.size(), 1);
  assert.equal(right.sessions.size(), 1);
  assert.equal(left.sessions.byId(leftLogin.session.id).deviceLabel, "left");
  assert.equal(right.sessions.byId(leftLogin.session.id).deviceLabel, "right");
  assert.equal(left.ports.clock === right.ports.clock, false);
});

test("the factory resolves effective permissions against the host catalog", async () => {
  const world = createWorld();

  const result = await world.engine.getEffectivePermissions({
    companyId: "company-1",
    userId: "user-1",
  });

  assert.equal(result.permissions.has("inventory.stock.read"), true);
  assert.equal(result.permissions.has("contability.entry.write"), false);
  assert.equal(result.membership?.id.value, "membership-1");
});

test("maintenance methods carry the configured clock into the maintenance store", async () => {
  const world = createWorld();

  const summary = await world.engine.purgeEndedSessions({ retentionMs: 1000, batchSize: 5 });

  assert.deepEqual(summary, { deleted: 0 });
  assert.equal(world.maintenanceCalls.length, 1);
  assert.equal(world.maintenanceCalls[0][0], "purgeEndedSessions");
  assert.equal(
    world.maintenanceCalls[0][1].cutoff.toISOString(),
    new Date(NOW.getTime() - 1000).toISOString(),
  );
  assert.equal(world.maintenanceCalls[0][1].limit, 5);
});

test("createRequestScope returns a fresh scope bound to the engine ports", () => {
  const world = createWorld();
  const first = world.engine.createRequestScope();
  const second = world.engine.createRequestScope();

  assert.notEqual(first, second);
  assert.equal(typeof first.companyContext, "function");
  assert.equal(typeof first.effectivePermissions, "function");
});

test("the factory keeps accepting a seeded session for listing", async () => {
  const world = createWorld();
  const tokens = world.ports.tokens;
  const session = buildSession({
    id: "session-seed",
    tokenHash: await tokens.hash("raw-seed"),
    deviceLabel: "tablet",
  });
  const seeded = createSessionRepository([session]);
  const engine = createIdentityEngine({
    ports: { ...world.ports, sessions: seeded },
    config: { catalog: CATALOG },
  });

  const result = await engine.listSessions({ userId: "user-1" });

  assert.deepEqual(
    result.sessions.map((entry) => [entry.id, entry.deviceLabel]),
    [["session-seed", "tablet"]],
  );
});
