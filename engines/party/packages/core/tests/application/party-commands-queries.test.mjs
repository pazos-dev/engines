import test from "node:test";
import assert from "node:assert/strict";
import {
  ApplicationError,
  InMemoryPartyRepository,
  PartyApplicationError,
  PartyCommands,
  PartyError,
  PartyId,
  PartyQueries,
} from "../../dist/index.js";

function setup(ids = ["party-1", "party-2", "party-3", "party-4"]) {
  let next = 0;
  const repository = new InMemoryPartyRepository();
  const commands = new PartyCommands(repository, {
    generateId: () => {
      const id = ids[next];
      next += 1;
      if (id === undefined) throw new Error("test id sequence exhausted");
      return id;
    },
  });
  const queries = new PartyQueries(repository);
  return { repository, commands, queries };
}

function address(overrides = {}) {
  return {
    line1: "Av. 18 de Julio 1234",
    city: "Montevideo",
    country: "UY",
    isPrimary: true,
    ...overrides,
  };
}

function partyInput(overrides = {}) {
  return {
    kind: "person",
    name: "Ana Pérez",
    taxId: { type: "CI", value: "12345672" },
    addresses: [address()],
    roles: ["customer"],
    ...overrides,
  };
}

function assertError(error, name, base = ApplicationError) {
  assert.ok(error instanceof base, `expected ${name}, got ${error?.name}`);
  assert.equal(error.name, name);
  return true;
}

test("PartyCommands: creates an active party and exposes it through queries", async () => {
  const { commands, queries } = setup();

  const created = await commands.create(
    partyInput({
      taxCondition: "exento",
      defaultPriceListId: "list-1",
      taxId: { type: "RUT", value: "21.100.342.001-7" },
      roles: ["supplier", "customer"],
    }),
  );

  assert.equal(created.id.value, "party-1");
  assert.equal(created.active, true);
  assert.equal(created.taxId.value, "211003420017");
  assert.deepEqual(created.roles, ["customer", "supplier"]);
  assert.equal((await queries.byId("party-1")).party.name, "Ana Pérez");
  assert.equal((await queries.byId(created.id)).party.taxCondition, "exento");
  assert.equal((await queries.byId("party-1")).revision, 1);
});

test("PartyCommands: rejects a duplicated fiscal identification in the same company", async () => {
  const { commands } = setup();

  await commands.create(partyInput());

  await assert.rejects(
    commands.create(partyInput({ name: "Otra", taxId: { type: "CI", value: "1.234.567-2" } })),
    (error) => assertError(error, "PartyTaxIdTakenError", PartyApplicationError),
  );
});

test("PartyCommands: updates, changes roles and toggles logical deletion", async () => {
  const { commands, queries } = setup(["party-1", "party-2"]);

  await commands.create(partyInput({ taxCondition: "exento", contactEmail: "ana@example.com" }));
  await commands.create(
    partyInput({
      name: "Beta S.A.",
      kind: "company",
      taxId: { type: "RUT", value: "211003420017" },
      roles: ["supplier"],
    }),
  );

  const updated = await commands.update(
    "party-1",
    {
      name: "Ana Pérez López",
      taxCondition: null,
      contactEmail: null,
      contactPhone: "+598 2400 0000",
      addresses: [address({ city: "Colonia", isPrimary: true })],
    },
    1,
  );

  assert.equal(updated.name, "Ana Pérez López");
  assert.equal(updated.taxCondition, undefined);
  assert.equal(updated.contactEmail, undefined);
  assert.equal(updated.addresses[0].city, "Colonia");

  const roleChanged = await commands.changeRoles("party-1", ["supplier"], 2);
  assert.deepEqual(roleChanged.roles, ["supplier"]);

  const inactive = await commands.deactivate("party-1", 3);
  assert.equal(inactive.active, false);
  assert.equal((await queries.byId("party-1")).party.active, false);
  assert.equal((await queries.byId("party-1")).revision, 4);
  const active = await commands.activate("party-1", 4);
  assert.equal(active.active, true);

  await assert.rejects(
    commands.update("party-1", { taxId: { type: "RUT", value: "211003420017" } }, 5),
    (error) => assertError(error, "PartyTaxIdTakenError", PartyApplicationError),
  );
  await assert.rejects(commands.changeRoles("party-9", ["customer"], 1), (error) =>
    assertError(error, "PartyNotFoundError", PartyApplicationError),
  );
  await assert.rejects(commands.changeRoles("party-1", [], 5), (error) =>
    assertError(error, "InvalidPartyRolesError", PartyError),
  );
  await assert.rejects(queries.byId("party-9"), (error) =>
    assertError(error, "PartyNotFoundError", PartyApplicationError),
  );
});

test("PartyQueries: searches by name and tax id, paginates with cursor and hides inactive", async () => {
  const { commands, queries } = setup(["party-1", "party-2", "party-3", "party-4"]);

  await commands.create(
    partyInput({ name: "Acme S.A.", taxId: { type: "RUT", value: "211003420017" } }),
  );
  await commands.create(
    partyInput({
      name: "Beta",
      taxId: { type: "CI", value: "11111111" },
      kind: "company",
      roles: ["supplier"],
    }),
  );
  await commands.create(
    partyInput({ name: "acme norte", taxId: { type: "CI", value: "12345672" } }),
  );
  await commands.create(
    partyInput({ name: "Acme inactiva", taxId: { type: "RUT", value: "211003420025" } }),
  );
  await commands.deactivate("party-4", 1);

  const byName = await queries.search({ name: "ACME" });
  assert.deepEqual(
    byName.items.map((party) => party.id.value),
    ["party-1", "party-3"],
  );
  assert.equal(byName.nextCursor, null);

  const withInactive = await queries.search({ name: "acme", includeInactive: true });
  assert.deepEqual(
    withInactive.items.map((party) => party.id.value),
    ["party-1", "party-3", "party-4"],
  );

  const byTaxId = await queries.search({ taxId: { type: "CI", value: "1.234.567-2" } });
  assert.deepEqual(
    byTaxId.items.map((party) => party.id.value),
    ["party-3"],
  );

  const suppliers = await queries.search({ role: "supplier", includeInactive: true });
  assert.deepEqual(
    suppliers.items.map((party) => party.id.value),
    ["party-2"],
  );
  const activeCustomers = await queries.search({ role: "customer" });
  assert.deepEqual(
    activeCustomers.items.map((party) => party.id.value),
    ["party-1", "party-3"],
  );

  const firstPage = await queries.search({ name: "acme", includeInactive: true, limit: 2 });
  assert.deepEqual(
    firstPage.items.map((party) => party.id.value),
    ["party-1", "party-3"],
  );
  assert.notEqual(firstPage.nextCursor, null);
  const secondPage = await queries.search({
    name: "acme",
    includeInactive: true,
    limit: 2,
    cursor: firstPage.nextCursor,
  });
  assert.deepEqual(
    secondPage.items.map((party) => party.id.value),
    ["party-4"],
  );
  assert.equal(secondPage.nextCursor, null);

  for (const input of [
    { limit: 0 },
    { limit: 101 },
    { limit: 1.5 },
    { name: "   " },
    { includeInactive: "yes" },
    { role: "admin" },
    { cursor: "basura" },
    { cursor: "party:%E0%A4%A" },
  ]) {
    const expected =
      "cursor" in input && input.cursor !== undefined
        ? "InvalidPartyCursorError"
        : "InvalidPartyQueryError";
    await assert.rejects(
      queries.search(input),
      (error) => assertError(error, expected, PartyApplicationError),
      JSON.stringify(input),
    );
  }
});

test("PartyCommands: insert rejects an existing id and update rejects stale revisions", async () => {
  const repository = new InMemoryPartyRepository();
  const ids = ["party-1", "party-1"];
  let next = 0;
  const commands = new PartyCommands(repository, {
    generateId: () => {
      const id = ids[next];
      next += 1;
      if (id === undefined) throw new Error("test id sequence exhausted");
      return id;
    },
  });

  const created = await commands.create(partyInput());
  await assert.rejects(
    commands.create(partyInput({ taxId: { type: "CI", value: "11111111" } })),
    (error) => assertError(error, "PartyAlreadyExistsError", PartyApplicationError),
  );

  const original = await repository.stateOf(created.id);
  assert.equal(original.revision, 1);
  await commands.update("party-1", { name: "Renamed" }, 1);
  const current = await repository.stateOf(PartyId.from("party-1"));
  assert.equal(current.revision, 2);

  // Un formulario que leyo la revision 1 no puede pisar el cambio ya confirmado.
  await assert.rejects(commands.update("party-1", { name: "Old form" }, 1), (error) =>
    assertError(error, "PartyStaleError", PartyApplicationError),
  );
  assert.equal((await new PartyQueries(repository).byId("party-1")).party.name, "Renamed");
  await assert.rejects(commands.update("party-1", { name: "No revision" }, 0), (error) =>
    assertError(error, "InvalidPartyRevisionError", PartyApplicationError),
  );

  await assert.rejects(
    repository.update(original.party.update({ name: "Lost update" }), original.revision),
    (error) => assertError(error, "PartyStaleError", PartyApplicationError),
  );
});

test("PartyQueries: snapshots by id and in batch keep order and report missing parties", async () => {
  const { commands, queries } = setup(["party-1", "party-2"]);

  await commands.create(
    partyInput({
      name: "Acme S.A.",
      taxCondition: "responsable-inscripto",
      roles: ["customer", "supplier"],
    }),
  );
  await commands.create(partyInput({ name: "Ana", taxId: { type: "CI", value: "11111111" } }));

  const snapshot = await queries.snapshot("party-1");
  assert.equal(snapshot.partyId.value, "party-1");
  assert.equal(snapshot.name, "Acme S.A.");
  assert.equal(snapshot.fiscalAddress.isPrimary, true);
  assert.equal(snapshot.taxCondition, "responsable-inscripto");
  assert.equal("roles" in snapshot, false);
  assert.equal("contactEmail" in snapshot, false);

  const batch = await queries.snapshots(["party-2", "party-1"]);
  assert.deepEqual(
    batch.map((item) => item.partyId.value),
    ["party-2", "party-1"],
  );
  assert.deepEqual(await queries.snapshots([]), []);

  await assert.rejects(queries.snapshot("party-9"), (error) =>
    assertError(error, "PartyNotFoundError", PartyApplicationError),
  );
  await assert.rejects(queries.snapshots(["party-1", "party-9"]), (error) =>
    assertError(error, "PartyNotFoundError", PartyApplicationError),
  );
  await assert.rejects(queries.byId(""), (error) =>
    assertError(error, "InvalidPartyIdError", PartyError),
  );
});
