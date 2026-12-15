import assert from "node:assert/strict";
import test from "node:test";

import { Company, CreateCompany, Membership } from "../../dist/index.js";
import { createRoleRepository } from "./authorization-fakes.mjs";
import {
  buildCompany,
  buildMembership,
  createCompanyRepository,
  createCompanyUnitOfWork,
  createMembershipRepository,
} from "./company-fakes.mjs";
import { buildUser, createClock, createIdGenerator, createUserRepository } from "./fakes.mjs";
import { createSeatLimitReader } from "./seat-fakes.mjs";

const TEMPLATE = [
  { name: "Owner", isOwner: true },
  { name: "Member", permissionKeys: ["ledger.entry.read"] },
];

function journaledUsers(users, journal) {
  return {
    ...users,
    async findById(userId) {
      journal.push("user.findById");
      return users.findById(userId);
    },
  };
}

function setup({ companies = [], users = [buildUser()], maxUsers } = {}) {
  const journal = [];

  return {
    journal,
    ids: createIdGenerator("id"),
    clock: createClock(),
    companies: createCompanyRepository(companies, { journal }),
    memberships: createMembershipRepository([], { journal }),
    roles: createRoleRepository([], { journal }),
    users: journaledUsers(createUserRepository(users), journal),
    unitOfWork: createCompanyUnitOfWork({ journal }),
    seats: maxUsers === undefined ? undefined : createSeatLimitReader(maxUsers, { journal }),
  };
}

function create(world, input = {}) {
  return CreateCompany.execute(
    world.companies,
    world.memberships,
    world.roles,
    world.users,
    world.unitOfWork,
    world.ids,
    world.clock,
    { name: "Ñandú & Cía.", ownerUserId: "user-1", roles: TEMPLATE, ...input },
    world.seats,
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
  for (const slug of ["", "   ", null, "Con Espacios"]) {
    const world = setup();

    await rejectsWith(create(world, { slug }), "InvalidSlugError");
    assert.equal(world.companies.calls.insert, 0);
    assert.equal(world.roles.calls.insert, 0);
    assert.equal(world.memberships.calls.insert, 0);
  }
});

test("createCompany refuses a name that cannot produce a slug", async () => {
  const world = setup();

  await rejectsWith(create(world, { name: "   " }), "InvalidSlugError");
  assert.equal(world.companies.calls.findBySlug, 0);
  assert.equal(world.roles.calls.insert, 0);
  assert.equal(world.memberships.calls.insert, 0);
});

test("createCompany creates the initial roles from the host template with generated ids", async () => {
  const world = setup();

  const { company } = await create(world, {
    roles: [
      { name: "Owner", isOwner: true },
      { name: "Admin", isSystem: true },
      { name: "Member", permissionKeys: ["ledger.entry.read"] },
    ],
  });
  const stored = world.roles.all();

  assert.deepEqual(
    stored.map((role) => role.name),
    ["Owner", "Admin", "Member"],
  );
  assert.deepEqual(
    stored.map((role) => role.id.value),
    [world.ids.issued[1], world.ids.issued[2], world.ids.issued[3]],
  );
  assert.deepEqual(
    stored.map((role) => role.companyId.value),
    [company.id.value, company.id.value, company.id.value],
  );
  assert.deepEqual(
    stored.map((role) => role.isSystem),
    [true, true, false],
    "el rol owner siempre es de sistema; el resto respeta la plantilla",
  );
  assert.deepEqual(stored[2].permissionKeys, ["ledger.entry.read"]);
});

test("createCompany makes the owner the active owner with the owner role assigned", async () => {
  const world = setup();

  const { company, membership } = await create(world);
  const ownerRole = world.roles.all().find((role) => role.isSystem && role.name === "Owner");

  assert.ok(membership instanceof Membership);
  assert.ok(ownerRole !== undefined);
  assert.equal(membership.id.value, world.ids.issued.at(-1));
  assert.equal(membership.companyId.value, company.id.value);
  assert.equal(membership.userId.value, "user-1");
  assert.equal(membership.status, "active");
  assert.deepEqual(
    membership.roleIds.map((roleId) => roleId.value),
    [ownerRole.id.value],
    "la membresia del owner lleva solo el rol owner de la plantilla",
  );
  assert.ok(membership.occupiesSeat);
});

test("createCompany refuses an owner user that does not exist before writing anything", async () => {
  const world = setup({ users: [] });

  await rejectsWith(create(world), "OwnerUserNotFoundError");

  assert.equal(world.companies.calls.insert, 0);
  assert.equal(world.roles.calls.insert, 0);
  assert.equal(world.memberships.calls.insert, 0);
  assert.deepEqual(world.journal, [
    "company.findBySlug",
    "unit-of-work:open",
    "user.findById",
    "unit-of-work:close",
  ]);
});

test("createCompany refuses a suspended or deleted owner user", async () => {
  for (const status of ["suspended", "deleted"]) {
    const world = setup({ users: [buildUser({ status })] });

    await rejectsWith(create(world), "OwnerUserNotActiveError");
    assert.equal(world.companies.calls.insert, 0);
    assert.equal(world.roles.calls.insert, 0);
    assert.equal(world.memberships.calls.insert, 0);
  }
});

test("createCompany refuses a role template that does not mark exactly one owner role", async () => {
  const templates = [
    [],
    [{ name: "Member" }],
    [
      { name: "Owner", isOwner: true },
      { name: "Second owner", isOwner: true },
    ],
    null,
  ];

  for (const roles of templates) {
    const world = setup();

    await rejectsWith(create(world, { roles }), "InvalidOwnerRoleTemplateError");
    assert.equal(world.companies.calls.insert, 0);
    assert.equal(world.roles.calls.insert, 0);
    assert.equal(world.memberships.calls.insert, 0);
  }
});

test("createCompany writes company, roles and owner membership in one unit of work", async () => {
  const world = setup({ maxUsers: 1 });

  const { company, membership } = await create(world);

  assert.equal(world.unitOfWork.calls.run, 1);
  assert.equal(world.unitOfWork.calls.runLocked, 0);
  assert.deepEqual(world.journal, [
    "company.findBySlug",
    "unit-of-work:open",
    "user.findById",
    "company.insert",
    "seat-limit.maxUsers",
    "role.insert",
    "role.insert",
    "membership.insert",
    "unit-of-work:close",
  ]);
  assert.equal(world.companies.byId(company.id.value), company);
  assert.equal(world.memberships.byId(membership.id.value), membership);
  assert.equal(world.roles.size(), 2);
});

test("createCompany fails closed when the new company's limit is below one", async () => {
  const world = setup({ maxUsers: 0 });

  await rejectsWith(create(world), "SeatLimitReachedError");

  assert.deepEqual(world.journal, [
    "company.findBySlug",
    "unit-of-work:open",
    "user.findById",
    "company.insert",
    "seat-limit.maxUsers",
    "unit-of-work:close",
  ]);
  assert.equal(world.roles.calls.insert, 0);
  assert.equal(world.memberships.calls.insert, 0);
});

test("createCompany answers a result object with the company, membership and events", async () => {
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
  assert.equal(world.roles.calls.insert, 0);
  assert.equal(world.memberships.calls.insert, 0);
  assert.equal(world.companies.size(), 1);
});

test("createCompany refuses the second of two simultaneous companies with the same slug", async () => {
  const world = setup();

  const outcomes = await Promise.allSettled([create(world), create(world)]);
  const fulfilled = outcomes.filter((outcome) => outcome.status === "fulfilled");
  const rejected = outcomes.filter((outcome) => outcome.status === "rejected");

  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.name, "SlugAlreadyTakenError");
  assert.equal(world.companies.size(), 1);
  assert.equal(world.memberships.size(), 1);
  assert.equal(world.roles.size(), 2);
});
