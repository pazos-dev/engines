import assert from "node:assert/strict";
import test from "node:test";

import { ApplicationError, DEFAULT_SESSION_POLICY, ListSessions, Login } from "../../dist/index.js";
import { buildCompany, createCompanyRepository } from "./company-fakes.mjs";
import {
  buildCredential,
  buildMembership,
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

const NOW = new Date("2024-05-01T00:00:00.000Z");
const PASSWORD = "correct horse";
const EMAIL = "ana@example.com";

function setup() {
  const hasher = createPasswordHasher();

  return {
    clock: createClock(NOW),
    hasher,
    ids: createIdGenerator("session"),
    tokens: createTokenGenerator(),
    unitOfWork: createUnitOfWork(),
    users: createUserRepository([buildUser({ email: EMAIL, emailVerifiedAt: NOW })]),
    credentials: createCredentialRepository([
      buildCredential({ passwordHash: hasher.encode(PASSWORD) }),
    ]),
    memberships: createMembershipReader([buildMembership()]),
    companies: createCompanyRepository([buildCompany({ id: "company-1" })]),
    sessions: createSessionRepository([]),
  };
}

function login(world, input = {}, sessionPolicy = undefined) {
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
    { email: EMAIL, password: PASSWORD, companyId: "company-1", ...input },
    undefined,
    undefined,
    sessionPolicy,
  );
}

function list(world) {
  return ListSessions.execute(world.sessions, world.clock, { userId: "user-1" });
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof ApplicationError, `expected an ApplicationError, got ${error.name}`);
    assert.equal(error.name, name);
    return true;
  });
}

async function rejectsNamed(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof Error, `expected an Error, got ${typeof error}`);
    assert.equal(error.name, name);
    return true;
  });
}

test("the default session policy is one live session that keeps today's revoke-oldest behaviour", async () => {
  assert.deepEqual(
    { ...DEFAULT_SESSION_POLICY },
    { maxActiveSessionsPerUser: 1, onLimit: "revoke-oldest" },
  );
  assert.ok(Object.isFrozen(DEFAULT_SESSION_POLICY));

  const world = setup();
  const first = await login(world, { deviceLabel: "phone" });

  world.clock.advance(1000);
  const second = await login(world, { deviceLabel: "laptop" });

  assert.equal(
    world.sessions.byId(first.session.id.value).revokedAt.getTime(),
    NOW.getTime() + 1000,
  );
  assert.deepEqual(
    (await list(world)).sessions.map((session) => session.id.value),
    [second.session.id.value],
  );
  assert.deepEqual(
    second.events.map((event) => event.sessionId),
    [first.session.id.value],
  );
});

test("a policy of two keeps both live sessions with independent tokens", async () => {
  const policy = { maxActiveSessionsPerUser: 2, onLimit: "revoke-oldest" };
  const world = setup();

  const first = await login(world, { deviceLabel: "phone" }, policy);
  world.clock.advance(1000);
  const second = await login(world, { deviceLabel: "laptop" }, policy);

  assert.notEqual(first.session.id.value, second.session.id.value);
  assert.notEqual(first.token, second.token);
  assert.notEqual(first.session.tokenHash, second.session.tokenHash);
  assert.equal(world.sessions.byId(first.session.id.value).revokedAt, undefined);
  assert.equal(world.sessions.byId(second.session.id.value).revokedAt, undefined);
  assert.deepEqual(second.events, []);
  assert.deepEqual(
    (await list(world)).sessions.map((session) => session.id.value),
    [second.session.id.value, first.session.id.value],
  );
});

test("a policy of three keeps all three live sessions", async () => {
  const policy = { maxActiveSessionsPerUser: 3, onLimit: "revoke-oldest" };
  const world = setup();
  const issued = [];

  for (let attempt = 0; attempt < 3; attempt += 1) {
    issued.push((await login(world, {}, policy)).session.id.value);
    world.clock.advance(1000);
  }

  assert.deepEqual(
    (await list(world)).sessions.map((session) => session.id.value),
    issued.toReversed(),
  );
});

test("revoke-oldest evicts the oldest live session when the cap is reached", async () => {
  const policy = { maxActiveSessionsPerUser: 2, onLimit: "revoke-oldest" };
  const world = setup();

  const oldest = await login(world, {}, policy);
  world.clock.advance(1000);
  const middle = await login(world, {}, policy);
  world.clock.advance(1000);
  const newest = await login(world, {}, policy);

  assert.equal(
    world.sessions.byId(oldest.session.id.value).revokedAt.getTime(),
    NOW.getTime() + 2000,
  );
  assert.equal(world.sessions.byId(middle.session.id.value).revokedAt, undefined);
  assert.equal(world.sessions.byId(newest.session.id.value).revokedAt, undefined);
  assert.deepEqual(
    (await list(world)).sessions.map((session) => session.id.value),
    [newest.session.id.value, middle.session.id.value],
  );
  assert.deepEqual(
    newest.events.map((event) => event.sessionId),
    [oldest.session.id.value],
  );
});

test("the reject policy throws the named error without writing a new session", async () => {
  const policy = { maxActiveSessionsPerUser: 1, onLimit: "reject" };
  const world = setup();
  const first = await login(world, {}, policy);

  world.clock.advance(1000);
  const writesBefore = {
    insert: world.sessions.calls.insert,
    revoke: world.sessions.calls.revoke,
    save: world.credentials.calls.save,
    resetLockout: world.credentials.calls.resetLockout,
    issue: world.tokens.calls.issue,
  };

  await rejectsWith(login(world, {}, policy), "SessionLimitReachedError");

  assert.equal(world.sessions.calls.insert, writesBefore.insert);
  assert.equal(world.sessions.calls.revoke, writesBefore.revoke);
  assert.equal(world.credentials.calls.save, writesBefore.save);
  assert.equal(world.credentials.calls.resetLockout, writesBefore.resetLockout);
  assert.equal(world.tokens.calls.issue, writesBefore.issue);
  assert.equal(world.sessions.size(), 1);
  assert.equal(world.sessions.byId(first.session.id.value).revokedAt, undefined);
});

test("expired sessions do not count against the limit", async () => {
  const policy = { maxActiveSessionsPerUser: 1, onLimit: "reject" };
  const world = setup();
  const expired = buildSession({
    id: "session-expired",
    issuedAt: new Date(NOW.getTime() - 24 * 60 * 60 * 1000),
    tokenHash: await world.tokens.hash("expired"),
  });
  world.sessions = createSessionRepository([expired]);

  const { session } = await login(world, {}, policy);

  assert.deepEqual(world.sessions.closed, ["session-expired"]);
  assert.equal(world.sessions.calls.revoke, 0);
  assert.equal(world.sessions.size(), 2);
  assert.deepEqual(
    (await list(world)).sessions.map((live) => live.id.value),
    [session.id.value],
  );
});

test("lowering the policy evicts enough old sessions on the next login", async () => {
  const high = { maxActiveSessionsPerUser: 3, onLimit: "revoke-oldest" };
  const low = { maxActiveSessionsPerUser: 2, onLimit: "revoke-oldest" };
  const world = setup();

  const oldest = await login(world, {}, high);
  world.clock.advance(1000);
  const middle = await login(world, {}, high);
  world.clock.advance(1000);
  const kept = await login(world, {}, high);
  world.clock.advance(1000);
  const newest = await login(world, {}, low);

  assert.equal(
    world.sessions.byId(oldest.session.id.value).revokedAt.getTime(),
    NOW.getTime() + 3000,
  );
  assert.equal(
    world.sessions.byId(middle.session.id.value).revokedAt.getTime(),
    NOW.getTime() + 3000,
  );
  assert.equal(world.sessions.byId(kept.session.id.value).revokedAt, undefined);
  assert.deepEqual(
    (await list(world)).sessions.map((session) => session.id.value),
    [newest.session.id.value, kept.session.id.value],
  );
  assert.deepEqual(
    newest.events.map((event) => event.sessionId),
    [oldest.session.id.value, middle.session.id.value],
  );
});

test("an invalid session policy is rejected by name before asking a port", async () => {
  for (const policy of [
    null,
    false,
    {},
    { maxActiveSessionsPerUser: 0, onLimit: "revoke-oldest" },
    { maxActiveSessionsPerUser: -1, onLimit: "revoke-oldest" },
    { maxActiveSessionsPerUser: 1.5, onLimit: "revoke-oldest" },
    { maxActiveSessionsPerUser: "2", onLimit: "revoke-oldest" },
    { maxActiveSessionsPerUser: 1, onLimit: "keep" },
    { maxActiveSessionsPerUser: 1 },
    { onLimit: "reject" },
  ]) {
    const world = setup();

    await rejectsNamed(login(world, {}, policy), "InvalidSessionPolicyError");

    assert.equal(world.users.calls.findByEmail, 0);
    assert.equal(world.hasher.calls.verify, 0);
  }
});

test("the device label is stored on the session and returned by listSessions", async () => {
  const policy = { maxActiveSessionsPerUser: 2, onLimit: "revoke-oldest" };
  const world = setup();

  const first = await login(world, { deviceLabel: "  mobile  " }, policy);
  world.clock.advance(1000);
  const second = await login(world, { deviceLabel: "pc" }, policy);

  assert.equal(first.session.deviceLabel, "mobile");
  assert.equal(second.session.deviceLabel, "pc");
  assert.equal(world.sessions.byId(first.session.id.value).deviceLabel, "mobile");
  assert.deepEqual(
    (await list(world)).sessions.map((session) => [session.id.value, session.deviceLabel]),
    [
      [second.session.id.value, "pc"],
      [first.session.id.value, "mobile"],
    ],
  );
});

test("an invalid device label is rejected by name and stores no session", async () => {
  for (const deviceLabel of ["", "   ", 42, "x".repeat(101), null]) {
    const world = setup();

    await rejectsNamed(login(world, { deviceLabel }), "InvalidSessionDeviceLabelError");

    assert.equal(world.sessions.calls.insert, 0);
    assert.equal(world.sessions.size(), 0);
  }
});
