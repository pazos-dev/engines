import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  CreateCompany,
  Email,
  IDEMPOTENCY_TTL_MS,
  IdempotencyError,
  RevokeSession,
  TransferOwnership,
  User,
  UserId,
} from "../../dist/index.js";
import { createRoleRepository } from "./authorization-fakes.mjs";
import {
  buildCompany,
  buildMembership,
  createCompanyRepository,
  createCompanyUnitOfWork,
  createMembershipRepository,
} from "./company-fakes.mjs";
import {
  buildSession,
  createClock,
  createIdGenerator,
  createSessionRepository,
  createTokenGenerator,
  createUnitOfWork,
  createUserRepository,
} from "./fakes.mjs";
import { createIdempotencyStoreFake, transactionalUnitOfWork } from "./idempotency-fakes.mjs";
import { INVITED, INVITED_TOKEN, OWNER_USER, createInvitationWorld } from "./invitation-world.mjs";
import { createSeatLimitReader } from "./seat-fakes.mjs";

const COMPANY = "company-1";
const OWNER_ROLE = "r-owner";

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

test("inviteMember replays the safe result without returning the raw invitation token again", async () => {
  const store = createIdempotencyStoreFake();
  const world = createInvitationWorld({ maxUsers: 5, idempotencyStore: store });
  const input = { idempotencyKey: "invite-key-1", email: "ana@example.com" };

  const first = await world.invite(input);

  assert.equal(typeof first.token, "string");

  const replay = await world.invite(input);

  assert.equal(replay.replayed, true);
  assert.equal(replay.invitation.id, first.invitation.id);
  assert.equal(replay.token, null);
  assert.deepEqual(replay.events, []);
  assert.equal(world.invitations.size(), 1, "el reintento no crea otra invitacion");
  assert.equal(world.tokens.calls.issue, 1, "el token solo se emite una vez");

  const [stored] = store.entries();

  assert.equal(stored.result.invitationId, first.invitation.id);
  assert.equal(stored.result.companyId, COMPANY);
  assert.equal(JSON.stringify(stored.result).includes(first.token), false);
  assert.equal(
    JSON.stringify(stored.result).includes(world.invitations.byId(first.invitation.id).tokenHash),
    false,
  );
  assert.equal(stored.keyHash, createHash("sha256").update("invite-key-1").digest("hex"));
  assert.match(stored.requestHash, /^[0-9a-f]{64}$/);
});

test("the same idempotency key with a different payload is a named conflict", async () => {
  const store = createIdempotencyStoreFake();
  const world = createInvitationWorld({ maxUsers: 5, idempotencyStore: store });

  await world.invite({ idempotencyKey: "shared-key", email: "ana@example.com" });

  await assert.rejects(
    world.invite({ idempotencyKey: "shared-key", email: "beto@example.com" }),
    (error) => {
      assert.ok(error instanceof IdempotencyError);
      assert.equal(error.name, "IdempotencyKeyConflictError");
      return true;
    },
  );
  assert.equal(world.invitations.size(), 1, "el conflicto no ejecuta la operacion");
});

test("an invalid idempotency key is refused before touching the operation", async () => {
  const store = createIdempotencyStoreFake();
  const world = createInvitationWorld({ maxUsers: 5, idempotencyStore: store });

  for (const idempotencyKey of ["", "   ", null, 42]) {
    await rejectsWith(
      world.invite({ idempotencyKey, email: "ana@example.com" }),
      "InvalidIdempotencyKeyError",
    );
  }

  assert.equal(world.invitations.size(), 0);
  assert.equal(store.calls.claim, 0);
});

test("the scope includes operation, actor and company, and absent actor or company stays coherent", async () => {
  const store = createIdempotencyStoreFake();
  const roles = [
    { id: OWNER_ROLE, companyId: COMPANY },
    { id: "r-owner-2", companyId: "company-2" },
  ];
  const memberships = [
    buildMembership({ id: "membership-other", userId: "user-2", roleIds: [] }),
    buildMembership({
      id: "membership-owner-2",
      companyId: "company-2",
      userId: OWNER_USER,
      roleIds: ["r-owner-2"],
    }),
  ];
  const world = createInvitationWorld({
    maxUsers: 10,
    roles,
    memberships,
    idempotencyStore: store,
  });

  await world.invite({ idempotencyKey: "key", email: "a@example.com", roleIds: [] });
  await world.invite({
    idempotencyKey: "key",
    email: "b@example.com",
    roleIds: [],
    actor: { companyId: COMPANY, userId: "user-2", membershipId: "membership-other" },
  });
  await world.invite({
    idempotencyKey: "key",
    email: "c@example.com",
    roleIds: [],
    companyId: "company-2",
    ownerRoleId: "r-owner-2",
    actor: { companyId: "company-2", userId: OWNER_USER, membershipId: "membership-owner-2" },
  });

  assert.equal(world.invitations.size(), 3, "cada scope tiene su propia clave");
  assert.deepEqual(
    store
      .entries()
      .map((row) => [row.scope.operation, row.scope.companyId, row.scope.actorId])
      .toSorted(),
    [
      ["inviteMember", "company-1", "user-2"],
      ["inviteMember", "company-1", OWNER_USER],
      ["inviteMember", "company-2", OWNER_USER],
    ],
  );

  const sessionStore = createIdempotencyStoreFake();
  const sessions = createSessionRepository([
    buildSession({
      id: "session-1",
      userId: "user-1",
      tokenHash: await createTokenGenerator().hash("t"),
    }),
  ]);
  const unitOfWork = createCompanyUnitOfWork();

  await RevokeSession.execute(
    sessions,
    createClock(),
    { actorUserId: "user-1", sessionId: "session-1", idempotencyKey: "key" },
    undefined,
    { store: sessionStore, unitOfWork },
    createUnitOfWork(),
  );

  assert.equal(sessionStore.entries()[0].scope.operation, "revokeSession");
  assert.equal(sessionStore.entries()[0].scope.actorId, "user-1");
  assert.equal(sessionStore.entries()[0].scope.companyId, undefined, "sin compania disponible");
});

test("an expired key is acquired again for a new request", async () => {
  const store = createIdempotencyStoreFake();
  const world = createInvitationWorld({ maxUsers: 10, idempotencyStore: store });

  await world.invite({ idempotencyKey: "expiring-key", email: "ana@example.com" });
  world.clock.advance(IDEMPOTENCY_TTL_MS + 1);

  const renewed = await world.invite({
    idempotencyKey: "expiring-key",
    email: "beto@example.com",
  });

  assert.equal(renewed.replayed, undefined);
  assert.equal(typeof renewed.token, "string");
  assert.equal(world.invitations.size(), 2);
  assert.equal(store.entries().length, 1, "la fila vencida se vuelve a reclamar");
});

test("a failed operation rolls back its claim so the same key stays retryable", async () => {
  const store = createIdempotencyStoreFake();
  const world = createInvitationWorld({ maxUsers: 5, idempotencyStore: store });
  const realInvitations = world.invitations;
  let failures = 1;

  world.invitations = {
    ...realInvitations,
    async insert(invitation) {
      if (failures > 0) {
        failures -= 1;
        throw new Error("insert failed after the claim");
      }

      return realInvitations.insert(invitation);
    },
  };
  world.unitOfWork = transactionalUnitOfWork(world.unitOfWork, store);

  await assert.rejects(
    world.invite({ idempotencyKey: "retry-key", email: "ana@example.com" }),
    /insert failed after the claim/,
  );
  assert.equal(store.entries().length, 0, "el rollback se lleva la fila reclamada");

  const retried = await world.invite({ idempotencyKey: "retry-key", email: "ana@example.com" });

  assert.equal(retried.replayed, undefined);
  assert.equal(typeof retried.token, "string");
  assert.equal(world.invitations.size(), 1);
});

test("acceptInvitation replays references and never reissues the verification token", async () => {
  const store = createIdempotencyStoreFake();
  const world = createInvitationWorld({ maxUsers: 5, idempotencyStore: store });

  await world.seedInvitation();

  const first = await world.accept({ idempotencyKey: "accept-key" });

  assert.equal(typeof first.emailVerificationToken, "string");

  const replay = await world.accept({ idempotencyKey: "accept-key" });

  assert.equal(replay.replayed, true);
  assert.equal(replay.invitation.id, first.invitation.id);
  assert.equal(replay.user.id.value, first.user.id.value);
  assert.equal(replay.membership.id.value, first.membership.id.value);
  assert.equal(replay.emailVerificationToken, null);
  assert.deepEqual(replay.events, []);
  assert.equal(world.users.calls.insert, 1);
  assert.equal(world.memberships.calls.insert, 1);

  const storedText = JSON.stringify(store.entries()[0].result);

  assert.equal(storedText.includes(first.emailVerificationToken), false);
  assert.equal(storedText.includes(INVITED_TOKEN), false);
});

test("acceptInvitation reports a conflict when the same key carries another invitation token", async () => {
  const store = createIdempotencyStoreFake();
  const world = createInvitationWorld({ maxUsers: 5, idempotencyStore: store });

  await world.seedInvitation();
  await world.seedInvitation({ id: "invitation-2", email: "other@example.com" }, "token-other");
  await world.accept({ idempotencyKey: "accept-key" });

  await rejectsWith(
    world.accept({ token: "token-other", idempotencyKey: "accept-key" }),
    "IdempotencyKeyConflictError",
  );
  assert.equal(world.invitations.byId("invitation-2").status, "pending");
  assert.equal(world.users.calls.insert, 1);
});

test("transferOwnership replays the changed membership references without moving ownership twice", async () => {
  const store = createIdempotencyStoreFake();
  const journal = [];
  const memberships = createMembershipRepository(
    [
      buildMembership({ id: "membership-1", userId: "user-1", roleIds: [OWNER_ROLE] }),
      buildMembership({ id: "membership-2", userId: "user-2", roleIds: ["r-member"] }),
      buildMembership({ id: "membership-3", userId: "user-3", roleIds: ["r-member"] }),
    ],
    { journal },
  );
  const world = {
    memberships,
    companies: createCompanyRepository([buildCompany({ id: COMPANY })]),
    clock: createClock(),
    unitOfWork: createCompanyUnitOfWork({ journal }),
  };
  const input = {
    companyId: COMPANY,
    ownerRoleId: OWNER_ROLE,
    toMembershipId: "membership-2",
    actor: { companyId: COMPANY, userId: "user-1", membershipId: "membership-1" },
    idempotencyKey: "transfer-key",
  };
  const run = (overrides = {}) =>
    TransferOwnership.execute(
      world.memberships,
      world.companies,
      world.unitOfWork,
      world.clock,
      { ...input, ...overrides },
      undefined,
      store,
    );

  const first = await run();
  const replay = await run();

  assert.equal(replay.replayed, true);
  assert.deepEqual(
    replay.memberships.map((membership) => membership.id.value),
    first.memberships.map((membership) => membership.id.value),
  );
  assert.equal(world.memberships.calls.update, 2, "la transferencia se persistio una sola vez");
  assert.deepEqual(
    store.entries()[0].result.membershipIds,
    first.memberships.map((membership) => membership.id.value),
  );
  assert.equal(store.entries()[0].scope.actorId, "user-1");
  assert.equal(store.entries()[0].scope.companyId, COMPANY);

  await rejectsWith(run({ toMembershipId: "membership-3" }), "IdempotencyKeyConflictError");
  assert.equal(world.memberships.calls.update, 2);
});

test("revokeSession replays a safe reference, commits once and never stores the token hash", async () => {
  const store = createIdempotencyStoreFake();
  const tokens = createTokenGenerator();
  const sessions = createSessionRepository([
    buildSession({
      id: "session-old",
      userId: "user-1",
      tokenHash: await tokens.hash("session-token"),
    }),
  ]);
  const clock = createClock("2024-05-01T00:00:00.000Z");
  const unitOfWork = transactionalUnitOfWork(createCompanyUnitOfWork(), store);
  const input = { actorUserId: "user-1", sessionId: "session-old", idempotencyKey: "revoke-key" };
  const run = () =>
    RevokeSession.execute(
      sessions,
      clock,
      input,
      undefined,
      { store, unitOfWork },
      createUnitOfWork(),
    );

  const first = await run();
  const replay = await run();

  assert.equal(first.session.id, "session-old");
  assert.equal(Object.hasOwn(first.session, "tokenHash"), false);
  assert.equal(replay.replayed, true);
  assert.equal(replay.sessionId, "session-old");
  assert.equal(replay.companyId, "company-1");
  assert.equal(replay.revokedAt, clock.iso());
  assert.equal(sessions.calls.revoke, 1, "la revocacion se escribe una sola vez");
  assert.equal(
    JSON.stringify(store.entries()[0].result).includes(sessions.byId("session-old").tokenHash),
    false,
  );
});

test("createCompany replays the created references without creating a second company", async () => {
  const store = createIdempotencyStoreFake();
  const ids = createIdGenerator("id");
  const world = {
    ids,
    clock: createClock(),
    companies: createCompanyRepository([]),
    memberships: createMembershipRepository([]),
    roles: createRoleRepository([]),
    users: createUserRepository([
      new User({ id: new UserId("user-1"), email: new Email("owner@example.com") }),
    ]),
    unitOfWork: createCompanyUnitOfWork(),
    seats: createSeatLimitReader(5),
  };
  const template = [
    { name: "Owner", isOwner: true },
    { name: "Member", permissionKeys: [] },
  ];
  const input = {
    name: "Acme",
    ownerUserId: "user-1",
    roles: template,
    idempotencyKey: "company-key",
  };
  const run = (overrides = {}) =>
    CreateCompany.execute(
      world.companies,
      world.memberships,
      world.roles,
      world.users,
      world.unitOfWork,
      world.ids,
      world.clock,
      { ...input, ...overrides },
      world.seats,
      undefined,
      store,
    );

  const first = await run();
  const replay = await run();

  assert.equal(replay.replayed, true);
  assert.equal(replay.company.id.value, first.company.id.value);
  assert.equal(replay.membership.id.value, first.membership.id.value);
  assert.equal(world.companies.size(), 1);
  assert.equal(world.roles.size(), 2);
  assert.equal(world.memberships.size(), 1);
  assert.equal(store.entries()[0].scope.companyId, undefined, "la compania todavia no existe");
  assert.equal(store.entries()[0].scope.actorId, "user-1");

  await rejectsWith(run({ name: "Other", slug: "other-company" }), "IdempotencyKeyConflictError");
  assert.equal(world.companies.size(), 1);
});

test("inviteMember keeps its exact behavior when no idempotency key is provided", async () => {
  const store = createIdempotencyStoreFake();
  const world = createInvitationWorld({ maxUsers: 5, idempotencyStore: store });

  const first = await world.invite({ email: INVITED });
  const second = await world.invite({ email: "second@example.com" });

  assert.equal(typeof first.token, "string");
  assert.equal(typeof second.token, "string");
  assert.equal(world.invitations.size(), 2);
  assert.equal(store.calls.claim, 0);
});
