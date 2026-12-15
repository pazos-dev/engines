import assert from "node:assert/strict";
import test from "node:test";

import { DeleteUser, ReactivateUser, RoleId, SuspendUser } from "../../dist/index.js";
import { buildMembership, createMembershipRepository } from "./company-fakes.mjs";
import {
  buildUser,
  createClock,
  createSessionRepository,
  createUserRepository,
  createUserUnitOfWork,
} from "./fakes.mjs";

const NOW = new Date("2024-05-01T00:00:00.000Z");
const COMPANY = "company-1";
const OWNER_ROLE = "r-owner";

function ownerRoleReader() {
  return {
    async ownerRoleId() {
      return new RoleId(OWNER_ROLE);
    },
  };
}

function owner(id, userId) {
  return buildMembership({ id, companyId: COMPANY, userId, roleIds: [OWNER_ROLE] });
}

function setup(userIds) {
  const journal = [];
  const users = userIds.map((userId, index) =>
    buildUser({ id: userId, email: `owner${index}@example.com` }),
  );
  const memberships = userIds.map((userId, index) => owner(`m-${index + 1}`, userId));
  const world = {
    journal,
    clock: createClock(NOW),
    users: createUserRepository(users),
    memberships: createMembershipRepository(memberships, { journal }),
    sessions: createSessionRepository([], journal),
    owners: ownerRoleReader(),
    unitOfWork: createUserUnitOfWork({ journal }),
  };
  world.suspend = (userId) =>
    SuspendUser.execute(
      world.unitOfWork,
      world.users,
      world.memberships,
      world.owners,
      world.sessions,
      world.clock,
      { userId },
    );
  world.delete = (userId) =>
    DeleteUser.execute(
      world.unitOfWork,
      world.users,
      world.memberships,
      world.owners,
      world.sessions,
      world.clock,
      { userId },
    );
  world.reactivate = (userId) =>
    ReactivateUser.execute(world.unitOfWork, world.users, world.clock, { userId });
  return world;
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

test("suspending two owners in sequence refuses the second because the first user is no longer active", async () => {
  const world = setup(["user-1", "user-2"]);

  await world.suspend("user-1");
  await rejectsWith(world.suspend("user-2"), "LastActiveOwnerCannotBeSuspendedError");

  assert.equal(world.users.byId("user-2").status, "active");
  assert.ok(world.journal.indexOf("lock:company-1") < world.journal.indexOf("lock:user-2"));
});

test("deleting the only remaining active-user owner is refused after the other owner was deleted", async () => {
  const world = setup(["user-1", "user-2"]);

  await world.delete("user-1");
  await rejectsWith(world.delete("user-2"), "LastActiveOwnerCannotBeDeletedError");
  assert.equal(world.users.byId("user-2").status, "active");
});

test("suspending one of three owners is allowed while the other two remain active users", async () => {
  const world = setup(["user-1", "user-2", "user-3"]);

  await world.suspend("user-1");
  await world.suspend("user-2");
  await rejectsWith(world.suspend("user-3"), "LastActiveOwnerCannotBeSuspendedError");

  await world.reactivate("user-1");
  const third = await world.suspend("user-3");

  assert.equal(third.user.status, "suspended");
});

test("deleting a suspended owner that is not a usable owner does not count as losing the last owner", async () => {
  const world = setup(["user-1", "user-2"]);

  await world.suspend("user-1");
  const deleted = await world.delete("user-1");

  assert.equal(deleted.user.status, "deleted");
  assert.equal(world.users.byId("user-2").status, "active");
});
