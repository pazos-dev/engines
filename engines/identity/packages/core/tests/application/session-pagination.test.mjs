import assert from "node:assert/strict";
import test from "node:test";

import {
  ApplicationError,
  DEFAULT_SESSION_PAGE_LIMIT,
  ListSessions,
  MAX_SESSION_PAGE_LIMIT,
} from "../../dist/index.js";
import {
  buildSession,
  createClock,
  createSessionRepository,
  createTokenGenerator,
} from "./fakes.mjs";

const NOW = new Date("2024-05-01T12:00:00.000Z");

async function worldOf(count) {
  const tokens = createTokenGenerator();
  const sessions = [];

  for (let index = 0; index < count; index += 1) {
    sessions.push(
      buildSession({
        id: `session-${String(index + 1).padStart(2, "0")}`,
        userId: "user-1",
        issuedAt: new Date(NOW.getTime() - (count - index) * 1000),
        expiresAt: new Date(NOW.getTime() + 60 * 60 * 1000),
        absoluteExpiresAt: new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
        tokenHash: await tokens.hash(`token-${index}`),
      }),
    );
  }

  return {
    clock: createClock(NOW),
    sessions: createSessionRepository(sessions),
  };
}

function list(world, input = {}) {
  return ListSessions.execute(world.sessions, world.clock, { userId: "user-1", ...input });
}

async function rejectsNamed(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof ApplicationError, `expected an ApplicationError, got ${error.name}`);
    assert.equal(error.name, name);
    return true;
  });
}

test("the exposed session listing defaults to a bounded page of newest sessions", async () => {
  assert.ok(DEFAULT_SESSION_PAGE_LIMIT > 0);
  assert.ok(MAX_SESSION_PAGE_LIMIT >= DEFAULT_SESSION_PAGE_LIMIT);

  const world = await worldOf(DEFAULT_SESSION_PAGE_LIMIT + 5);
  const result = await list(world);

  assert.equal(result.sessions.length, DEFAULT_SESSION_PAGE_LIMIT);
  assert.equal(result.sessions[0].id.value, `session-${DEFAULT_SESSION_PAGE_LIMIT + 5}`);
  assert.equal(
    result.sessions.at(-1).id.value,
    "session-06",
    "the default page drops the oldest sessions, not the newest",
  );
});

test("the listing accepts an explicit limit and offset over a deterministic order", async () => {
  const world = await worldOf(10);
  const result = await list(world, { limit: 3, offset: 2 });

  assert.deepEqual(
    result.sessions.map((session) => session.id.value),
    ["session-08", "session-07", "session-06"],
  );
});

test("the listing orders ties deterministically by descending id", async () => {
  const tokens = createTokenGenerator();
  const issuedAt = new Date(NOW.getTime() - 1000);
  const sessions = [
    buildSession({
      id: "session-a",
      userId: "user-1",
      issuedAt,
      expiresAt: new Date(NOW.getTime() + 60 * 60 * 1000),
      absoluteExpiresAt: new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
      tokenHash: await tokens.hash("a"),
    }),
    buildSession({
      id: "session-b",
      userId: "user-1",
      issuedAt,
      expiresAt: new Date(NOW.getTime() + 60 * 60 * 1000),
      absoluteExpiresAt: new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
      tokenHash: await tokens.hash("b"),
    }),
  ];
  const world = { clock: createClock(NOW), sessions: createSessionRepository(sessions) };

  const result = await list(world);

  assert.deepEqual(
    result.sessions.map((session) => session.id.value),
    ["session-b", "session-a"],
  );
});

test("the listing rejects invalid pagination bounds before reading sessions", async () => {
  const world = await worldOf(2);

  for (const limit of [0, -1, 1.5, MAX_SESSION_PAGE_LIMIT + 1, "2"]) {
    await rejectsNamed(list(world, { limit }), "InvalidSessionPageLimitError");
  }

  for (const offset of [-1, 1.5, "1"]) {
    await rejectsNamed(list(world, { offset }), "InvalidSessionPageOffsetError");
  }

  assert.equal(world.sessions.calls.listActiveByUser, 0);
});
