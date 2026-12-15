import assert from "node:assert/strict";
import test from "node:test";

import { Company, CreateCompany, Membership } from "../../dist/index.js";
import {
  buildCompany,
  buildMembership,
  createCompanyRepository,
  createCompanyUnitOfWork,
  createMembershipRepository,
} from "./company-fakes.mjs";
import { createClock, createIdGenerator } from "./fakes.mjs";

const OWNER_ROLE = "r-owner";

function setup({ companies = [] } = {}) {
  const journal = [];

  return {
    journal,
    ids: createIdGenerator("id"),
    clock: createClock(),
    companies: createCompanyRepository(companies, { journal }),
    memberships: createMembershipRepository([], { journal }),
    unitOfWork: createCompanyUnitOfWork({ journal }),
  };
}

function create(world, input = {}) {
  return CreateCompany.execute(
    world.companies,
    world.memberships,
    world.unitOfWork,
    world.ids,
    world.clock,
    { name: "Ñandú & Cía.", ownerUserId: "user-1", ownerRoleId: OWNER_ROLE, ...input },
  );
}

async function rejectsWith(promise, name) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, name);
    return true;
  });
}

test("createCompany creates an active company whose slug is derived from the name", async () => {
  const world = setup();

  const { company } = await create(world, { name: "  Ñandú & Cía.  " });

  assert.ok(company instanceof Company);
  assert.equal(company.name, "Ñandú & Cía.");
  assert.equal(company.slug.value, "nandu-cia");
  assert.equal(company.status, "active");
  assert.equal(company.id.value, world.ids.issued[0]);
});

test("createCompany keeps the slug the caller chose instead of deriving it", async () => {
  const world = setup();

  const { company } = await create(world, { name: "Estudio Pazos", slug: "pazos-cia" });

  assert.equal(company.slug.value, "pazos-cia");
});

test("createCompany refuses a slug present but invalid instead of deriving one", async () => {
  // Ausente se deriva; presente y mal formado no se "arregla" con el nombre (L13). El `null` es el
  // caso que mas importa: convertirlo en el slug del nombre seria aceptar una entrada envenenada.
  for (const slug of ["", "   ", null, "Con Espacios"]) {
    const world = setup();

    await rejectsWith(create(world, { slug }), "InvalidSlugError");
    assert.equal(world.companies.calls.insert, 0);
  }
});

test("createCompany refuses a name that cannot produce a slug", async () => {
  const world = setup();

  await rejectsWith(create(world, { name: "   " }), "InvalidSlugError");
  assert.equal(world.companies.calls.findBySlug, 0);
  assert.equal(world.memberships.calls.insert, 0);
});

test("createCompany makes the creating user the active owner with the role id the caller supplies", async () => {
  const world = setup();

  const { company, membership } = await create(world);

  assert.ok(membership instanceof Membership);
  assert.equal(membership.id.value, world.ids.issued[1]);
  assert.equal(membership.companyId.value, company.id.value);
  assert.equal(membership.userId.value, "user-1");
  assert.equal(membership.status, "active");
  // D23: el rol entra por id y nunca por nombre; el dominio no reconoce "owner" como palabra.
  assert.deepEqual(
    membership.roleIds.map((roleId) => roleId.value),
    [OWNER_ROLE],
  );
  assert.ok(membership.occupiesSeat);
});

test("createCompany writes the company and its first owner in one unit of work", async () => {
  const world = setup();

  await create(world);

  assert.equal(world.unitOfWork.calls.run, 1);
  // El alta todavia no tiene fila que bloquear: bloquea la compania el que la muta (D16, D24).
  assert.equal(world.unitOfWork.calls.runLocked, 0);
  assert.deepEqual(world.journal, [
    "company.findBySlug",
    "unit-of-work:open",
    "company.insert",
    "membership.insert",
    "unit-of-work:close",
  ]);
});

test("createCompany answers a result object with the company and the membership", async () => {
  const world = setup();

  const result = await create(world);

  assert.deepEqual(Object.keys(result), ["company", "membership", "events"]);
});

test("membership insertion reports an existing company member without a raw duplicate error", async () => {
  const existing = buildMembership({ companyId: "company-1", userId: "user-1" });
  const memberships = createMembershipRepository([existing]);

  const outcome = await memberships.insert(
    buildMembership({ id: "membership-2", companyId: "company-1", userId: "user-1" }),
  );

  assert.deepEqual(outcome, { status: "alreadyExists", membership: existing });
  assert.equal(memberships.size(), 1);
});

test("createCompany refuses a slug that already belongs to another company", async () => {
  const world = setup({ companies: [buildCompany({ id: "company-taken", name: "Acme" })] });

  await rejectsWith(create(world, { name: "Acme" }), "SlugAlreadyTakenError");

  assert.equal(world.companies.calls.insert, 0);
  assert.equal(world.memberships.calls.insert, 0);
  assert.equal(world.companies.size(), 1);
});

test("createCompany refuses the second of two simultaneous companies with the same slug", async () => {
  // La consulta previa no es la garantia —la garantia es el unico de D35, que el adaptador
  // representa con `slugTaken`— y una carrera la saltea. El desenlace tiene que ser el mismo error
  // con nombre y una sola compania guardada, no dos filas con el mismo slug.
  const world = setup();

  const outcomes = await Promise.allSettled([create(world), create(world)]);
  const fulfilled = outcomes.filter((outcome) => outcome.status === "fulfilled");
  const rejected = outcomes.filter((outcome) => outcome.status === "rejected");

  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.name, "SlugAlreadyTakenError");
  assert.equal(world.companies.size(), 1);
  assert.equal(world.memberships.size(), 1);
});
