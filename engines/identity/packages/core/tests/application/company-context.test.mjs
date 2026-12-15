import assert from "node:assert/strict";
import test from "node:test";

import { PermissionCatalog, ValidateCompanyContext } from "../../dist/index.js";
import {
  buildRole,
  createCompanyPermissionRepository,
  createRoleRepository,
} from "./authorization-fakes.mjs";
import {
  buildCompany,
  buildMembership,
  createCompanyRepository,
  createMembershipRepository,
} from "./company-fakes.mjs";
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
const OTHER_COMPANY = "company-2";
const CATALOG = new PermissionCatalog([
  { key: "ledger.entry.read" },
  { key: "ledger.entry.write" },
  { key: "identity.member.read" },
]);

async function setup({
  users = [buildUser()],
  companies = [buildCompany({ id: COMPANY })],
  memberships = [
    buildMembership({
      id: "membership-1",
      companyId: COMPANY,
      userId: "user-1",
      roleIds: ["r-member"],
    }),
  ],
  roles = [
    buildRole({ id: "r-member", companyId: COMPANY, permissionKeys: ["ledger.entry.read"] }),
  ],
  disabled = [],
  session,
  token = RAW_TOKEN,
  clock = createClock(ISSUED_AT),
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
  const world = {
    clock,
    tokens,
    sessions: createSessionRepository([storedSession]),
    users: createUserRepository(users),
    companies: createCompanyRepository(companies),
    memberships: createMembershipRepository(memberships),
    roles: createRoleRepository(roles),
    companyPermissions: createCompanyPermissionRepository(disabled),
    catalog: CATALOG,
  };

  world.validate = (input = {}) =>
    ValidateCompanyContext.execute(
      world.sessions,
      world.users,
      world.companies,
      world.memberships,
      world.roles,
      world.companyPermissions,
      world.catalog,
      world.tokens,
      world.clock,
      { token, companyId: COMPANY, ...input },
    );

  return world;
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof Error, `expected an Error, got ${typeof error}`);
    assert.equal(error.name, name);
    return true;
  });
}

test("validateCompanyContext returns the session, company, membership and effective permissions", async () => {
  const world = await setup();

  const result = await world.validate();

  assert.deepEqual(Object.keys(result).toSorted(), [
    "company",
    "membership",
    "permissions",
    "session",
  ]);
  assert.equal(result.session.companyId, COMPANY);
  assert.equal(Object.hasOwn(result.session, "tokenHash"), false);
  assert.equal(result.company.id.value, COMPANY);
  assert.equal(result.membership.id.value, "membership-1");
  assert.equal(result.permissions.has("ledger.entry.read"), true);
  assert.equal(result.permissions.has("identity.member.read"), false);
  assert.equal(result.permissions.companyId.value, COMPANY);
  assert.equal(result.permissions.userId.value, "user-1");
});

test("validateCompanyContext computes permissions only inside the requested company", async () => {
  const world = await setup({
    memberships: [
      buildMembership({
        id: "membership-1",
        companyId: COMPANY,
        userId: "user-1",
        roleIds: ["r-member"],
      }),
      buildMembership({
        id: "membership-other",
        companyId: OTHER_COMPANY,
        userId: "user-1",
        roleIds: ["r-wide"],
      }),
    ],
    roles: [
      buildRole({ id: "r-member", companyId: COMPANY, permissionKeys: ["ledger.entry.read"] }),
      buildRole({
        id: "r-wide",
        companyId: OTHER_COMPANY,
        permissionKeys: ["identity.member.read"],
      }),
    ],
  });

  const { permissions } = await world.validate();

  assert.equal(permissions.has("ledger.entry.read"), true);
  assert.equal(permissions.has("identity.member.read"), false);
  assert.equal(world.roles.lastQuery.findByIds.companyId, COMPANY);
});

test("validateCompanyContext removes permissions the company disabled", async () => {
  const world = await setup({
    roles: [
      buildRole({
        id: "r-member",
        companyId: COMPANY,
        permissionKeys: ["ledger.entry.read", "ledger.entry.write"],
      }),
    ],
    disabled: [{ companyId: COMPANY, permissionKey: "ledger.entry.write" }],
  });

  const { permissions } = await world.validate();

  assert.equal(permissions.has("ledger.entry.read"), true);
  assert.equal(permissions.has("ledger.entry.write"), false);
  assert.deepEqual(permissions.keys(), ["ledger.entry.read"]);
});

test("validateCompanyContext rejects a company id different from the session's active company", async () => {
  const world = await setup({
    companies: [
      buildCompany({ id: COMPANY }),
      buildCompany({ id: OTHER_COMPANY, name: "Other", slug: "other" }),
    ],
  });

  await rejectsWith(world.validate({ companyId: OTHER_COMPANY }), "SessionCompanyMismatchError");
  assert.equal(world.companies.calls.findById, 0);
  assert.equal(world.memberships.calls.findByCompanyAndUser, 0);
});

test("validateCompanyContext rejects a revoked session before reading user or company", async () => {
  const tokens = createTokenGenerator();
  const world = await setup({
    session: buildSession({
      tokenHash: await tokens.hash(RAW_TOKEN),
      revokedAt: new Date(ISSUED_AT.getTime() + 1000),
    }),
  });

  await rejectsWith(world.validate(), "RevokedSessionError");
  assert.equal(world.users.calls.findById, 0);
  assert.equal(world.companies.calls.findById, 0);
});

test("validateCompanyContext rejects a session past its window and past its absolute cap", async () => {
  const tokens = createTokenGenerator();
  const expiring = await setup({
    session: buildSession({
      tokenHash: await tokens.hash(RAW_TOKEN),
      issuedAt: ISSUED_AT,
      expiresAt: new Date(ISSUED_AT.getTime() + 60 * 1000),
      absoluteExpiresAt: new Date(ISSUED_AT.getTime() + 7 * 24 * 60 * 60 * 1000),
    }),
    clock: createClock(new Date(ISSUED_AT.getTime() + 60 * 1000)),
  });

  await rejectsWith(expiring.validate(), "ExpiredSessionError");
  assert.equal(expiring.companies.calls.findById, 0);

  const capped = await setup({
    session: buildSession({
      tokenHash: await tokens.hash(RAW_TOKEN),
      issuedAt: ISSUED_AT,
      expiresAt: new Date(ISSUED_AT.getTime() + 12 * 60 * 60 * 1000),
      absoluteExpiresAt: new Date(ISSUED_AT.getTime() + 60 * 1000),
    }),
    clock: createClock(new Date(ISSUED_AT.getTime() + 2 * 60 * 60 * 1000)),
  });

  await rejectsWith(capped.validate(), "ExpiredSessionError");
  assert.equal(capped.companies.calls.findById, 0);
});

test("validateCompanyContext rejects a token that matches no session and repeats no secret", async () => {
  const world = await setup();
  const raw = "a-token-nobody-issued";

  await assert.rejects(world.validate({ token: raw }), (error) => {
    assert.equal(error.name, "UnknownSessionError");
    assert.equal(error.message.includes(raw), false);
    return true;
  });
  assert.equal(world.users.calls.findById, 0);
  assert.equal(world.companies.calls.findById, 0);
});

test("validateCompanyContext rejects suspended, deleted or missing users", async () => {
  for (const users of [
    [buildUser({ status: "suspended" })],
    [buildUser({ status: "deleted" })],
    [],
  ]) {
    const world = await setup({ users });

    await rejectsWith(world.validate(), "InactiveUserError");
    assert.equal(world.companies.calls.findById, 0);
  }
});

test("validateCompanyContext rejects suspended, archived and missing companies", async () => {
  for (const companies of [
    [buildCompany({ id: COMPANY, status: "suspended" })],
    [buildCompany({ id: COMPANY, status: "archived" })],
    [],
  ]) {
    const world = await setup({ companies });

    await rejectsWith(world.validate(), "InactiveCompanyError");
    assert.equal(world.memberships.calls.findByCompanyAndUser, 0);
  }
});

test("validateCompanyContext rejects suspended, removed and missing memberships", async () => {
  for (const memberships of [
    [
      buildMembership({
        id: "membership-1",
        companyId: COMPANY,
        userId: "user-1",
        status: "suspended",
      }),
    ],
    [
      buildMembership({
        id: "membership-1",
        companyId: COMPANY,
        userId: "user-1",
        status: "removed",
      }),
    ],
    [],
  ]) {
    const world = await setup({ memberships });

    await rejectsWith(world.validate(), "InactiveMembershipError");
  }
});

test("validateCompanyContext validates the input shapes through the domain", async () => {
  const world = await setup();

  await rejectsWith(world.validate({ companyId: "" }), "InvalidCompanyIdError");
  await rejectsWith(world.validate({ token: "" }), "InvalidSessionTokenError");
  await rejectsWith(world.validate({ token: undefined }), "MissingSessionTokenError");
});

test("validateCompanyContext resolves permissions through the aggregate reader", async () => {
  const world = await setup();
  const reader = createEffectivePermissionReader();
  const membership = buildMembership({
    id: "membership-1",
    companyId: COMPANY,
    userId: "user-1",
    roleIds: ["r-member"],
  });

  reader.put({
    membership,
    rolePermissionKeys: ["ledger.entry.read"],
    effectivePermissionKeys: ["ledger.entry.read"],
  });

  const result = await ValidateCompanyContext.executeWithReader(
    world.sessions,
    world.users,
    world.companies,
    reader,
    world.catalog,
    world.tokens,
    world.clock,
    { token: RAW_TOKEN, companyId: COMPANY },
  );

  assert.equal(result.permissions.has("ledger.entry.read"), true);
  assert.equal(result.membership.id.value, "membership-1");
  assert.equal(reader.calls.findByCompanyAndUser, 1);
  assert.equal(world.memberships.calls.findByCompanyAndUser, 0);
  assert.equal(world.roles.calls.findByIds, 0);
  assert.equal(world.companyPermissions.calls.listDisabled, 0);
});
