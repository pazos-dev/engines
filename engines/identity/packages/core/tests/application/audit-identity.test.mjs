import assert from "node:assert/strict";
import test from "node:test";

import {
  ChangeActiveCompany,
  ChangePassword,
  DeleteUser,
  Login,
  Logout,
  ReactivateUser,
  RequestPasswordReset,
  ResetPassword,
  RevokeAllSessions,
  RevokeSession,
  RoleId,
  SuspendUser,
} from "../../dist/index.js";
import { createAuditWriter } from "./audit-fakes.mjs";
import { buildChallenge, createIdentityChallengeRepository } from "./challenge-fakes.mjs";
import {
  buildCompany,
  buildMembership,
  createCompanyRepository,
  createCompanyUnitOfWork,
  createMembershipRepository,
} from "./company-fakes.mjs";
import { assertNoForbiddenFields } from "./event-assertions.mjs";
import {
  buildCredential,
  buildSession,
  buildUser,
  createClock,
  createCredentialRepository,
  createIdGenerator,
  createMembershipReader,
  createPasswordHasher,
  createSessionRepository,
  createTokenGenerator,
  createUnitOfWork,
  createUserRepository,
  createUserUnitOfWork,
} from "./fakes.mjs";

const NOW = new Date("2024-05-01T00:00:00.000Z");
const EMAIL = "ana@example.com";
const PASSWORD = "correct horse";
const RAW_TOKEN = "raw-session-token-sentinel";

function assertClean(entries, values = []) {
  for (const entry of entries) {
    assertNoForbiddenFields(entry);

    const serialized = JSON.stringify(entry);

    for (const value of values) {
      assert.ok(!serialized.includes(value), `audit leaks a sensitive value: ${serialized}`);
    }
  }
}

function setupLogin({ audit = createAuditWriter(), ...options } = {}) {
  const hasher = options.hasher ?? createPasswordHasher();
  const tokens = createTokenGenerator();
  const world = {
    audit,
    hasher,
    tokens,
    clock: options.clock ?? createClock(NOW),
    ids: createIdGenerator("session"),
    unitOfWork: createUnitOfWork(),
    users: createUserRepository(
      options.users ?? [buildUser({ email: EMAIL, emailVerifiedAt: NOW })],
    ),
    credentials: createCredentialRepository(
      options.credentials ?? [buildCredential({ passwordHash: hasher.encode(PASSWORD) })],
    ),
    memberships: createMembershipReader(options.memberships ?? [buildMembership()]),
    companies: createCompanyRepository(options.companies ?? [buildCompany({ id: "company-1" })]),
    sessions: createSessionRepository(options.sessions ?? []),
  };

  world.login = (input = {}, policy = undefined) =>
    Login.execute(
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
      { email: EMAIL, password: PASSWORD, companyId: "company-1", ...input },
      policy,
      world.audit,
    );

  return world;
}

test("login audits the accepted attempt inside the user lock and carries correlation", async () => {
  const audit = createAuditWriter();
  const depths = [];
  const world = setupLogin({
    audit: {
      ...audit,
      async record(entry) {
        depths.push(world.unitOfWork.depth());
        return audit.record(entry);
      },
    },
  });

  const result = await world.login({ correlationId: "corr-login" });
  const entries = audit.of("login.succeeded");

  assert.equal(entries.length, 1);
  assert.equal(entries[0].result, "accepted");
  assert.equal(entries[0].actorUserId, "user-1");
  assert.equal(entries[0].companyId, "company-1");
  assert.equal(entries[0].resourceType, "session");
  assert.equal(entries[0].resourceId, result.session.id);
  assert.equal(entries[0].occurredAt, NOW.getTime());
  assert.equal(entries[0].correlationId, "corr-login");
  assert.deepEqual(depths, [1], "el registro aceptado comparte la transaccion del hecho");
  assertClean(audit.entries, [PASSWORD, result.token, await world.tokens.hash(result.token)]);
});

test("login audits a failed attempt durably outside the failed login transaction", async () => {
  const audit = createAuditWriter();
  const depths = [];
  const world = setupLogin({
    audit: {
      ...audit,
      async record(entry) {
        depths.push(world.unitOfWork.depth());
        return audit.record(entry);
      },
    },
  });

  await assert.rejects(
    world.login({ password: "wrong password", correlationId: "corr-fail" }),
    (error) => error.name === "InvalidCredentialsError",
  );

  const entries = audit.of("login.failed");
  assert.equal(entries.length, 1);
  assert.equal(entries[0].result, "rejected");
  assert.equal(entries[0].actorUserId, undefined);
  assert.equal(entries[0].companyId, undefined);
  assert.equal(entries[0].resourceId, "user-1");
  assert.equal(entries[0].correlationId, "corr-fail");
  assert.deepEqual(depths, [0], "el rechazo se escribe afuera de la transaccion fallida");
  assert.equal(world.sessions.calls.insert, 0);
  assertClean(audit.entries, ["wrong password", PASSWORD]);
});

test("login audits the lockout trigger separately and without paying scrypt again", async () => {
  const audit = createAuditWriter();
  const world = setupLogin({ audit });
  const policy = { maxFailedAttempts: 1, baseDelayMs: 60_000, maxDelayMs: 60_000 };

  await assert.rejects(world.login({ password: "wrong password" }, policy));
  await assert.rejects(world.login({ password: PASSWORD }, policy));

  assert.equal(audit.of("login.failed").length, 2);
  const locked = audit.of("credential.locked");
  assert.equal(locked.length, 1);
  assert.equal(locked[0].result, "accepted");
  assert.equal(locked[0].resourceType, "credential");
  assert.equal(locked[0].resourceId, "user-1");
  assertClean(audit.entries, [PASSWORD, "wrong password"]);
});

test("requestPasswordReset audits the accepted request without email or token", async () => {
  const audit = createAuditWriter();
  const tokens = createTokenGenerator();
  const clock = createClock(NOW);
  const users = createUserRepository([buildUser()]);
  const challenges = createIdentityChallengeRepository([]);
  const result = await RequestPasswordReset.execute(
    createUnitOfWork(),
    users,
    challenges,
    tokens,
    clock,
    { email: EMAIL, correlationId: "corr-reset-request" },
    audit,
  );

  const entries = audit.of("password.reset_requested");
  assert.equal(entries.length, 1);
  assert.equal(entries[0].result, "accepted");
  assert.equal(entries[0].actorUserId, "user-1");
  assert.equal(entries[0].resourceType, "user");
  assert.equal(entries[0].resourceId, "user-1");
  assert.equal(entries[0].correlationId, "corr-reset-request");
  assertClean(audit.entries, [EMAIL, result.token]);
});

test("resetPassword audits the change and every revoked session without sensitive values", async () => {
  const audit = createAuditWriter();
  const tokens = createTokenGenerator();
  const hasher = createPasswordHasher();
  const clock = createClock(NOW);
  const token = "reset-token-sentinel";
  const newPassword = "new-password-sentinel";
  const challenge = buildChallenge({
    userId: "user-1",
    purpose: "reset_password",
    tokenHash: await tokens.hash(token),
    expiresAt: new Date(NOW.getTime() + 60 * 60 * 1000),
  });
  const sessions = createSessionRepository([
    buildSession({ id: "session-a", tokenHash: await tokens.hash("a") }),
    buildSession({ id: "session-b", tokenHash: await tokens.hash("b") }),
  ]);

  await ResetPassword.execute(
    createUnitOfWork(),
    createUserRepository([buildUser()]),
    createCredentialRepository([
      buildCredential({ passwordHash: hasher.encode(PASSWORD), updatedAt: NOW }),
    ]),
    createIdentityChallengeRepository([challenge]),
    sessions,
    hasher,
    tokens,
    clock,
    { token, newPassword, correlationId: "corr-reset" },
    audit,
  );

  const changed = audit.of("password.reset");
  assert.equal(changed.length, 1);
  assert.equal(changed[0].result, "accepted");
  assert.equal(changed[0].actorUserId, "user-1");
  assert.equal(changed[0].correlationId, "corr-reset");
  assert.equal(audit.of("session.revoked").length, 2);
  assertClean(audit.entries, [token, newPassword, PASSWORD]);
});

test("changePassword audits the accepted change and bulk revocation without hashes", async () => {
  const audit = createAuditWriter();
  const hasher = createPasswordHasher();
  const tokens = createTokenGenerator();
  const sessions = createSessionRepository([
    buildSession({ id: "session-a", tokenHash: await tokens.hash("a") }),
  ]);
  const users = createUserRepository([buildUser()]);
  const credentials = createCredentialRepository([
    buildCredential({ passwordHash: hasher.encode(PASSWORD), updatedAt: NOW }),
  ]);
  const newPassword = "new-password-sentinel";

  await ChangePassword.execute(
    createUserUnitOfWork({ resources: [users, credentials, sessions] }),
    users,
    credentials,
    sessions,
    hasher,
    createClock(NOW),
    { userId: "user-1", currentPassword: PASSWORD, newPassword, correlationId: "corr-change" },
    audit,
  );

  const changed = audit.of("password.changed");
  assert.equal(changed.length, 1);
  assert.equal(changed[0].result, "accepted");
  assert.equal(changed[0].actorUserId, "user-1");
  assert.equal(changed[0].resourceId, "user-1");
  assert.equal(changed[0].correlationId, "corr-change");
  assert.equal(audit.of("session.revoked").length, 1);
  assertClean(audit.entries, [
    PASSWORD,
    newPassword,
    hasher.encode(PASSWORD),
    hasher.encode(newPassword),
  ]);
});

test("logout and session revocations audit the accepted and denied attempts", async () => {
  const audit = createAuditWriter();
  const tokens = createTokenGenerator();
  const clock = createClock(NOW);
  const raw = RAW_TOKEN;
  const own = buildSession({ id: "session-own", tokenHash: await tokens.hash(raw) });
  const foreign = buildSession({
    id: "session-foreign",
    userId: "user-2",
    tokenHash: await tokens.hash("other"),
  });
  const sessions = createSessionRepository([own, foreign]);

  await Logout.execute(
    sessions,
    tokens,
    clock,
    { token: raw, correlationId: "corr-logout" },
    audit,
    createUnitOfWork(),
  );
  const loggedOut = audit.of("session.revoked", "accepted");
  assert.equal(loggedOut.length, 1);
  assert.equal(loggedOut[0].resourceId, "session-own");
  assert.equal(loggedOut[0].actorUserId, "user-1");
  assert.equal(loggedOut[0].companyId, "company-1");
  assert.equal(loggedOut[0].correlationId, "corr-logout");

  const fresh = createSessionRepository([
    buildSession({ id: "session-own-2", tokenHash: await tokens.hash(raw) }),
    foreign,
  ]);
  await RevokeSession.execute(
    fresh,
    clock,
    { actorUserId: "user-1", sessionId: "session-own-2", correlationId: "corr-revoke" },
    audit,
    undefined,
    createUnitOfWork(),
  );
  assert.equal(audit.of("session.revoked", "accepted").length, 2);

  await assert.rejects(
    RevokeSession.execute(
      fresh,
      clock,
      { actorUserId: "user-1", sessionId: "session-foreign", correlationId: "corr-denied" },
      audit,
      undefined,
      createUnitOfWork(),
    ),
    (error) => error.name === "SessionNotRevocableError",
  );
  const denied = audit.of("session.revoked", "rejected");
  assert.equal(denied.length, 1);
  assert.equal(denied[0].resourceId, "session-foreign");
  assert.equal(denied[0].actorUserId, "user-1");
  assert.equal(denied[0].correlationId, "corr-denied");

  const all = createSessionRepository([
    buildSession({ id: "session-a", tokenHash: await tokens.hash("a") }),
    buildSession({ id: "session-b", tokenHash: await tokens.hash("b") }),
  ]);
  await RevokeAllSessions.execute(
    all,
    clock,
    { userId: "user-1", correlationId: "corr-all" },
    audit,
    createUnitOfWork(),
  );
  assert.equal(audit.of("session.revoked", "accepted").length, 4);
  assertClean(audit.entries, [raw, RAW_TOKEN, own.tokenHash]);
});

test("changeActiveCompany audits the move and the denied destination", async () => {
  const audit = createAuditWriter();
  const tokens = createTokenGenerator();
  const clock = createClock(NOW);
  const raw = RAW_TOKEN;
  const session = buildSession({ id: "session-1", tokenHash: await tokens.hash(raw) });
  const companies = createCompanyRepository([
    buildCompany({ id: "company-1" }),
    buildCompany({ id: "company-2", name: "Otra", slug: "otra" }),
    buildCompany({ id: "company-3", name: "Suspendida", slug: "suspendida", status: "suspended" }),
  ]);
  const memberships = createMembershipRepository([
    buildMembership({ id: "m-2", companyId: "company-2", userId: "user-1" }),
    buildMembership({ id: "m-3", companyId: "company-3", userId: "user-1" }),
  ]);
  const world = {
    companies,
    memberships,
    sessions: createSessionRepository([session]),
    users: createUserRepository([buildUser()]),
    tokens,
    clock,
    unitOfWork: createCompanyUnitOfWork(),
  };
  const change = (input) =>
    ChangeActiveCompany.execute(
      world.companies,
      world.memberships,
      world.sessions,
      world.users,
      world.unitOfWork,
      world.tokens,
      world.clock,
      { token: raw, companyId: "company-2", ...input },
      audit,
    );

  await change({ correlationId: "corr-company" });
  const moved = audit.of("company.changed", "accepted");
  assert.equal(moved.length, 1);
  assert.equal(moved[0].actorUserId, "user-1");
  assert.equal(moved[0].companyId, "company-2");
  assert.equal(moved[0].resourceId, "session-1");
  assert.deepEqual(moved[0].changes, [{ field: "companyId", from: "company-1", to: "company-2" }]);
  assert.equal(moved[0].correlationId, "corr-company");

  await assert.rejects(change({ companyId: "company-3", correlationId: "corr-denied" }));
  const denied = audit.of("company.changed", "rejected");
  assert.equal(denied.length, 1);
  assert.equal(denied[0].actorUserId, "user-1");
  assert.equal(denied[0].resourceId, "session-1");
  assert.equal(denied[0].correlationId, "corr-denied");
});

test("user lifecycle audits accepted transitions and denied last-owner operations", async () => {
  const audit = createAuditWriter();
  const tokens = createTokenGenerator();
  const ownerRole = "r-owner";
  const ownerRoleReader = { ownerRoleId: async () => new RoleId(ownerRole) };
  const clock = createClock(NOW);

  const memberships = createMembershipRepository([
    buildMembership({ id: "m-1", companyId: "company-1", userId: "user-1", roleIds: ["r-member"] }),
    buildMembership({ id: "m-2", companyId: "company-1", userId: "user-2", roleIds: ["r-member"] }),
    buildMembership({
      id: "m-3",
      companyId: "company-1",
      userId: "user-3",
      roleIds: [ownerRole],
    }),
  ]);
  const sessions = createSessionRepository([
    buildSession({ id: "session-1", tokenHash: await tokens.hash("a") }),
  ]);
  const users = createUserRepository([
    buildUser({ id: "user-1", email: EMAIL }),
    buildUser({ id: "user-2", email: "beto@example.com" }),
    buildUser({ id: "user-3", email: "caro@example.com" }),
  ]);
  const world = {
    users,
    memberships,
    sessions,
    clock,
    owners: ownerRoleReader,
    unitOfWork: createUserUnitOfWork(),
  };

  await SuspendUser.execute(
    world.unitOfWork,
    users,
    memberships,
    world.owners,
    sessions,
    clock,
    { userId: "user-1", correlationId: "corr-suspend-user" },
    audit,
  );
  const suspendedEntry = audit.of("user.suspended", "accepted");
  assert.equal(suspendedEntry.length, 1);
  assert.equal(suspendedEntry[0].resourceId, "user-1");
  assert.equal(suspendedEntry[0].correlationId, "corr-suspend-user");
  assert.equal(audit.of("session.revoked", "accepted").length, 1);

  await assert.rejects(
    SuspendUser.execute(
      world.unitOfWork,
      users,
      memberships,
      world.owners,
      sessions,
      clock,
      { userId: "user-3", correlationId: "corr-denied-owner" },
      audit,
    ),
    (error) => error.name === "LastActiveOwnerCannotBeSuspendedError",
  );
  assert.equal(audit.of("user.suspended", "rejected").length, 1);
  assert.equal(audit.of("user.suspended", "rejected")[0].resourceId, "user-3");

  users.restore(users.snapshot());
  await ReactivateUser.execute(
    world.unitOfWork,
    users,
    clock,
    { userId: "user-1", correlationId: "corr-reactivate" },
    audit,
  );
  const reactivated = audit.of("user.reactivated", "accepted");
  assert.equal(reactivated.length, 1);
  assert.equal(reactivated[0].resourceId, "user-1");

  await assert.rejects(
    DeleteUser.execute(
      world.unitOfWork,
      users,
      memberships,
      world.owners,
      sessions,
      clock,
      { userId: "user-3", correlationId: "corr-denied-delete" },
      audit,
    ),
    (error) => error.name === "LastActiveOwnerCannotBeDeletedError",
  );
  await DeleteUser.execute(
    world.unitOfWork,
    users,
    memberships,
    world.owners,
    sessions,
    clock,
    { userId: "user-2", correlationId: "corr-delete" },
    audit,
  );
  assert.equal(audit.of("user.deleted", "rejected").length, 1);
  const deleted = audit.of("user.deleted", "accepted");
  assert.equal(deleted.length, 1);
  assert.equal(deleted[0].resourceId, "user-2");
  assertClean(audit.entries, [PASSWORD, RAW_TOKEN, EMAIL]);
  assert.ok(audit.of("session.revoked", "accepted").length >= 1);
});
