import test from "node:test";
import assert from "node:assert/strict";
import {
  FiscalIdentification,
  InMemoryPartyRepository,
  PartyApplicationError,
  PartyCommands,
  PartyQueries,
} from "@pazos-dev/party-core";
import { PartyPostgresError, PostgresPartyRepository } from "../dist/index.js";
import { adminUrl, appUrl, poolFor, prepareSchema } from "./support/database.mjs";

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
    kind: "company",
    name: "Acme S.A.",
    taxId: { type: "RUT", value: "211003420017" },
    addresses: [address()],
    roles: ["customer"],
    ...overrides,
  };
}

function sequence(prefix = "party") {
  let next = 0;
  return () => {
    next += 1;
    return `${prefix}-${next}`;
  };
}

async function withDatabase(run) {
  const admin = poolFor(adminUrl);
  const app = poolFor(appUrl());
  try {
    await prepareSchema(admin);
    await run(admin, app);
  } finally {
    await app.end();
    await admin.end();
  }
}

async function scenario(repository) {
  const commands = new PartyCommands(repository, { generateId: sequence() });
  const queries = new PartyQueries(repository);

  await commands.create(
    partyInput({ taxCondition: "responsable-inscripto", roles: ["customer", "supplier"] }),
  );
  await commands.create(
    partyInput({
      name: "Beta S.A.",
      taxId: { type: "CI", value: "11111111" },
      roles: ["supplier"],
    }),
  );
  await commands.create(
    partyInput({
      name: "acme norte",
      taxId: { type: "CI", value: "12345672" },
      addresses: [address({ line1: "Calle 2", isPrimary: true })],
    }),
  );

  const updated = await commands.update(
    "party-1",
    {
      name: "Acme Uruguay S.A.",
      taxCondition: null,
      contactPhone: "+598 2400 0000",
    },
    1,
  );
  const inactive = await commands.deactivate("party-2", 1);

  const byName = await queries.search({ name: "acme", includeInactive: true });
  const byTaxId = await queries.search({ taxId: { type: "CI", value: "1.111.111-1" } });
  const byRole = await queries.search({ role: "supplier", includeInactive: true });
  const activeCustomers = await queries.search({ role: "customer" });
  const firstPage = await queries.search({ includeInactive: true, limit: 2 });
  const secondPage = await queries.search({
    includeInactive: true,
    limit: 2,
    cursor: firstPage.nextCursor,
  });
  const snapshots = await queries.snapshots(["party-3", "party-1"]);
  const state = await repository.stateOf((await queries.byId("party-1")).party.id);

  const duplicateIdError = await failureName(() =>
    repository.insert(
      state.party.update({ taxId: FiscalIdentification.create({ type: "CI", value: "22222222" }) }),
    ),
  );
  const staleRevisionError = await failureName(() =>
    repository.update(state.party.withActive(false), state.revision - 1),
  );
  const staleFormError = await failureName(() =>
    commands.update("party-1", { name: "Old form" }, state.revision - 1),
  );

  let duplicateName = null;
  try {
    await commands.create(partyInput({ taxId: { type: "RUT", value: "21.100.342.001-7" } }));
  } catch (error) {
    duplicateName = error.name;
  }

  return {
    updated: updated.name,
    inactive: inactive.active,
    byNameIds: byName.items.map((party) => party.id.value),
    byTaxIdIds: byTaxId.items.map((party) => party.id.value),
    byRoleIds: byRole.items.map((party) => party.id.value),
    activeCustomerIds: activeCustomers.items.map((party) => party.id.value),
    firstPageIds: firstPage.items.map((party) => party.id.value),
    firstPageHasCursor: firstPage.nextCursor !== null,
    secondPageIds: secondPage.items.map((party) => party.id.value),
    secondPageCursor: secondPage.nextCursor,
    snapshots: snapshots.map((snapshot) => JSON.stringify(snapshot)),
    duplicateName,
    duplicateIdError,
    staleRevisionError,
    staleFormError,
  };
}

async function failureName(action) {
  try {
    await action();
    return null;
  } catch (error) {
    return error.name;
  }
}

test("repository: Postgres behaves like the memory adapter for commands, search and snapshots", async () => {
  await withDatabase(async (_admin, app) => {
    const memory = await scenario(new InMemoryPartyRepository());
    const postgres = await scenario(new PostgresPartyRepository(app, { companyId: "company-a" }));
    assert.deepEqual(postgres, memory);
  });
});

test("repository: duplicate tax id under concurrency lets one party win and rejects the other", async () => {
  await withDatabase(async (_admin, app) => {
    const repository = new PostgresPartyRepository(app, { companyId: "company-a" });
    const commands = new PartyCommands(repository, { generateId: sequence("race") });
    const queries = new PartyQueries(repository);

    const results = await Promise.allSettled([
      commands.create(partyInput()),
      commands.create(partyInput()),
    ]);

    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason instanceof PartyApplicationError, true);
    assert.equal(rejected[0].reason.name, "PartyTaxIdTakenError");

    const stored = await queries.search({ taxId: { type: "RUT", value: "211003420017" } });
    assert.equal(stored.items.length, 1);
  });
});

test("repository: cursor order matches the memory adapter for case and non-ASCII ids", async () => {
  const ids = ["party-b", "party-A", "party-a", "party-á", "party-ｚ", "party-😀"];
  const taxes = ["12345672", "22222222", "11111111", "33333333", "44444444", "55555555"];

  async function pages(repository) {
    let index = 0;
    const commands = new PartyCommands(repository, {
      generateId: () => {
        const id = ids[index];
        index += 1;
        if (id === undefined) throw new Error("test id sequence exhausted");
        return id;
      },
    });
    const queries = new PartyQueries(repository);

    for (const value of taxes) {
      await commands.create(partyInput({ taxId: { type: "CI", value } }));
    }

    const collected = [];
    let cursor = null;
    do {
      const page = await queries.search({ limit: 2, cursor });
      collected.push(page.items.map((party) => party.id.value));
      cursor = page.nextCursor;
    } while (cursor !== null);
    return collected;
  }

  await withDatabase(async (_admin, app) => {
    const memory = await pages(new InMemoryPartyRepository());
    const postgres = await pages(new PostgresPartyRepository(app, { companyId: "company-a" }));

    assert.deepEqual(postgres, memory);
    assert.deepEqual(memory, [
      ["party-A", "party-a"],
      ["party-b", "party-á"],
      ["party-ｚ", "party-😀"],
    ]);
  });
});

test("repository: two simultaneous updates with the same expected revision let one win", async () => {
  await withDatabase(async (_admin, app) => {
    const repository = new PostgresPartyRepository(app, { companyId: "company-a" });
    const commands = new PartyCommands(repository, { generateId: () => "race-update" });
    const queries = new PartyQueries(repository);

    await commands.create(partyInput({ name: "Original" }));
    const { revision } = await queries.byId("race-update");
    const results = await Promise.allSettled([
      commands.update("race-update", { name: "Writer A" }, revision),
      commands.update("race-update", { name: "Writer B" }, revision),
    ]);

    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.name, "PartyStaleError");

    const state = await queries.byId("race-update");
    assert.equal(state.revision, revision + 1);
    assert.equal(state.party.name, fulfilled[0].value.name);
  });
});

test("repository: searches accented names like the memory adapter", async () => {
  const names = ["ÁLVARO", "MUÑOZ", "PÉREZ"];
  const taxes = ["12345672", "22222222", "11111111"];

  async function found(repository) {
    let index = 0;
    const commands = new PartyCommands(repository, {
      generateId: () => {
        index += 1;
        return `party-${index}`;
      },
    });
    const queries = new PartyQueries(repository);
    for (const [position, name] of names.entries()) {
      const value = taxes[position];
      if (value === undefined) throw new Error("test tax sequence exhausted");
      await commands.create(
        partyInput({ name, taxId: { type: "CI", value }, roles: ["customer"] }),
      );
    }

    const searches = ["alvaro", "ALVARO", "Álvaro", "munoz", "MUÑOZ", "perez", "Pérez"];
    return Promise.all(
      searches.map(async (name) =>
        (await queries.search({ name })).items.map((party) => party.name),
      ),
    );
  }

  await withDatabase(async (_admin, app) => {
    const memory = await found(new InMemoryPartyRepository());
    const postgres = await found(new PostgresPartyRepository(app, { companyId: "company-a" }));

    assert.deepEqual(postgres, memory);
    assert.deepEqual(memory, [
      ["ÁLVARO"],
      ["ÁLVARO"],
      ["ÁLVARO"],
      ["MUÑOZ"],
      ["MUÑOZ"],
      ["PÉREZ"],
      ["PÉREZ"],
    ]);
  });
});

test("repository: RLS isolates companies on a reused connection, across rollback and with the real role", async () => {
  const admin = poolFor(adminUrl);
  const app = poolFor(appUrl(), { max: 1 });
  try {
    await prepareSchema(admin);
    const repoA = new PostgresPartyRepository(app, { companyId: "company-a" });
    const repoB = new PostgresPartyRepository(app, { companyId: "company-b" });
    const queriesA = new PartyQueries(repoA);
    const queriesB = new PartyQueries(repoB);
    const commandsA = new PartyCommands(repoA, { generateId: sequence("a") });
    const commandsB = new PartyCommands(repoB, { generateId: sequence("b") });

    // La misma identificacion fiscal puede existir en dos empresas distintas.
    await commandsA.create(partyInput({ name: "Empresa A" }));
    await commandsB.create(partyInput({ name: "Empresa B" }));

    assert.deepEqual(
      (await queriesA.search({ includeInactive: true })).items.map((party) => party.name),
      ["Empresa A"],
    );
    assert.deepEqual(
      (await queriesB.search({ includeInactive: true })).items.map((party) => party.name),
      ["Empresa B"],
    );
    assert.equal((await queriesA.byId("a-1")).party.name, "Empresa A");
    assert.equal((await queriesB.byId("b-1")).party.name, "Empresa B");
    assert.equal(await repoA.findById((await queriesB.byId("b-1")).party.id), null);

    // Un comando de la empresa A no puede actualizar un tercero de la empresa B.
    await assert.rejects(commandsA.update("b-1", { name: "Hacked" }, 1), (error) => {
      assert.equal(error.name, "PartyNotFoundError");
      return true;
    });
    assert.equal((await queriesB.byId("b-1")).party.name, "Empresa B");

    // Si la transaccion hace rollback con el ambito fijado, la conexion vuelve al pool sin residuo.
    const client = await app.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('app.company_id', $1, true)", ["company-a"]);
      const seen = await client.query("select count(*)::int as count from party.party");
      assert.equal(seen.rows[0].count, 1);
      await client.query("rollback");
    } finally {
      client.release();
    }
    assert.deepEqual(
      (await queriesB.search({ includeInactive: true })).items.map((party) => party.name),
      ["Empresa B"],
    );
    assert.equal((await queriesA.search({ name: "Empresa B" })).items.length, 0);

    // Sin contexto de empresa la politica deniega por defecto y la escritura se rechaza.
    const probe = await app.connect();
    try {
      const withoutContext = await probe.query("select count(*)::int as count from party.party");
      assert.equal(withoutContext.rows[0].count, 0);
      await assert.rejects(
        probe.query(
          `insert into party.party (company_id, id, kind, name, tax_id_type, tax_id_value, addresses, roles)
           values ('company-a', 'x', 'person', 'X', 'CI', '11111111', '[]'::jsonb, '["customer"]'::jsonb)`,
        ),
        (error) => {
          assert.equal(error.code, "42501");
          return true;
        },
      );
    } finally {
      probe.release();
    }

    // Con el ambito de A, escribir una fila de B se rechaza por WITH CHECK.
    const cross = await app.connect();
    try {
      await cross.query("begin");
      await cross.query("select set_config('app.company_id', $1, true)", ["company-a"]);
      await assert.rejects(
        cross.query(
          `insert into party.party (company_id, id, kind, name, tax_id_type, tax_id_value, addresses, roles)
           values ('company-b', 'x', 'person', 'X', 'CI', '11111111', '[]'::jsonb, '["customer"]'::jsonb)`,
        ),
        (error) => {
          assert.equal(error.code, "42501");
          return true;
        },
      );
      await cross.query("rollback");
    } finally {
      cross.release();
    }

    // El rol de la aplicacion no es owner ni tiene BYPASSRLS.
    const role = await admin.query(
      "select rolbypassrls, rolsuper, current_user as owner from pg_roles where rolname = 'party_app'",
    );
    assert.equal(role.rows[0].rolbypassrls, false);
    assert.equal(role.rows[0].rolsuper, false);
    const owner = await admin.query(
      "select tableowner from pg_tables where schemaname = 'party' and tablename = 'party'",
    );
    assert.equal(owner.rows[0].tableowner, role.rows[0].owner);
    assert.notEqual(owner.rows[0].tableowner, "party_app");
  } finally {
    await app.end();
    await admin.end();
  }
});

test("repository: shared transaction mode joins the host unit of work", async () => {
  await withDatabase(async (_admin, app) => {
    const client = await app.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('app.company_id', $1, true)", ["company-a"]);
      const repository = PostgresPartyRepository.onTransaction(client, { companyId: "company-a" });
      const commands = new PartyCommands(repository, { generateId: () => "tx-1" });
      const queries = new PartyQueries(repository);

      await commands.create(partyInput({ name: "Transaction Party" }));
      assert.equal((await queries.byId("tx-1")).party.name, "Transaction Party");
      await client.query("rollback");

      const outside = new PostgresPartyRepository(app, { companyId: "company-a" });
      await assert.rejects(new PartyQueries(outside).byId("tx-1"), (error) => {
        assert.equal(error.name, "PartyNotFoundError");
        return true;
      });

      await client.query("begin");
      await client.query("select set_config('app.company_id', $1, true)", ["company-a"]);
      await commands.create(
        partyInput({ name: "Committed Party", taxId: { type: "CI", value: "11111111" } }),
      );
      await client.query("commit");
      assert.equal((await new PartyQueries(outside).byId("tx-1")).party.name, "Committed Party");
    } finally {
      client.release();
    }

    // Un contexto de empresa distinto al del adaptador no se acepta en la transaccion compartida.
    const mismatched = await app.connect();
    try {
      await mismatched.query("begin");
      await mismatched.query("select set_config('app.company_id', $1, true)", ["company-b"]);
      const repository = PostgresPartyRepository.onTransaction(mismatched, {
        companyId: "company-a",
      });
      await assert.rejects(new PartyQueries(repository).byId("tx-1"), (error) => {
        assert.ok(error instanceof PartyPostgresError);
        assert.equal(error.name, "InvalidCompanyScopeError");
        return true;
      });
      await mismatched.query("rollback");
    } finally {
      mismatched.release();
    }
  });
});

test("repository: rejects an empty company scope", () => {
  const app = poolFor(appUrl());
  try {
    assert.throws(
      () => new PostgresPartyRepository(app, { companyId: "   " }),
      (error) => {
        assert.ok(error instanceof PartyPostgresError);
        assert.equal(error.name, "InvalidCompanyScopeError");
        return true;
      },
    );
  } finally {
    void app.end();
  }
});
