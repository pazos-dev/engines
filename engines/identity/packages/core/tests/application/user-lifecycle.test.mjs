import assert from "node:assert/strict";
import test from "node:test";

import { DeleteUser, ReactivateUser, RoleId, SuspendUser } from "../../dist/index.js";
import { buildMembership, createMembershipRepository } from "./company-fakes.mjs";
import { assertFrozenEvents, eventTypes } from "./event-assertions.mjs";
import {
  buildSession,
  buildUser,
  createClock,
  createSessionRepository,
  createTokenGenerator,
  createUserRepository,
  createUserUnitOfWork,
} from "./fakes.mjs";

const NOW = new Date("2024-05-01T00:00:00.000Z");
const COMPANY = "company-1";
const OTHER_COMPANY = "company-2";
const OWNER_ROLE = "r-owner";
const MEMBER_ROLE = "r-member";

function ownerRoleReader(map) {
  const calls = [];

  return {
    calls,
    async ownerRoleId(companyId) {
      calls.push(companyId.value);
      const value = map[companyId.value];

      if (value === undefined) {
        throw new Error(`no owner role configured for ${companyId.value}`);
      }

      return new RoleId(value);
    },
  };
}

function setup({
  users = [buildUser({ id: "user-1", email: "ana@example.com" })],
  memberships = [],
  sessions = [],
  ownerRoles = { [COMPANY]: OWNER_ROLE, [OTHER_COMPANY]: OWNER_ROLE },
} = {}) {
  const journal = [];
  const seededUsers = [...users];

  for (const membership of memberships) {
    if (!seededUsers.some((user) => user.id.value === membership.userId.value)) {
      seededUsers.push(
        buildUser({
          id: membership.userId.value,
          email: `${membership.userId.value}@example.com`,
        }),
      );
    }
  }

  const world = {
    journal,
    clock: createClock(NOW),
    users: createUserRepository(seededUsers),
    memberships: createMembershipRepository(memberships, { journal }),
    sessions: createSessionRepository(sessions, journal),
    owners: ownerRoleReader(ownerRoles),
    unitOfWork: createUserUnitOfWork({ journal }),
  };

  world.suspend = (userId = "user-1") =>
    SuspendUser.execute(
      world.unitOfWork,
      world.users,
      world.memberships,
      world.owners,
      world.sessions,
      world.clock,
      { userId },
    );

  world.reactivate = (userId = "user-1") =>
    ReactivateUser.execute(world.unitOfWork, world.users, world.clock, { userId });

  world.delete = (userId = "user-1") =>
    DeleteUser.execute(
      world.unitOfWork,
      world.users,
      world.memberships,
      world.owners,
      world.sessions,
      world.clock,
      { userId },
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

function anOwner(id, userId, companyId = COMPANY, status) {
  return buildMembership({
    id,
    companyId,
    userId,
    roleIds: [OWNER_ROLE],
    status,
  });
}

function aMember(id, userId, companyId = COMPANY, status) {
  return buildMembership({
    id,
    companyId,
    userId,
    roleIds: [MEMBER_ROLE],
    status,
  });
}

async function setupSessions(entries) {
  const tokens = createTokenGenerator();
  const sessions = [];

  for (const [index, entry] of entries.entries()) {
    sessions.push(
      buildSession({
        id: entry.id,
        userId: entry.userId,
        companyId: entry.companyId,
        tokenHash: await tokens.hash(`token-${index}-${entry.id}`),
      }),
    );
  }

  return sessions;
}

test("suspendUser suspends the user under the user lock and revokes every session of the user", async () => {
  const sessions = await setupSessions([
    { id: "session-a", userId: "user-1", companyId: COMPANY },
    { id: "session-b", userId: "user-1", companyId: OTHER_COMPANY },
    { id: "session-other", userId: "user-2", companyId: COMPANY },
  ]);
  const world = setup({
    memberships: [aMember("m-1", "user-1"), anOwner("m-2", "user-2")],
    sessions,
  });

  const result = await world.suspend();

  assert.deepEqual(Object.keys(result), ["user", "revokedSessions", "events"]);
  assert.equal(result.user.status, "suspended");
  assert.equal(world.users.byId("user-1").status, "suspended");
  assert.equal(result.revokedSessions, 2);
  assert.equal(world.sessions.byId("session-a").revokedAt.toISOString(), NOW.toISOString());
  assert.equal(world.sessions.byId("session-b").revokedAt.toISOString(), NOW.toISOString());
  assert.equal(world.sessions.byId("session-other").revokedAt, undefined);
  assert.deepEqual(world.unitOfWork.locks, ["user-1"]);
  assert.equal(world.unitOfWork.calls.runLocked, 1);
  assert.ok(world.journal.includes("lock:user-1"));
  assert.ok(world.journal.indexOf("lock:user-1") < world.journal.indexOf("revoke"));
  assert.equal(world.journal.at(-1), "unlock:user-1");
  assert.deepEqual(eventTypes(result.events), ["SessionRevoked", "SessionRevoked"]);
  assertFrozenEvents(result.events);
});

test("suspendUser refuses the last active owner of any company with a named error", async () => {
  const sessions = await setupSessions([{ id: "session-a", userId: "user-1", companyId: COMPANY }]);
  const world = setup({
    memberships: [
      anOwner("m-1", "user-1"),
      buildMembership({ id: "m-2", userId: "user-2", roleIds: [MEMBER_ROLE] }),
    ],
    sessions,
  });

  await rejectsWith(world.suspend(), "LastActiveOwnerCannotBeSuspendedError");
  assert.equal(world.users.byId("user-1").status, "active");
  assert.equal(world.users.calls.update, 0);
  assert.equal(world.sessions.byId("session-a").revokedAt, undefined);
  assert.equal(world.sessions.calls.revoke, 0);
});

test("suspendUser allows an owner when another active owner remains in the company", async () => {
  const world = setup({
    memberships: [anOwner("m-1", "user-1"), anOwner("m-2", "user-2")],
  });

  const result = await world.suspend();

  assert.equal(result.user.status, "suspended");
  assert.equal(result.revokedSessions, 0);
});

test("suspendUser rejects the last active owner when the other owner membership is suspended", async () => {
  const world = setup({
    memberships: [anOwner("m-1", "user-1"), anOwner("m-2", "user-2", COMPANY, "suspended")],
  });

  await rejectsWith(world.suspend(), "LastActiveOwnerCannotBeSuspendedError");
});

test("suspendUser checks every company the user owns, not only the first", async () => {
  const world = setup({
    memberships: [
      anOwner("m-1", "user-1", COMPANY),
      anOwner("m-2", "user-2", COMPANY),
      anOwner("m-3", "user-1", OTHER_COMPANY),
    ],
  });

  await rejectsWith(world.suspend(), "LastActiveOwnerCannotBeSuspendedError");
  assert.equal(world.users.calls.update, 0);
});

test("suspendUser allows a user whose suspended owner membership does not govern any company", async () => {
  const world = setup({
    memberships: [
      anOwner("m-1", "user-1", COMPANY, "suspended"),
      aMember("m-2", "user-2", COMPANY),
    ],
  });

  const result = await world.suspend();

  assert.equal(result.user.status, "suspended");
});

test("deleteUser anonymizes the email, keeps membership history and revokes sessions", async () => {
  const sessions = await setupSessions([
    { id: "session-a", userId: "user-1", companyId: COMPANY },
    { id: "session-other", userId: "user-2", companyId: COMPANY },
  ]);
  const memberships = [anOwner("m-1", "user-2"), aMember("m-2", "user-1")];
  const world = setup({ memberships, sessions });

  const result = await world.delete();

  assert.deepEqual(Object.keys(result), ["user", "revokedSessions", "events"]);
  assert.equal(result.user.status, "deleted");
  assert.equal(result.user.email.value, "deleted-user-1@users.invalid");
  assert.equal(result.user.isEmailVerified, false);
  assert.equal(world.users.byId("user-1").email.value, "deleted-user-1@users.invalid");
  assert.equal(world.users.byEmail("ana@example.com"), null);
  assert.equal(world.memberships.calls.update, 0);
  assert.equal(world.memberships.all().length, 2);
  assert.equal(result.revokedSessions, 1);
  assert.equal(world.sessions.byId("session-a").revokedAt.toISOString(), NOW.toISOString());
  assert.equal(world.sessions.byId("session-other").revokedAt, undefined);
  assert.deepEqual(world.unitOfWork.locks, ["user-1"]);
  assert.deepEqual(eventTypes(result.events), ["SessionRevoked"]);
});

test("deleteUser refuses the last active owner and writes nothing", async () => {
  const sessions = await setupSessions([{ id: "session-a", userId: "user-1", companyId: COMPANY }]);
  const world = setup({
    memberships: [anOwner("m-1", "user-1"), aMember("m-2", "user-2")],
    sessions,
  });

  await rejectsWith(world.delete(), "LastActiveOwnerCannotBeDeletedError");
  assert.equal(world.users.byId("user-1").status, "active");
  assert.equal(world.users.byId("user-1").email.value, "ana@example.com");
  assert.equal(world.sessions.byId("session-a").revokedAt, undefined);
});

test("deleteUser allows an owner when another active owner remains", async () => {
  const world = setup({
    memberships: [anOwner("m-1", "user-1"), anOwner("m-2", "user-2")],
  });

  const result = await world.delete();

  assert.equal(result.user.status, "deleted");
});

test("deleteUser can delete a suspended user when ownership allows it", async () => {
  const world = setup({
    users: [buildUser({ id: "user-1", email: "ana@example.com", status: "suspended" })],
    memberships: [aMember("m-1", "user-1")],
  });

  const result = await world.delete();

  assert.equal(result.user.status, "deleted");
});

test("deleteUser refuses a user that is already deleted and revokes nothing", async () => {
  const world = setup({
    users: [buildUser({ id: "user-1", email: "deleted@users.invalid", status: "deleted" })],
  });

  await rejectsWith(world.delete(), "UserTransitionError");
  assert.equal(world.users.calls.update, 0);
  assert.equal(world.sessions.calls.revoke, 0);
});

test("reactivateUser reactivates a suspended user under the lock and does not touch sessions", async () => {
  const sessions = await setupSessions([{ id: "session-a", userId: "user-1", companyId: COMPANY }]);
  const world = setup({
    users: [buildUser({ id: "user-1", email: "ana@example.com", status: "suspended" })],
    sessions,
  });

  const result = await world.reactivate();

  assert.deepEqual(Object.keys(result), ["user", "events"]);
  assert.equal(result.user.status, "active");
  assert.equal(world.users.byId("user-1").status, "active");
  assert.equal(world.sessions.byId("session-a").revokedAt, undefined);
  assert.deepEqual(world.unitOfWork.locks, ["user-1"]);
  assert.deepEqual(result.events, []);
});

test("reactivateUser refuses a deleted user and an already active user", async () => {
  const deleted = setup({
    users: [buildUser({ id: "user-1", email: "deleted@users.invalid", status: "deleted" })],
  });
  const active = setup();

  await rejectsWith(deleted.reactivate(), "UserTransitionError");
  await rejectsWith(active.reactivate(), "UserTransitionError");
  assert.equal(deleted.users.calls.update, 0);
  assert.equal(active.users.calls.update, 0);
});

test("user lifecycle use cases refuse a missing user with a named error", async () => {
  const world = setup({ users: [] });

  for (const action of [world.suspend, world.reactivate, world.delete]) {
    await rejectsWith(action(), "UserNotFoundError");
  }

  assert.equal(world.users.calls.update, 0);
  assert.equal(world.sessions.calls.revoke, 0);
});

test("user lifecycle use cases validate the user id through the domain before locking", async () => {
  const world = setup();

  for (const userId of [undefined, null, "", "   "]) {
    const calls = [
      () =>
        SuspendUser.execute(
          world.unitOfWork,
          world.users,
          world.memberships,
          world.owners,
          world.sessions,
          world.clock,
          { userId },
        ),
      () => ReactivateUser.execute(world.unitOfWork, world.users, world.clock, { userId }),
      () =>
        DeleteUser.execute(
          world.unitOfWork,
          world.users,
          world.memberships,
          world.owners,
          world.sessions,
          world.clock,
          { userId },
        ),
    ];

    for (const action of calls) {
      await assert.rejects(action(), (error) => {
        assert.equal(error.name, "InvalidUserIdError");
        return true;
      });
    }
  }

  assert.equal(world.unitOfWork.calls.runLocked, 0);
});
