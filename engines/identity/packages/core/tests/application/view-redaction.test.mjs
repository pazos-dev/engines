import assert from "node:assert/strict";
import test from "node:test";

import {
  ChangeActiveCompany,
  ListSessions,
  Login,
  Logout,
  PermissionCatalog,
  Refresh,
  Register,
  RevokeSession,
  ValidateCompanyContext,
  ValidateSession,
} from "../../dist/index.js";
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
} from "./fakes.mjs";
import { createInvitationWorld } from "./invitation-world.mjs";

const NOW = new Date("2024-05-01T00:00:00.000Z");
const RAW = "raw-session-token-sentinel";
const PASSWORD = "correct horse";
const EMAIL = "ana@example.com";

function assertRedactedView(view, secrets = []) {
  assertNoForbiddenFields(view);
  assert.equal(Object.hasOwn(view, "tokenHash"), false);
  const serialized = JSON.stringify(view);

  for (const secret of secrets) {
    assert.ok(!serialized.includes(secret), `the view leaks a secret: ${serialized}`);
  }
}

function assertSessionView(view, { status = "active", deviceLabel } = {}) {
  assert.deepEqual(
    Object.keys(view).toSorted(),
    [
      "absoluteExpiresAt",
      "companyId",
      "deviceLabel",
      "expiresAt",
      "id",
      "issuedAt",
      ...(status === "revoked" ? ["revokedAt"] : []),
      "status",
      "userId",
    ]
      .filter((key) => key !== "deviceLabel" || deviceLabel !== undefined)
      .toSorted(),
  );
  assert.equal(view.status, status);

  if (deviceLabel !== undefined) {
    assert.equal(view.deviceLabel, deviceLabel);
  }
}

async function sessionWorld({ deviceLabel = undefined } = {}) {
  const tokens = createTokenGenerator();
  const tokenHash = await tokens.hash(RAW);
  const session = buildSession({ tokenHash, deviceLabel });
  const sessions = createSessionRepository([session]);

  return {
    tokens,
    tokenHash,
    session,
    clock: createClock(NOW),
    users: createUserRepository([buildUser()]),
    sessions,
    unitOfWork: createUnitOfWork(),
  };
}

test("session results expose redacted view DTOs without the token hash", async () => {
  const world = await sessionWorld({ deviceLabel: "mobile" });

  const validated = await ValidateSession.execute(
    world.sessions,
    world.users,
    world.tokens,
    world.clock,
    { token: RAW },
  );
  assertSessionView(validated.session, { deviceLabel: "mobile" });
  assert.equal(validated.session.id, "session-1");
  assert.equal(validated.session.companyId, "company-1");
  assert.equal(validated.session.issuedAt, NOW.toISOString());
  assertRedactedView(validated.session, [RAW, world.tokenHash]);

  const listed = await ListSessions.execute(world.sessions, world.clock, { userId: "user-1" });
  assert.equal(listed.sessions.length, 1);
  assertSessionView(listed.sessions[0], { deviceLabel: "mobile" });
  assertRedactedView(listed.sessions[0], [RAW, world.tokenHash]);

  const loggedOut = await Logout.execute(
    world.sessions,
    world.tokens,
    world.clock,
    { token: RAW },
    undefined,
    world.unitOfWork,
  );
  assertSessionView(loggedOut.session, { status: "revoked", deviceLabel: "mobile" });
  assert.equal(loggedOut.session.revokedAt, NOW.toISOString());
  assertRedactedView(loggedOut.session, [RAW, world.tokenHash]);
});

test("revokeSession and changeActiveCompany answer redacted session views", async () => {
  const world = await sessionWorld({ deviceLabel: "phone" });

  const revoked = await RevokeSession.execute(
    world.sessions,
    world.clock,
    { actorUserId: "user-1", sessionId: "session-1" },
    undefined,
    undefined,
    world.unitOfWork,
  );
  assertSessionView(revoked.session, { status: "revoked", deviceLabel: "phone" });
  assertRedactedView(revoked.session, [RAW, world.tokenHash]);

  const tokens = createTokenGenerator();
  const session = buildSession({
    id: "session-2",
    tokenHash: await tokens.hash(RAW),
    deviceLabel: "tablet",
  });
  const moved = await ChangeActiveCompany.execute(
    createCompanyRepository([
      buildCompany({ id: "company-1" }),
      buildCompany({ id: "company-2", name: "Otra", slug: "otra" }),
    ]),
    createMembershipRepository([
      buildMembership({ id: "m-2", companyId: "company-2", userId: "user-1" }),
    ]),
    createSessionRepository([session]),
    createUserRepository([buildUser()]),
    createCompanyUnitOfWork(),
    tokens,
    createClock(NOW),
    { token: RAW, companyId: "company-2" },
  );

  assertSessionView(moved.session, { deviceLabel: "tablet" });
  assert.equal(moved.session.companyId, "company-2");
  assertRedactedView(moved.session, [RAW, await tokens.hash(RAW)]);
});

test("validateCompanyContext answers a redacted session view", async () => {
  const tokens = createTokenGenerator();
  const tokenHash = await tokens.hash(RAW);
  const company = buildCompany({ id: "company-1" });
  const membership = buildMembership({
    id: "membership-1",
    companyId: "company-1",
    userId: "user-1",
    roleIds: ["r-member"],
  });
  const catalog = new PermissionCatalog([{ key: "ledger.entry.read" }]);

  const result = await ValidateCompanyContext.execute(
    createSessionRepository([buildSession({ tokenHash, deviceLabel: "pc" })]),
    createUserRepository([buildUser()]),
    createCompanyRepository([company]),
    createMembershipRepository([membership]),
    createRoleRepository([buildRole({ id: "r-member", companyId: "company-1" })]),
    createCompanyPermissionRepository(),
    catalog,
    tokens,
    createClock(NOW),
    { token: RAW, companyId: "company-1" },
  );

  assertSessionView(result.session, { deviceLabel: "pc" });
  assert.equal(result.session.id, "session-1");
  assertRedactedView(result.session, [RAW, tokenHash]);
});

test("login and refresh expose redacted session views while keeping raw tokens at creation", async () => {
  const hasher = createPasswordHasher();
  const tokens = createTokenGenerator();
  const sessions = createSessionRepository([]);
  const loginWorld = {
    clock: createClock(NOW),
    hasher,
    tokens,
    users: createUserRepository([buildUser({ email: EMAIL, emailVerifiedAt: NOW })]),
    credentials: createCredentialRepository([
      buildCredential({ passwordHash: hasher.encode(PASSWORD) }),
    ]),
    memberships: createMembershipReader([buildMembership()]),
    companies: createCompanyRepository([buildCompany({ id: "company-1" })]),
    sessions,
  };

  const login = await Login.execute(
    createUnitOfWork(),
    loginWorld.users,
    loginWorld.credentials,
    loginWorld.memberships,
    loginWorld.companies,
    loginWorld.sessions,
    loginWorld.hasher,
    loginWorld.tokens,
    createIdGenerator("session"),
    loginWorld.clock,
    { email: EMAIL, password: PASSWORD, companyId: "company-1", deviceLabel: "mobile" },
  );

  assertSessionView(login.session, { deviceLabel: "mobile" });
  assert.equal(typeof login.token, "string");
  const loginHash = await tokens.hash(login.token);
  assertRedactedView(login.session, [login.token, loginHash]);
  assert.equal(sessions.byId(login.session.id).tokenHash, loginHash);

  const refreshed = await Refresh.execute(
    loginWorld.sessions,
    loginWorld.users,
    loginWorld.tokens,
    loginWorld.clock,
    { token: login.token },
  );

  assertSessionView(refreshed.session, { deviceLabel: "mobile" });
  assert.equal(typeof refreshed.token, "string");
  const refreshedHash = await tokens.hash(refreshed.token);
  assertRedactedView(refreshed.session, [refreshed.token, refreshedHash]);
  assert.equal(sessions.byId(refreshed.session.id).tokenHash, refreshedHash);
});

test("invitation results expose redacted view DTOs without the token hash", async () => {
  const world = createInvitationWorld({ maxUsers: 5 });

  const invited = await world.invite({ roleIds: ["r-member", "r-accountant"] });
  assertNoForbiddenFields(invited.invitation);
  assert.equal(Object.hasOwn(invited.invitation, "tokenHash"), false);
  assert.deepEqual(Object.keys(invited.invitation).toSorted(), [
    "companyId",
    "email",
    "expiresAt",
    "id",
    "invitedByUserId",
    "roleIds",
    "status",
  ]);
  assert.equal(invited.invitation.id, "id-1");
  assert.equal(invited.invitation.companyId, "company-1");
  assert.equal(invited.invitation.email, "invited@example.com");
  assert.equal(invited.invitation.invitedByUserId, "user-owner");
  assert.deepEqual(invited.invitation.roleIds, ["r-member", "r-accountant"]);
  assert.equal(invited.invitation.status, "pending");
  const invitedHash = await world.tokens.hash(invited.token);
  assert.equal(
    JSON.stringify(invited.invitation).includes(invitedHash),
    false,
    "the invitation view must not leak the token hash",
  );
  assert.equal(world.invitations.byId("id-1").tokenHash, invitedHash);

  const resent = await world.resend({ invitationId: "id-1" });
  assert.equal(Object.hasOwn(resent.invitation, "tokenHash"), false);
  assert.equal(resent.invitation.invitedByUserId, "user-owner");
  assert.equal(resent.invitation.id, "id-2");
  assert.notEqual(resent.invitation.id, invited.invitation.id);
  assert.equal(
    JSON.stringify(resent.invitation).includes(await world.tokens.hash(resent.token)),
    false,
  );

  const revoked = await world.revoke({ invitationId: "id-2" });
  assert.equal(Object.hasOwn(revoked.invitation, "tokenHash"), false);
  assert.equal(revoked.invitation.status, "revoked");
  assert.equal(typeof revoked.invitation.revokedAt, "string");

  const acceptedWorld = createInvitationWorld({ maxUsers: 5 });
  await acceptedWorld.seedInvitation({ roleIds: ["r-member"] });
  const accepted = await acceptedWorld.accept();
  assert.equal(Object.hasOwn(accepted.invitation, "tokenHash"), false);
  assert.equal(accepted.invitation.status, "accepted");
  assert.equal(typeof accepted.invitation.acceptedAt, "string");
  assert.equal(
    JSON.stringify(accepted.invitation).includes(await acceptedWorld.tokens.hash("token-invited")),
    false,
  );
});

test("register keeps the raw verification token but never exposes the password hash", async () => {
  const hasher = createPasswordHasher();
  const tokens = createTokenGenerator();
  const users = createUserRepository([]);
  const credentials = createCredentialRepository();
  const challenges = {
    records: [],
    async insert(record) {
      this.records.push(record);
    },
    async findByTokenHash() {
      return null;
    },
    async consumeOnce() {
      return null;
    },
    async deleteByUserAndPurpose() {},
  };
  const result = await Register.execute(
    createUnitOfWork(),
    users,
    credentials,
    challenges,
    hasher,
    createIdGenerator("id"),
    tokens,
    createClock(NOW),
    { email: EMAIL, password: PASSWORD },
  );

  assert.equal(result.status, "registered");
  const stored = credentials.findByUserId(result.user.id);
  const storedHash = (await stored).passwordHash;
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes(PASSWORD));
  assert.ok(!serialized.includes(storedHash));
  assert.ok(!serialized.includes("passwordHash"));
});
