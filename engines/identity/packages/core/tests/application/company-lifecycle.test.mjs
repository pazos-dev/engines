import assert from "node:assert/strict";
import test from "node:test";

import { ArchiveCompany, Company, SuspendCompany } from "../../dist/index.js";
import {
  buildCompany,
  createCompanyRepository,
  createCompanyUnitOfWork,
} from "./company-fakes.mjs";
import { createClock } from "./fakes.mjs";

function setup(companies = []) {
  const journal = [];

  return {
    journal,
    clock: createClock(),
    companies: createCompanyRepository(companies, { journal }),
    unitOfWork: createCompanyUnitOfWork({ journal }),
  };
}

function suspend(world, companyId = "company-1") {
  return SuspendCompany.execute(world.companies, world.unitOfWork, world.clock, { companyId });
}

function archive(world, companyId = "company-1") {
  return ArchiveCompany.execute(world.companies, world.unitOfWork, { companyId });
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
