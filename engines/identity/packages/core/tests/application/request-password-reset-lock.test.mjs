import assert from "node:assert/strict";
import test from "node:test";

import { RequestPasswordReset } from "../../dist/index.js";
import { createIdentityChallengeRepository } from "./challenge-fakes.mjs";
import {
  buildUser,
  createClock,
  createTokenGenerator,
  createUserRepository,
  createUserUnitOfWork,
} from "./fakes.mjs";

const NOW = new Date("2024-05-01T00:00:00.000Z");

test("requestPasswordReset deletes and inserts the challenge inside the locked user unit of work", async () => {
  const journal = [];
  const challenges = createIdentityChallengeRepository();
  const originalDelete = challenges.deleteByUserAndPurpose;
  const originalInsert = challenges.insert;

  challenges.deleteByUserAndPurpose = async (userId, purpose) => {
    journal.push("delete");
    return originalDelete(userId, purpose);
  };
  challenges.insert = async (record) => {
    journal.push("insert");
    return originalInsert(record);
  };
  const users = createUserRepository([buildUser()]);
  const world = {
    journal,
    clock: createClock(NOW),
    tokens: createTokenGenerator(),
    users,
    challenges,
    unitOfWork: createUserUnitOfWork({ journal }),
  };

  const result = await RequestPasswordReset.execute(
    world.unitOfWork,
    world.users,
    world.challenges,
    world.tokens,
    world.clock,
    { email: "ana@example.com" },
  );

  assert.equal(typeof result.token, "string");
  assert.equal(world.unitOfWork.locks.length, 1);
  assert.equal(world.unitOfWork.locks[0], "user-1");
  assert.deepEqual(journal, ["lock:user-1", "delete", "insert", "unlock:user-1"]);
});

test("requestPasswordReset refuses to store a challenge when the user became inactive under the lock", async () => {
  const journal = [];
  let reads = 0;
  const users = createUserRepository([buildUser()]);
  const base = users.findByEmail;
  const originalFindByEmail = base.bind(users);
  const world = {
    journal,
    clock: createClock(NOW),
    tokens: createTokenGenerator(),
    users: {
      ...users,
      async findByEmail(email) {
        reads += 1;
        return originalFindByEmail(email);
      },
      async findById(userId) {
        const found = await users.findById(userId);
        return found === null ? null : buildUser({ status: "suspended" });
      },
    },
    challenges: createIdentityChallengeRepository(),
    unitOfWork: createUserUnitOfWork({ journal }),
  };

  const result = await RequestPasswordReset.execute(
    world.unitOfWork,
    world.users,
    world.challenges,
    world.tokens,
    world.clock,
    { email: "ana@example.com" },
  );

  assert.equal(result.token, null);
  assert.equal(world.challenges.calls.insert, 0);
  assert.equal(reads, 1);
});
