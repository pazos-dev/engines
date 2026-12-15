import assert from "node:assert/strict";
import test from "node:test";

import { OwnershipError, RemoveMember } from "../../dist/index.js";
import {
  buildCompany,
  buildMembership,
  createBarrier,
  createCompanyRepository,
  createCompanyUnitOfWork,
  createMembershipRepository,
} from "./company-fakes.mjs";
import {
  buildSession,
  createClock,
  createSessionRepository,
  createTokenGenerator,
} from "./fakes.mjs";

const COMPANY = "company-1";
const OWNER_ROLE = "r-owner";
const ADMIN_ROLE = "r-admin";

function setup(memberships = [], { barrier, sessions = [] } = {}) {
  const journal = [];
  const world = {
    journal,
    clock: createClock(),
    memberships: createMembershipRepository(memberships, { journal }),
    companies: createCompanyRepository([buildCompany({ id: COMPANY })], { journal }),
    sessions: createSessionRepository(sessions, journal),
    unitOfWork: createCompanyUnitOfWork({ journal, barrier }),
  };

  world.remove = (input = {}) =>
    RemoveMember.execute(
      world.memberships,
      world.sessions,
      world.companies,
      world.unitOfWork,
      world.clock,
      {
        companyId: COMPANY,
        ownerRoleId: OWNER_ROLE,
        membershipId: "membership-2",
        actor: { companyId: COMPANY, userId: "user-1", membershipId: "membership-1" },
        ...input,
      },
    );

  return world;
}

function anOwner(id, userId) {
  return buildMembership({ id, userId, roleIds: [OWNER_ROLE] });
}

function aMembership(id, userId, roleIds, status) {
  return buildMembership({ id, userId, roleIds, status });
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

test("removeMember removes the target membership and persists it", async () => {
  const world = setup([
    anOwner("membership-1", "user-1"),
    aMembership("membership-2", "user-2", ["r-member"]),
  ]);

  const { membership } = await world.remove();

  assert.equal(membership.id.value, "membership-2");
  assert.equal(membership.status, "removed");
  assert.equal(membership.occupiesSeat, false);
  assert.equal(world.memberships.byId("membership-2").status, "removed");
  assert.equal(world.memberships.calls.update, 1);
});

test("removeMember loads every membership of the company under the lock", async () => {
  const world = setup([
    anOwner("membership-1", "user-1"),
    aMembership("membership-2", "user-2", ["r-member"]),
    aMembership("membership-3", "user-3", ["r-member"]),
  ]);

  await world.remove();

  assert.deepEqual(world.journal, [
    `lock:${COMPANY}`,
    "company.findById",
    "membership.listByCompany",
    "membership.update",
    "revokeByCompanyAndUser",
    `unlock:${COMPANY}`,
  ]);
  assert.equal(world.memberships.calls.listByCompany, 1);
  assert.deepEqual(world.unitOfWork.locks, [COMPANY]);
});

test("removeMember refuses an admin who tries to remove an owner", async () => {
  // D22/A3: un `admin` no puede quitar ni degradar a un owner. El rol se compara por id y no por nombre
  // (D23), y quien decide es `CompanyMemberships`, no el caso de uso.
  const world = setup([
    anOwner("membership-1", "user-1"),
    aMembership("membership-2", "user-2", [ADMIN_ROLE]),
    anOwner("membership-3", "user-3"),
  ]);

  await rejectsWith(
    world.remove({
      membershipId: "membership-3",
      actor: { companyId: COMPANY, userId: "user-2", membershipId: "membership-2" },
    }),
    "AdminCannotChangeOwnerError",
  );
  assert.equal(world.memberships.calls.update, 0);
  assert.equal(world.memberships.byId("membership-3").status, "active");
});

test("removeMember refuses a non-owner removing an owner even with another active owner", async () => {
  // A3: la negativa no es la del ultimo owner activo. `membership-1` sigue siendo un owner activo y el
  // admin igual no toca a `membership-3`: el gobierno se decide por el rol del actor, no por el conteo.
  const world = setup([
    anOwner("membership-1", "user-1"),
    aMembership("membership-2", "user-2", [ADMIN_ROLE]),
    anOwner("membership-3", "user-3"),
  ]);

  await assert.rejects(
    world.remove({
      membershipId: "membership-3",
      actor: { companyId: COMPANY, userId: "user-2", membershipId: "membership-2" },
    }),
    (error) => {
      assert.ok(error instanceof OwnershipError);
      assert.equal(error.name, "AdminCannotChangeOwnerError");
      assert.doesNotMatch(error.message, /last/i);
      return true;
    },
  );
  assert.equal(world.memberships.byId("membership-3").status, "active");
  assert.equal(world.memberships.all().filter((membership) => membership.isActive).length, 3);
});

test("removeMember refuses to remove the last active owner", async () => {
  // La baja de otro miembro no puede dejar la compania sin owner activo, ni siquiera cuando el unico
  // owner activo es tambien quien pide la baja: para irse de la compania esta `LeaveCompany`, que lo
  // dice con su propio nombre (`LastActiveOwnerCannotLeaveError`).
  const world = setup([
    anOwner("membership-1", "user-1"),
    aMembership("membership-2", "user-2", [ADMIN_ROLE]),
  ]);

  await assert.rejects(
    world.remove({
      membershipId: "membership-1",
      actor: { companyId: COMPANY, userId: "user-1", membershipId: "membership-1" },
    }),
    (error) => {
      assert.ok(error instanceof OwnershipError);
      assert.equal(error.name, "LastActiveOwnerCannotBeRemovedError");
      return true;
    },
  );
  assert.equal(world.memberships.calls.update, 0);
});

test("removeMember refuses a membership that is not in the company", async () => {
  const world = setup([anOwner("membership-1", "user-1")]);

  await rejectsWith(world.remove({ membershipId: "membership-unknown" }), "UnknownMembershipError");
  assert.equal(world.memberships.calls.update, 0);
});

test("removeMember refuses a context that belongs to another company", async () => {
  const world = setup([
    anOwner("membership-1", "user-1"),
    aMembership("membership-2", "user-2", ["r-member"]),
  ]);

  await rejectsWith(
    world.remove({
      actor: { companyId: "company-2", userId: "user-1", membershipId: "membership-1" },
    }),
    "ActorCompanyMismatchError",
  );
  assert.equal(world.memberships.calls.update, 0);
});

test("removeMember refuses a membership id that belongs to another user", async () => {
  const world = setup([
    anOwner("membership-1", "user-1"),
    aMembership("membership-2", "user-2", ["r-member"]),
  ]);

  // El contexto dice ser `user-1` con la membresia del otro miembro: sin el `userId` del contexto, ese
  // id alcanzaria para operar en nombre de otra persona (A2).
  await rejectsWith(
    world.remove({
      actor: { companyId: COMPANY, userId: "user-1", membershipId: "membership-2" },
    }),
    "ActorMembershipMismatchError",
  );
  assert.equal(world.memberships.calls.update, 0);
});

test("two owners removing each other at the same time leave one active owner and one refusal", async () => {
  // D24: dos owners eliminándose mutuamente es el mismo problema que el cupo y la misma solución, el
  // bloqueo por compañía. La barrera pone las dos operaciones en vuelo antes de que ninguna tome el
  // bloqueo y la cola FIFO decide el orden: determinista, sin `sleep` (L11).
  const world = setup([anOwner("membership-1", "user-1"), anOwner("membership-2", "user-2")], {
    barrier: createBarrier(2),
  });

  const outcomes = await Promise.allSettled([
    world.remove({
      membershipId: "membership-2",
      actor: { companyId: COMPANY, userId: "user-1", membershipId: "membership-1" },
    }),
    world.remove({
      membershipId: "membership-1",
      actor: { companyId: COMPANY, userId: "user-2", membershipId: "membership-2" },
    }),
  ]);
  const fulfilled = outcomes.filter((outcome) => outcome.status === "fulfilled");
  const rejected = outcomes.filter((outcome) => outcome.status === "rejected");

  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  // Quien perdio la carrera ya no esta activo, y quien no esta activo no gobierna el ownership de los
  // demas (L15). El rechazo lleva nombre; el desenlace no es un exito silencioso.
  assert.equal(rejected[0].reason.name, "InactiveActorError");

  // Quien entro primero al bloqueo quedo como unico owner activo; el otro quedo dado de baja.
  assert.equal(world.memberships.byId("membership-1").status, "active");
  assert.equal(world.memberships.byId("membership-2").status, "removed");
  assert.equal(world.unitOfWork.calls.runLocked, 2);
  assert.equal(world.memberships.all().filter((membership) => membership.isActive).length, 1);
});

test("removeMember revokes the removed user's live sessions in that company only", async () => {
  const tokens = createTokenGenerator();
  const sessions = [
    buildSession({
      id: "session-target-here",
      userId: "user-2",
      companyId: COMPANY,
      tokenHash: await tokens.hash("a"),
    }),
    buildSession({
      id: "session-target-other-company",
      userId: "user-2",
      companyId: "company-2",
      tokenHash: await tokens.hash("b"),
    }),
    buildSession({
      id: "session-other-user",
      userId: "user-1",
      companyId: COMPANY,
      tokenHash: await tokens.hash("c"),
    }),
  ];
  const world = setup(
    [anOwner("membership-1", "user-1"), aMembership("membership-2", "user-2", ["r-member"])],
    { sessions },
  );

  const result = await world.remove();

  assert.equal(
    world.sessions.byId("session-target-here").revokedAt.toISOString(),
    world.clock.iso(),
  );
  assert.equal(world.sessions.byId("session-target-other-company").revokedAt, undefined);
  assert.equal(world.sessions.byId("session-other-user").revokedAt, undefined);
  assert.deepEqual(
    result.events.map((event) => event.type),
    ["MemberRemoved", "SessionRevoked"],
  );
});

test("removeMember never revokes sessions when the removal is refused", async () => {
  const tokens = createTokenGenerator();
  const world = setup(
    [anOwner("membership-1", "user-1"), aMembership("membership-2", "user-2", ["r-member"])],
    {
      sessions: [
        buildSession({
          id: "session-target-here",
          userId: "user-2",
          companyId: COMPANY,
          tokenHash: await tokens.hash("a"),
        }),
      ],
    },
  );

  await rejectsWith(
    world.remove({ membershipId: "membership-1" }),
    "LastActiveOwnerCannotBeRemovedError",
  );
  assert.equal(world.sessions.byId("session-target-here").revokedAt, undefined);
  assert.equal(world.sessions.calls.revokeByCompanyAndUser, 0);
});
