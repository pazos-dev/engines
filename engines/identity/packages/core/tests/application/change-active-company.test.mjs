import assert from "node:assert/strict";
import test from "node:test";

import { ChangeActiveCompany } from "../../dist/index.js";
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
  createSessionRepository,
  createTokenGenerator,
  createUserRepository,
} from "./fakes.mjs";

const ISSUED_AT = new Date("2024-05-01T00:00:00.000Z");
const RAW_TOKEN = "raw-token-of-the-session";

async function setup({ memberships = [], session, users = [buildUser()], companies } = {}) {
  const tokens = createTokenGenerator();
  const journal = [];
  const world = {
    journal,
    clock: createClock(ISSUED_AT),
    tokens,
    sessions: createSessionRepository(
      [session ?? buildSession({ tokenHash: await tokens.hash(RAW_TOKEN) })],
      journal,
    ),
    users: createUserRepository(users),
    companies: createCompanyRepository(companies ?? [buildCompany({ id: "company-1" })], {
      journal,
    }),
    memberships: createMembershipRepository(memberships, { journal }),
    unitOfWork: createCompanyUnitOfWork({ journal }),
  };

  world.change = (input = {}) =>
    ChangeActiveCompany.execute(
      world.companies,
      world.memberships,
      world.sessions,
      world.users,
      world.unitOfWork,
      world.tokens,
      world.clock,
      { token: RAW_TOKEN, companyId: "company-2", ...input },
    );

  return world;
}

/** Una compania destino viva con una membresia de `user-1`, que es el caso que tiene que pasar. */
function target({ companyStatus, membershipStatus } = {}) {
  return {
    companies: [
      buildCompany({ id: "company-1" }),
      buildCompany({ id: "company-2", name: "Otra Compania", status: companyStatus }),
    ],
    memberships: [
      buildMembership({
        id: "membership-target",
        companyId: "company-2",
        userId: "user-1",
        status: membershipStatus,
        roleIds: [],
      }),
    ],
  };
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

test("changeActiveCompany moves the session to the target company", async () => {
  const world = await setup(target());

  const result = await world.change();

  assert.equal(result.session.id, "session-1");
  assert.equal(result.session.companyId, "company-2");
  assert.equal(Object.hasOwn(result.session, "tokenHash"), false);
  assert.deepEqual(Object.keys(result), ["session"]);
});

test("changeActiveCompany keeps the id, the token and the deadlines of the same session", async () => {
  const world = await setup(target());

  world.clock.advance(60 * 60 * 1000);
  const before = world.sessions.byId("session-1");
  const { session: moved } = await world.change();

  // S2 mueve la compania activa, no abre otra sesion: mismo id, mismo secreto y los mismos plazos.
  assert.equal(moved.id, before.id.value);
  assert.equal(Object.hasOwn(moved, "tokenHash"), false);
  assert.equal(world.sessions.byId("session-1").tokenHash, before.tokenHash);
  assert.equal(moved.userId, before.userId.value);
  assert.equal(moved.issuedAt, before.issuedAt.toISOString());
  assert.equal(moved.expiresAt, before.expiresAt.toISOString());
  assert.equal(moved.absoluteExpiresAt, before.absoluteExpiresAt.toISOString());
  assert.equal(moved.companyId, "company-2");
});

test("changeActiveCompany preserves deviceLabel on the returned session and the stored row", async () => {
  const world = await setup(target());
  const tokens = world.tokens;
  const labelled = buildSession({
    tokenHash: await tokens.hash(RAW_TOKEN),
    deviceLabel: "mobile",
  });
  world.sessions = createSessionRepository([labelled]);

  const { session: moved } = await world.change();

  assert.equal(moved.deviceLabel, "mobile");
  assert.equal(world.sessions.byId("session-1").deviceLabel, "mobile");
});

test("changeActiveCompany persists the moved session and does not issue a new token", async () => {
  const world = await setup(target());

  await world.change();

  assert.equal(world.sessions.calls.moveCompany, 1);
  assert.equal(world.sessions.size(), 1);
  assert.equal(world.sessions.byId("session-1").companyId.value, "company-2");
  assert.equal(world.tokens.calls.issue, 0);
});

test("changeActiveCompany refuses a suspended membership", async () => {
  const world = await setup(target({ membershipStatus: "suspended" }));

  await rejectsWith(world.change(), "ActiveCompanyNotAvailableError");
  assert.equal(world.sessions.calls.moveCompany, 0);
  assert.equal(world.sessions.byId("session-1").companyId.value, "company-1");
});

test("changeActiveCompany refuses a removed membership", async () => {
  const world = await setup(target({ membershipStatus: "removed" }));

  await rejectsWith(world.change(), "ActiveCompanyNotAvailableError");
  assert.equal(world.sessions.calls.moveCompany, 0);
});

test("changeActiveCompany refuses a company the user has no membership in", async () => {
  const world = await setup({ companies: [buildCompany({ id: "company-1" })] });

  await rejectsWith(world.change(), "ActiveCompanyNotAvailableError");
  assert.equal(world.sessions.calls.moveCompany, 0);
});

test("changeActiveCompany refuses an archived company even with an active membership", async () => {
  const world = await setup(target({ companyStatus: "archived" }));

  await rejectsWith(world.change(), "ActiveCompanyNotAvailableError");
  assert.equal(world.sessions.calls.moveCompany, 0);
});

test("changeActiveCompany answers the same error for every unavailable company", async () => {
  // Una membresia suspendida, una dada de baja, una que no existe y una compania archivada
  // responden el mismo nombre y el mismo mensaje: distinguirlas le contaria a quien prueba
  // identificadores que companias existen y en cual estuvo (L21).
  const cases = [
    await setup(target({ membershipStatus: "suspended" })),
    await setup(target({ membershipStatus: "removed" })),
    await setup({ companies: [buildCompany({ id: "company-1" })] }),
    await setup(target({ companyStatus: "archived" })),
  ];
  const answers = [];

  for (const world of cases) {
    await assert.rejects(world.change(), (error) => {
      answers.push(`${error.name}: ${error.message}`);
      return error.name === "ActiveCompanyNotAvailableError";
    });
  }

  assert.equal(new Set(answers).size, 1);
});

test("changeActiveCompany validates the session before reading any company", async () => {
  const world = await setup(target());

  await rejectsWith(world.change({ token: "not-a-known-token" }), "UnknownSessionError");
  assert.equal(world.companies.calls.findById, 0);
  assert.equal(world.memberships.calls.findByCompanyAndUser, 0);
});

test("changeActiveCompany refuses a session whose user is no longer active", async () => {
  const world = await setup({
    ...target(),
    users: [buildUser({ status: "suspended" })],
  });

  await rejectsWith(world.change(), "InactiveUserError");
  assert.equal(world.sessions.calls.moveCompany, 0);
});

test("changeActiveCompany refuses a company id that is present but invalid", async () => {
  const world = await setup(target());

  await rejectsWith(world.change({ companyId: "" }), "InvalidCompanyIdError");
  assert.equal(world.sessions.calls.moveCompany, 0);
});

test("changeActiveCompany revalidates membership and company inside the destination lock", async () => {
  const world = await setup(target());

  await world.change();

  assert.equal(world.unitOfWork.calls.runLocked, 1);
  assert.deepEqual(world.unitOfWork.locks, ["company-2"]);
  assert.deepEqual(world.journal, [
    "lock:company-2",
    "company.findById",
    "membership.findByCompanyAndUser",
    "moveCompany",
    "unlock:company-2",
  ]);
});

test("changeActiveCompany refuses a destination suspended while waiting for the lock", async () => {
  const world = await setup(target());
  const original = world.companies.findById;

  world.companies = {
    ...world.companies,
    async findById(companyId) {
      const found = await original(companyId);
      return found === null ? null : found.suspend();
    },
  };

  await rejectsWith(world.change(), "ActiveCompanyNotAvailableError");
  assert.equal(world.sessions.calls.moveCompany, 0);
  assert.equal(world.sessions.byId("session-1").companyId.value, "company-1");
});

test("changeActiveCompany refuses a membership suspended while waiting for the lock", async () => {
  const world = await setup(target());
  const original = world.memberships.findByCompanyAndUser;

  world.memberships = {
    ...world.memberships,
    async findByCompanyAndUser(companyId, userId) {
      const found = await original(companyId, userId);
      return found === null ? null : found.suspend();
    },
  };

  await rejectsWith(world.change(), "ActiveCompanyNotAvailableError");
  assert.equal(world.sessions.calls.moveCompany, 0);
});
