import assert from "node:assert/strict";
import test from "node:test";

import { PermissionCatalog, RequestScope, SessionId } from "../../dist/index.js";
import {
  buildCompany,
  buildMembership,
  createCompanyRepository,
  createMembershipRepository,
} from "./company-fakes.mjs";
import {
  buildRole,
  createCompanyPermissionRepository,
  createRoleRepository,
} from "./authorization-fakes.mjs";
import { createEffectivePermissionReader } from "./effective-permission-fakes.mjs";
import {
  buildSession,
  buildUser,
  createClock,
  createSessionRepository,
  createTokenGenerator,
  createUserRepository,
} from "./fakes.mjs";

const ISSUED_AT = new Date("2024-05-01T00:00:00.000Z");
const RAW_TOKEN = "raw-token-of-the-session";
const COMPANY = "company-1";
const CATALOG = new PermissionCatalog([
  { key: "ledger.entry.read" },
  { key: "ledger.entry.write" },
]);

function membershipWithRoles(roleIds = ["r-member"]) {
  return buildMembership({
    id: "membership-1",
    companyId: COMPANY,
    userId: "user-1",
    roleIds,
  });
}

async function setup({
  rolePermissionKeys = ["ledger.entry.read"],
  effectivePermissionKeys = ["ledger.entry.read"],
  session,
  reader,
} = {}) {
  const tokens = createTokenGenerator();
  const storedSession =
    session ??
    buildSession({
      tokenHash: await tokens.hash(RAW_TOKEN),
      issuedAt: ISSUED_AT,
      expiresAt: new Date(ISSUED_AT.getTime() + 12 * 60 * 60 * 1000),
      absoluteExpiresAt: new Date(ISSUED_AT.getTime() + 7 * 24 * 60 * 60 * 1000),
    });
  const effectiveReader = reader ?? createEffectivePermissionReader();

  effectiveReader.put({
    membership: membershipWithRoles(),
    rolePermissionKeys,
    effectivePermissionKeys,
  });

  const world = {
    clock: createClock(ISSUED_AT),
    tokens,
    sessions: createSessionRepository([storedSession]),
    users: createUserRepository([buildUser()]),
    companies: createCompanyRepository([buildCompany({ id: COMPANY })]),
    memberships: createMembershipRepository(),
    roles: createRoleRepository(),
    companyPermissions: createCompanyPermissionRepository(),
    catalog: CATALOG,
    reader: effectiveReader,
  };

  world.scope = () =>
    RequestScope.create({
      sessions: world.sessions,
      users: world.users,
      companies: world.companies,
      catalog: world.catalog,
      tokens: world.tokens,
      clock: world.clock,
      effectivePermissions: world.reader,
    });

  world.legacyScope = () =>
    RequestScope.create({
      sessions: world.sessions,
      users: world.users,
      companies: world.companies,
      memberships: createMembershipRepository([membershipWithRoles()]),
      roles: createRoleRepository([
        buildRole({
          id: "r-member",
          companyId: COMPANY,
          permissionKeys: ["ledger.entry.read"],
        }),
      ]),
      companyPermissions: createCompanyPermissionRepository(),
      catalog: world.catalog,
      tokens: world.tokens,
      clock: world.clock,
    });

  return world;
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

test("two requests through one scope read the session, user, company and permissions once", async () => {
  const world = await setup();
  const hashed = world.tokens.calls.hash;
  const scope = world.scope();

  const first = await scope.companyContext({ token: RAW_TOKEN, companyId: COMPANY });
  const second = await scope.companyContext({ token: RAW_TOKEN, companyId: COMPANY });

  assert.equal(first, second);
  assert.equal(world.tokens.calls.hash, hashed + 1);
  assert.equal(world.sessions.calls.findByTokenHash, 1);
  assert.equal(world.users.calls.findById, 1);
  assert.equal(world.companies.calls.findById, 1);
  assert.equal(world.reader.calls.findByCompanyAndUser, 1);
});

test("company context and effective permissions share the same scope projection", async () => {
  const world = await setup();
  const scope = world.scope();

  await scope.companyContext({ token: RAW_TOKEN, companyId: COMPANY });
  const effective = await scope.effectivePermissions({ companyId: COMPANY, userId: "user-1" });

  assert.deepEqual(effective.permissions.keys(), ["ledger.entry.read"]);
  assert.equal(world.reader.calls.findByCompanyAndUser, 1);
});

test("effective permissions are memoized per company and user within a scope", async () => {
  const world = await setup();
  const scope = world.scope();

  await scope.effectivePermissions({ companyId: COMPANY, userId: "user-1" });
  await scope.effectivePermissions({ companyId: COMPANY, userId: "user-1" });
  await scope.effectivePermissions({ companyId: COMPANY, userId: "user-2" });

  assert.equal(world.reader.calls.findByCompanyAndUser, 2);
});

test("a new scope sees a revoked session immediately", async () => {
  const world = await setup();
  const scope = world.scope();

  await scope.companyContext({ token: RAW_TOKEN, companyId: COMPANY });
  const revoked = await world.sessions.revoke(
    new SessionId("session-1"),
    new Date(ISSUED_AT.getTime() + 1000),
  );

  assert.equal(revoked, true);

  const nextScope = world.scope();

  await rejectsWith(
    nextScope.companyContext({ token: RAW_TOKEN, companyId: COMPANY }),
    "RevokedSessionError",
  );
  assert.equal(world.sessions.calls.findByTokenHash, 2);
});

test("a new scope sees changed permissions immediately", async () => {
  const world = await setup();
  const before = await world.scope().companyContext({ token: RAW_TOKEN, companyId: COMPANY });

  assert.equal(before.permissions.has("ledger.entry.read"), true);
  assert.equal(before.permissions.has("ledger.entry.write"), false);

  world.reader.put({
    membership: membershipWithRoles(),
    rolePermissionKeys: ["ledger.entry.write"],
    effectivePermissionKeys: ["ledger.entry.write"],
  });

  const after = await world.scope().companyContext({ token: RAW_TOKEN, companyId: COMPANY });

  assert.equal(after.permissions.has("ledger.entry.read"), false);
  assert.equal(after.permissions.has("ledger.entry.write"), true);
  assert.equal(world.reader.calls.findByCompanyAndUser, 2);
});

test("the scope also memoizes callers that still use the per-port readers", async () => {
  const world = await setup();
  const hashed = world.tokens.calls.hash;
  const scope = world.legacyScope();

  const first = await scope.companyContext({ token: RAW_TOKEN, companyId: COMPANY });
  const second = await scope.companyContext({ token: RAW_TOKEN, companyId: COMPANY });

  assert.equal(first, second);
  assert.equal(world.tokens.calls.hash, hashed + 1);
  assert.equal(world.sessions.calls.findByTokenHash, 1);
  assert.equal(world.users.calls.findById, 1);
  assert.equal(world.companies.calls.findById, 1);
});
