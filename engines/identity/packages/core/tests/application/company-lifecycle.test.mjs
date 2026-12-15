import assert from "node:assert/strict";
import test from "node:test";

import { ArchiveCompany, Company, SuspendCompany } from "../../dist/index.js";
import {
  buildCompany,
  createCompanyRepository,
  createCompanyUnitOfWork,
} from "./company-fakes.mjs";
import {
  buildSession,
  createClock,
  createSessionRepository,
  createTokenGenerator,
} from "./fakes.mjs";

function setup(companies = [], { sessions = [] } = {}) {
  const journal = [];

  return {
    journal,
    clock: createClock(),
    companies: createCompanyRepository(companies, { journal }),
    sessions: createSessionRepository(sessions, journal),
    unitOfWork: createCompanyUnitOfWork({ journal }),
  };
}

function suspend(world, companyId = "company-1") {
  return SuspendCompany.execute(world.companies, world.sessions, world.unitOfWork, world.clock, {
    companyId,
  });
}

function archive(world, companyId = "company-1") {
  return ArchiveCompany.execute(world.companies, world.sessions, world.unitOfWork, world.clock, {
    companyId,
  });
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

test("suspendCompany suspends an active company", async () => {
  const world = setup([buildCompany({ id: "company-1" })]);

  const result = await suspend(world);

  assert.ok(result.company instanceof Company);
  assert.equal(result.company.status, "suspended");
  assert.deepEqual(Object.keys(result), ["company", "events"]);
});

test("suspendCompany persists the company the aggregate returned", async () => {
  const world = setup([buildCompany({ id: "company-1" })]);

  await suspend(world);

  assert.equal(world.companies.calls.update, 1);
  assert.equal(world.companies.byId("company-1").status, "suspended");
});

test("suspendCompany reads the company inside the company lock", async () => {
  const world = setup([buildCompany({ id: "company-1" })]);

  await suspend(world);

  // Leer antes de bloquear dejaria la transicion a merced de dos escrituras simultaneas (D24), y el
  // orden del journal es lo unico que el core puede afirmar del puerto.
  assert.deepEqual(world.journal, [
    "lock:company-1",
    "company.findById",
    "company.update",
    "revokeByCompany",
    "unlock:company-1",
  ]);
  assert.deepEqual(world.unitOfWork.locks, ["company-1"]);
  assert.equal(world.unitOfWork.calls.runLocked, 1);
  assert.equal(world.unitOfWork.calls.run, 0);
});

test("archiveCompany archives an active company", async () => {
  const world = setup([buildCompany({ id: "company-1" })]);

  const result = await archive(world);

  assert.equal(result.company.status, "archived");
  assert.equal(world.companies.byId("company-1").status, "archived");
});

test("archiveCompany archives a suspended company", async () => {
  const world = setup([buildCompany({ id: "company-1", status: "suspended" })]);

  const result = await archive(world);

  assert.equal(result.company.status, "archived");
});

test("suspendCompany refuses an archived company with the aggregate's own error", async () => {
  const world = setup([buildCompany({ id: "company-1", status: "archived" })]);

  // La matriz de D30 vive en el agregado: el caso de uso no repite ninguna transicion con un `if`.
  await rejectsWith(suspend(world), "CompanyTransitionError");
  assert.equal(world.companies.calls.update, 0);
  assert.equal(world.companies.byId("company-1").status, "archived");
});

test("archiveCompany refuses an already archived company", async () => {
  const world = setup([buildCompany({ id: "company-1", status: "archived" })]);

  await rejectsWith(archive(world), "CompanyTransitionError");
  assert.equal(world.companies.calls.update, 0);
});

test("suspendCompany refuses a company that does not exist", async () => {
  const world = setup();

  await rejectsWith(suspend(world), "CompanyNotFoundError");
  assert.equal(world.companies.calls.update, 0);
});

test("suspendCompany revokes every live session of that company inside the lock", async () => {
  const tokens = createTokenGenerator();
  const sessions = [
    buildSession({
      id: "session-a",
      userId: "user-1",
      companyId: "company-1",
      tokenHash: await tokens.hash("a"),
    }),
    buildSession({
      id: "session-b",
      userId: "user-2",
      companyId: "company-1",
      tokenHash: await tokens.hash("b"),
    }),
    buildSession({
      id: "session-other-company",
      userId: "user-3",
      companyId: "company-2",
      tokenHash: await tokens.hash("c"),
    }),
  ];
  const world = setup([buildCompany({ id: "company-1" })], { sessions });

  const result = await suspend(world);

  assert.equal(world.sessions.byId("session-a").revokedAt.toISOString(), world.clock.iso());
  assert.equal(world.sessions.byId("session-b").revokedAt.toISOString(), world.clock.iso());
  assert.equal(world.sessions.byId("session-other-company").revokedAt, undefined);
  assert.deepEqual(
    result.events.map((event) => event.type),
    ["CompanySuspended", "SessionRevoked", "SessionRevoked"],
  );
  assert.deepEqual(world.journal, [
    "lock:company-1",
    "company.findById",
    "company.update",
    "revokeByCompany",
    "unlock:company-1",
  ]);
});

test("archiveCompany revokes every live session of that company and leaves others alive", async () => {
  const tokens = createTokenGenerator();
  const sessions = [
    buildSession({
      id: "session-a",
      userId: "user-1",
      companyId: "company-1",
      tokenHash: await tokens.hash("a"),
    }),
    buildSession({
      id: "session-other-company",
      userId: "user-2",
      companyId: "company-2",
      tokenHash: await tokens.hash("b"),
    }),
  ];
  const world = setup([buildCompany({ id: "company-1" })], { sessions });

  const result = await archive(world);

  assert.equal(result.company.status, "archived");
  assert.equal(world.sessions.byId("session-a").revokedAt.toISOString(), world.clock.iso());
  assert.equal(world.sessions.byId("session-other-company").revokedAt, undefined);
  assert.deepEqual(
    result.events.map((event) => event.type),
    ["SessionRevoked"],
  );
});

test("a refused company transition revokes no session", async () => {
  const tokens = createTokenGenerator();
  const world = setup([buildCompany({ id: "company-1", status: "archived" })], {
    sessions: [
      buildSession({
        id: "session-a",
        userId: "user-1",
        companyId: "company-1",
        tokenHash: await tokens.hash("a"),
      }),
    ],
  });

  await rejectsWith(suspend(world), "CompanyTransitionError");
  assert.equal(world.sessions.byId("session-a").revokedAt, undefined);
  assert.equal(world.sessions.calls.revokeByCompany, 0);
});
