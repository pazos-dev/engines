import assert from "node:assert/strict";
import test from "node:test";

import { OwnershipError, SuspendMember } from "../../dist/index.js";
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
  createSessionRepository,
  createTokenGenerator,
} from "./fakes.mjs";

const COMPANY = "company-1";
const OWNER_ROLE = "r-owner";

function setup(memberships = [], { sessions = [] } = {}) {
  const journal = [];
  const world = {
    journal,
    clock: createClock(),
    memberships: createMembershipRepository(memberships, { journal }),
    companies: createCompanyRepository([buildCompany({ id: COMPANY })], { journal }),
    sessions: createSessionRepository(sessions, journal),
    unitOfWork: createCompanyUnitOfWork({ journal }),
  };

  world.suspend = (input = {}) =>
    SuspendMember.execute(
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

function aMember(id, userId, status) {
  return buildMembership({ id, userId, roleIds: ["r-member"], status });
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

test("suspendMember suspends an active membership", async () => {
  const world = setup([anOwner("membership-1", "user-1"), aMember("membership-2", "user-2")]);

  const { membership } = await world.suspend();

  assert.equal(membership.status, "suspended");
  assert.equal(world.memberships.byId("membership-2").status, "suspended");
  assert.equal(world.memberships.calls.update, 1);
});

test("suspendMember does not free a seat and therefore never reads the seat limit", async () => {
  // S20/D26: suspender es reversible y sigue ocupando cupo; solo la baja definitiva lo libera. Que el
  // caso de uso no reciba siquiera el puerto del cupo es la forma mas fuerte de afirmarlo.
  const world = setup([anOwner("membership-1", "user-1"), aMember("membership-2", "user-2")]);

  await world.suspend();

  assert.equal(world.memberships.byId("membership-2").occupiesSeat, true);
  assert.deepEqual(world.journal, [
    `lock:${COMPANY}`,
    "company.findById",
    "membership.listByCompany",
    "membership.update",
    "revokeByCompanyAndUser",
    `unlock:${COMPANY}`,
  ]);
});

test("suspendMember loads every membership of the company under the lock", async () => {
  const world = setup([anOwner("membership-1", "user-1"), aMember("membership-2", "user-2")]);

  await world.suspend();

  // El invariante del owner se decide sobre la coleccion entera, nunca sobre una fila.
  assert.equal(world.memberships.calls.listByCompany, 1);
  assert.deepEqual(world.unitOfWork.locks, [COMPANY]);
  assert.equal(world.unitOfWork.calls.runLocked, 1);
});

test("suspendMember suspends an owner while another active owner remains", async () => {
  const world = setup([
    anOwner("membership-1", "user-1"),
    buildMembership({ id: "membership-2", userId: "user-2", roleIds: [OWNER_ROLE] }),
  ]);

  await world.suspend();

  assert.equal(world.memberships.byId("membership-2").status, "suspended");
  assert.equal(world.memberships.byId("membership-1").status, "active");
});

test("suspendMember refuses to suspend the last active owner", async () => {
  // S18/D22: la compania nunca se queda sin un owner activo. Suspender al ultimo lo dejaria en cero,
  // asi que la operacion se rechaza con el error del dominio y no escribe nada.
  const world = setup([anOwner("membership-1", "user-1"), aMember("membership-2", "user-2")]);

  await assert.rejects(world.suspend({ membershipId: "membership-1" }), (error) => {
    assert.ok(error instanceof OwnershipError);
    assert.equal(error.name, "NoActiveOwnerError");
    return true;
  });
  assert.equal(world.memberships.calls.update, 0);
  assert.equal(world.memberships.byId("membership-1").status, "active");
});

test("suspendMember refuses a non-owner suspending an owner even with another active owner", async () => {
  // A3: la proteccion del owner no depende del conjunto de permisos ni del ultimo owner activo. Un
  // admin no suspende a un owner aunque la compania conserve otro owner activo.
  const world = setup([
    buildMembership({ id: "membership-1", userId: "user-1", roleIds: ["r-admin"] }),
    anOwner("membership-2", "user-2"),
    anOwner("membership-3", "user-3"),
  ]);

  await rejectsWith(world.suspend(), "AdminCannotChangeOwnerError");
  assert.equal(world.memberships.byId("membership-2").status, "active");
  assert.equal(world.memberships.calls.update, 0);
});

test("suspendMember refuses an actor whose own membership is suspended", async () => {
  // A2/L15: un owner suspendido conserva el rol pero no gobierna, ni siquiera sobre un miembro comun.
  const world = setup([
    buildMembership({
      id: "membership-1",
      userId: "user-1",
      roleIds: [OWNER_ROLE],
      status: "suspended",
    }),
    anOwner("membership-2", "user-2"),
    aMember("membership-3", "user-3"),
  ]);

  await rejectsWith(
    world.suspend({
      membershipId: "membership-3",
      actor: { companyId: COMPANY, userId: "user-1", membershipId: "membership-1" },
    }),
    "InactiveActorError",
  );
  assert.equal(world.memberships.calls.update, 0);
});

test("suspendMember refuses a membership that is not active any more", async () => {
  const world = setup([
    anOwner("membership-1", "user-1"),
    aMember("membership-2", "user-2", "suspended"),
  ]);

  // La transicion la decide el agregado (D30): la matriz de estados no se repite con un `if`.
  await rejectsWith(world.suspend(), "MembershipTransitionError");
  assert.equal(world.memberships.calls.update, 0);
});

test("suspendMember refuses a membership that does not belong to the company", async () => {
  const world = setup([
    anOwner("membership-1", "user-1"),
    aMember("membership-2", "user-2"),
    buildMembership({ id: "membership-other", companyId: "company-2", userId: "user-3" }),
  ]);

  await rejectsWith(world.suspend({ membershipId: "membership-other" }), "UnknownMembershipError");
  assert.equal(world.memberships.calls.update, 0);
});

test("suspendMember refuses an actor of another company", async () => {
  const world = setup([anOwner("membership-1", "user-1"), aMember("membership-2", "user-2")]);

  await rejectsWith(
    world.suspend({
      actor: { companyId: "company-2", userId: "user-1", membershipId: "membership-1" },
    }),
    "ActorCompanyMismatchError",
  );
  assert.equal(world.memberships.calls.update, 0);
});

test("suspendMember refuses a membership id that belongs to another user", async () => {
  const world = setup([anOwner("membership-1", "user-1"), aMember("membership-2", "user-2")]);

  // El contexto dice ser `user-1` con la membresia del `user-2`: el actor no es quien dice (A2).
  await rejectsWith(
    world.suspend({
      actor: { companyId: COMPANY, userId: "user-1", membershipId: "membership-2" },
    }),
    "ActorMembershipMismatchError",
  );
  assert.equal(world.memberships.calls.update, 0);
});

test("suspendMember revokes the target user's live sessions in that company only", async () => {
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
  const world = setup([anOwner("membership-1", "user-1"), aMember("membership-2", "user-2")], {
    sessions,
  });

  const result = await world.suspend();

  assert.equal(
    world.sessions.byId("session-target-here").revokedAt.toISOString(),
    world.clock.iso(),
  );
  assert.equal(world.sessions.byId("session-target-other-company").revokedAt, undefined);
  assert.equal(world.sessions.byId("session-other-user").revokedAt, undefined);
  assert.deepEqual(
    result.events.map((event) => [event.type, event.sessionId]),
    [["SessionRevoked", "session-target-here"]],
  );
});

test("suspendMember emits no session event when the target had no live session there", async () => {
  const world = setup([anOwner("membership-1", "user-1"), aMember("membership-2", "user-2")]);

  const result = await world.suspend();

  assert.deepEqual(result.events, []);
});

test("suspendMember never revokes sessions when the suspension is refused", async () => {
  const tokens = createTokenGenerator();
  const world = setup([anOwner("membership-1", "user-1"), aMember("membership-2", "user-2")], {
    sessions: [
      buildSession({
        id: "session-target-here",
        userId: "user-2",
        companyId: COMPANY,
        tokenHash: await tokens.hash("a"),
      }),
    ],
  });

  await rejectsWith(world.suspend({ membershipId: "membership-1" }), "NoActiveOwnerError");
  assert.equal(world.sessions.byId("session-target-here").revokedAt, undefined);
  assert.equal(world.sessions.calls.revokeByCompanyAndUser, 0);
});
