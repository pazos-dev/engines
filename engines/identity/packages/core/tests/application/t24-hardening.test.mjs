import assert from "node:assert/strict";
import test from "node:test";

import {
  AuditEntry,
  ChangePassword,
  CompanyId,
  CompanySettings,
  createIdentityEngine,
  PermissionCatalog,
  ResetPassword,
  resolveActorContext,
  RoleId,
} from "../../dist/index.js";
import { createAuditWriter } from "./audit-fakes.mjs";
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
  createUserRepository,
} from "./fakes.mjs";
import {
  buildUser as buildInvitationUser,
  createInvitationWorld,
  OWNER_USER as INVITER_USER,
} from "./invitation-world.mjs";
import { aWorld } from "./role-world.mjs";
import {
  createPendingInvitationReader,
  createSeatLimitReader,
  createSeatUsageQueries,
} from "./seat-fakes.mjs";

const NOW = new Date("2024-05-01T00:00:00.000Z");
const PASSWORD = "correct horse";
const COMPANY = "company-1";
const OWNER_ROLE = "r-owner";
const OWNER_USER = "user-owner";
const OWNER_MEMBERSHIP = "m-owner";

function trackingUnitOfWork() {
  let depth = 0;
  const locked = [];

  return {
    locked,
    depth: () => depth,
    async run(work) {
      depth += 1;

      try {
        return await work();
      } finally {
        depth -= 1;
      }
    },
    async runLocked(userId, work) {
      locked.push(userId.value);
      depth += 1;

      try {
        return await work();
      } finally {
        depth -= 1;
      }
    },
    async runLockedWithCompanies(userId, _companyIds, work) {
      locked.push(userId.value);
      depth += 1;

      try {
        return await work();
      } finally {
        depth -= 1;
      }
    },
  };
}

function createEngineWorld({
  companyStatus,
  audit = createAuditWriter(),
  lockoutPolicy,
  sessions: initialSessions = [],
} = {}) {
  const clock = createClock(NOW);
  const hasher = createPasswordHasher();
  const tokens = createTokenGenerator();
  const ids = createIdGenerator("id");
  const catalog = new PermissionCatalog([
    { key: "identity.company.settings.write", disableable: false },
    { key: "inventory.stock.read" },
    { key: "contability.entry.write" },
  ]);
  const users = createUserRepository([
    buildUser({ id: OWNER_USER, email: "owner@example.com", emailVerifiedAt: NOW }),
    buildUser({ id: "user-target", email: "target@example.com", emailVerifiedAt: NOW }),
  ]);
  const credentials = createCredentialRepository([
    buildCredential({ userId: OWNER_USER, passwordHash: hasher.encode(PASSWORD), updatedAt: NOW }),
  ]);
  const company = buildCompany({ id: COMPANY, status: companyStatus });
  const memberships = createMembershipRepository([
    buildMembership({
      id: OWNER_MEMBERSHIP,
      companyId: COMPANY,
      userId: OWNER_USER,
      roleIds: [OWNER_ROLE],
    }),
    buildMembership({
      id: "m-target",
      companyId: COMPANY,
      userId: "user-target",
      roleIds: ["r-member"],
    }),
  ]);
  memberships.findByUserAndCompany = (companyId, userId) =>
    memberships.findByCompanyAndUser(companyId, userId);
  const roles = createRoleRepository(
    [
      buildRole({
        id: OWNER_ROLE,
        companyId: COMPANY,
        name: "owner",
        isSystem: true,
        permissionKeys: [
          "identity.company.settings.write",
          "inventory.stock.read",
          "contability.entry.write",
        ],
      }),
      buildRole({
        id: "r-member",
        companyId: COMPANY,
        name: "member",
        permissionKeys: ["inventory.stock.read"],
      }),
    ],
    { memberships },
  );
  const companies = createCompanyRepository([company]);
  const sessions = createSessionRepository(initialSessions);
  const invitations = {
    findById: async () => null,
    findByTokenHash: async () => null,
    findPendingByEmail: async () => [],
    insert: async () => {},
    update: async () => {},
  };
  const unitOfWork = trackingUnitOfWork();
  const maintenance = {
    purgeEndedSessions: async () => 0,
    purgeExpiredInvitations: async () => 0,
    purgeConsumedChallenges: async () => 0,
    purgeExpiredIdempotencyKeys: async () => 0,
    pruneSecurityAudit: async () => 0,
    purgeDeletedAccountSecrets: async () => 0,
  };
  const ports = {
    companies,
    users,
    credentials,
    sessions,
    memberships,
    roles,
    companyPermissions: createCompanyPermissionRepository(),
    permissions: createPermissionRepository(),
    invitations,
    challenges: createIdentityChallengeRepository(),
    companyUnitOfWork: createCompanyUnitOfWork(),
    userUnitOfWork: unitOfWork,
    permissionUnitOfWork: createPermissionUnitOfWork(),
    seats: createSeatLimitReader(10),
    seatUsage: createSeatUsageQueries(
      (companyId) =>
        memberships.all().filter((entry) => entry.companyId.equals(companyId) && entry.occupiesSeat)
          .length,
    ),
    membershipExistence: memberships,
    pendingInvitations: createPendingInvitationReader(0),
    owners: { ownerRoleId: async () => new RoleId(OWNER_ROLE) },
    maintenance,
    hasher,
    tokens,
    ids,
    clock,
    audit,
  };
  const engine = createIdentityEngine({
    ports,
    config: {
      catalog,
      ...(lockoutPolicy === undefined ? {} : { lockoutPolicy }),
    },
  });

  return {
    audit,
    catalog,
    clock,
    companies,
    credentials,
    engine,
    hasher,
    ids,
    memberships,
    ports,
    sessions,
    tokens,
    unitOfWork,
    users,
  };
}

function actor(companyId = COMPANY) {
  return { companyId, userId: OWNER_USER, membershipId: OWNER_MEMBERSHIP };
}

test("AuditEntry rejects an empty or oversized correlation id with a named error", () => {
  for (const correlationId of ["", "x".repeat(201)]) {
    assert.throws(
      () =>
        AuditEntry.accepted({
          action: "session.revoked",
          resourceType: "session",
          resourceId: "session-1",
          occurredAt: NOW.getTime(),
          correlationId,
        }),
      (error) => error.name === "InvalidAuditCorrelationIdError",
    );
  }

  const atLimit = AuditEntry.accepted({
    action: "session.revoked",
    resourceType: "session",
    resourceId: "session-1",
    occurredAt: NOW.getTime(),
    correlationId: "x".repeat(200),
  });
  assert.equal(atLimit.correlationId?.length, 200);
});

test("CompanySettings measures the jsonb text length with PostgreSQL separators", () => {
  const base = {
    schemaVersion: 2,
    theme: "dark",
    colors: { primary: "#112233", accent: "#445566" },
    locale: "es-AR",
    logoUrl: "https://example.com/",
  };
  const serialized = JSON.stringify(base).length;
  const logoUrl = `${base.logoUrl}${"a".repeat(4090 - serialized)}`;
  const props = { ...base, logoUrl };

  assert.equal(JSON.stringify(props).length, 4090);
  assert.throws(
    () => new CompanySettings(props),
    (error) => error.name === "CompanySettingsTooLargeError",
  );
});

test("resolveActorContext rejects an actor whose user is suspended or deleted", async () => {
  for (const status of ["suspended", "deleted"]) {
    const catalog = new PermissionCatalog([{ key: "inventory.stock.read" }]);
    const memberships = createMembershipRepository([
      buildMembership({ id: OWNER_MEMBERSHIP, companyId: COMPANY, userId: OWNER_USER }),
    ]);
    const roles = createRoleRepository(
      [buildRole({ id: OWNER_ROLE, companyId: COMPANY, permissionKeys: ["inventory.stock.read"] })],
      { memberships },
    );
    const ports = {
      users: createUserRepository([buildUser({ id: OWNER_USER, status })]),
      memberships,
      roles,
      companyPermissions: createCompanyPermissionRepository(),
      catalog,
    };

    await assert.rejects(
      resolveActorContext(
        ports,
        { companyId: COMPANY, userId: OWNER_USER, membershipId: OWNER_MEMBERSHIP },
        new CompanyId(COMPANY),
      ),
      (error) => error.name === "ActorUserNotActiveError",
    );
  }
});

test("AcceptInvitation rejects an inviter whose user is suspended or deleted", async () => {
  for (const status of ["suspended", "deleted"]) {
    const world = createInvitationWorld({
      users: [
        buildInvitationUser({
          id: INVITER_USER,
          email: "owner@example.com",
          status,
        }),
      ],
    });
    await world.seedInvitation({ invitedByUserId: INVITER_USER, roleIds: ["r-member"] });

    await assert.rejects(world.accept(), (error) => error.name === "ActorUserNotActiveError");
  }
});

test("a suspended company refuses mutations with a named error and a durable rejection audit", async () => {
  const audit = createAuditWriter();
  const world = createEngineWorld({ companyStatus: "suspended", audit });

  await assert.rejects(
    world.engine.renameCompany({ companyId: COMPANY, name: "Nuevo", actor: actor() }),
    (error) => error.name === "CompanyNotActiveError",
  );
  assert.equal(world.companies.byId(COMPANY).name, "Acme");

  await assert.rejects(
    world.engine.addMember({
      companyId: COMPANY,
      ownerRoleId: OWNER_ROLE,
      userId: "user-new",
      roleIds: ["r-member"],
      actor: actor(),
    }),
    (error) => error.name === "CompanyNotActiveError",
  );
  assert.equal(world.memberships.byId("m-target").status, "active");

  assert.equal(audit.of("company.renamed", "rejected").length, 1);
  assert.equal(audit.of("member.joined", "rejected").length, 1);
});

test("leaveCompany revokes the leaving user's sessions in that company inside its lock", async () => {
  const tokens = createTokenGenerator();
  const session = buildSession({
    id: "session-target",
    userId: "user-target",
    companyId: COMPANY,
    tokenHash: await tokens.hash("target-token"),
  });
  const world = createEngineWorld({ sessions: [session] });
  world.ports.tokens = tokens;

  const result = await world.engine.leaveCompany({
    companyId: COMPANY,
    ownerRoleId: OWNER_ROLE,
    membershipId: "m-target",
  });

  assert.equal(result.membership.status, "removed");
  assert.ok(world.sessions.byId("session-target").revokedAt instanceof Date);
  assert.deepEqual(
    result.events.map((event) => event.type),
    ["MemberRemoved", "SessionRevoked"],
  );
});

test("disablePermission is idempotent on an already disabled key", async () => {
  const world = aWorld();

  await world.disable({ permissionKey: "inventory.stock.read" });
  const retry = await world.disable({ permissionKey: "inventory.stock.read" });

  assert.equal(retry.permissionKey.value, "inventory.stock.read");
  assert.deepEqual(world.companyPermissions.disabled({ value: "c-1" }), ["inventory.stock.read"]);
  assert.equal(world.companyPermissions.calls.disable, 2);
});

test("changePassword enforces the lockout policy on failed current passwords", async () => {
  const audit = createAuditWriter();
  const world = createEngineWorld({
    audit,
    lockoutPolicy: { maxFailedAttempts: 1, baseDelayMs: 60_000, maxDelayMs: 60_000 },
  });

  await assert.rejects(
    world.engine.changePassword({
      userId: OWNER_USER,
      currentPassword: "wrong password",
      newPassword: "new password",
    }),
    (error) => error.name === "WrongPasswordError",
  );

  const locked = world.credentials.lockoutOf(OWNER_USER);
  assert.equal(locked.failedAttempts, 1);
  assert.equal(locked.lockedUntil?.getTime(), NOW.getTime() + 60_000);
  assert.equal(audit.of("password.changed", "rejected").length, 1);

  const verifications = world.hasher.calls.verify;
  await assert.rejects(
    world.engine.changePassword({
      userId: OWNER_USER,
      currentPassword: PASSWORD,
      newPassword: "new password",
    }),
    (error) => error.name === "WrongPasswordError",
  );
  assert.equal(world.hasher.calls.verify, verifications, "a locked account does not pay scrypt");

  world.clock.advance(60_000);
  await world.engine.changePassword({
    userId: OWNER_USER,
    currentPassword: PASSWORD,
    newPassword: "new password",
  });
  const reset = world.credentials.lockoutOf(OWNER_USER);
  assert.equal(reset.failedAttempts, 0);
  assert.equal(reset.lockedUntil, undefined);
});

test("session revocations and their accepted audit share the user transaction", async () => {
  const auditEntries = [];
  const world = createEngineWorld();
  const depths = [];
  world.ports.audit = {
    async record(entry) {
      depths.push(world.unitOfWork.depth());
      auditEntries.push(entry);
      return world.audit.record(entry);
    },
  };

  const raw = "logout-raw-token";
  const session = buildSession({
    id: "session-logout",
    userId: OWNER_USER,
    companyId: COMPANY,
    tokenHash: await world.tokens.hash(raw),
  });
  world.ports.sessions = createSessionRepository([session]);
  const engine = createIdentityEngine({
    ports: world.ports,
    config: { catalog: world.catalog },
  });

  await engine.logout({ token: raw });
  assert.deepEqual(depths, [1]);
});

test("password rejection audits are durable for changePassword and resetPassword", async () => {
  const audit = createAuditWriter();
  const world = createEngineWorld({ audit });

  await assert.rejects(
    world.engine.changePassword({
      userId: OWNER_USER,
      currentPassword: "wrong password",
      newPassword: "new password",
    }),
    (error) => error.name === "WrongPasswordError",
  );
  assert.equal(audit.of("password.changed", "rejected").length, 1);

  const tokens = createTokenGenerator();
  const hasher = createPasswordHasher();
  const resetAudit = createAuditWriter();

  await assert.rejects(
    ResetPassword.execute(
      trackingUnitOfWork(),
      createUserRepository([buildUser({ id: OWNER_USER })]),
      createCredentialRepository([]),
      createIdentityChallengeRepository(),
      createSessionRepository([]),
      hasher,
      tokens,
      createClock(NOW),
      { token: "unknown-token", newPassword: "new password" },
      resetAudit,
    ),
    (error) => error.name === "UnknownChallengeError",
  );
  assert.equal(resetAudit.of("password.reset", "rejected").length, 1);
});

test("invitation failures record durable rejection audits", async () => {
  const audit = createAuditWriter();
  const world = createInvitationWorld({ audit });

  await assert.rejects(
    world.accept({ token: "unknown-token" }),
    (error) => error.name === "InvitationTokenNotFoundError",
  );
  assert.equal(audit.of("invitation.accepted", "rejected").length, 1);

  await assert.rejects(
    world.resend({ invitationId: "missing" }),
    (error) => error.name === "InvitationNotFoundError",
  );
  assert.equal(audit.of("invitation.resent", "rejected").length, 1);

  await assert.rejects(
    world.revoke({ invitationId: "missing" }),
    (error) => error.name === "InvitationNotFoundError",
  );
  assert.equal(audit.of("invitation.revoked", "rejected").length, 1);
});

test("ChangePassword accepts an optional lockout policy for direct callers", async () => {
  const world = createEngineWorld();
  await assert.rejects(
    ChangePassword.execute(
      world.unitOfWork,
      world.users,
      world.credentials,
      world.sessions,
      world.hasher,
      world.clock,
      {
        userId: OWNER_USER,
        currentPassword: "wrong password",
        newPassword: "new password",
      },
      undefined,
      { maxFailedAttempts: 1, baseDelayMs: 60_000, maxDelayMs: 60_000 },
    ),
    (error) => error.name === "WrongPasswordError",
  );
  assert.equal(world.credentials.lockoutOf(OWNER_USER).failedAttempts, 1);
});
