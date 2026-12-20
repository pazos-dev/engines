import test from "node:test";
import assert from "node:assert/strict";
import { PricingCommands, PricingQueries } from "@pazos-dev/pricing-core";
import { PostgresPricingRepository } from "../dist/index.js";
import { appRole } from "./support/database.mjs";
import { UYU, amount, instant, sequence, withDatabase } from "./support/fixtures.mjs";

function commandsFor(repository, prefix) {
  return new PricingCommands(repository, { generateId: sequence(prefix) });
}

function queriesFor(repository) {
  return new PricingQueries(repository, {
    defaultCurrency: new Map([
      ["company-a", UYU],
      ["company-b", UYU],
    ]),
  });
}

test("RLS: isolates companies on a reused pool connection across reads and writes", async () => {
  await withDatabase(
    async (admin, app) => {
      const repoA = new PostgresPricingRepository(app, { companyId: "company-a" });
      const repoB = new PostgresPricingRepository(app, { companyId: "company-b" });
      const commandsA = commandsFor(repoA, "a");
      const commandsB = commandsFor(repoB, "b");
      const queriesA = queriesFor(repoA);
      const queriesB = queriesFor(repoB);

      await commandsA.createPriceList({ id: "list-1", name: "Empresa A" });
      await commandsB.createPriceList({ id: "list-1", name: "Empresa B" });
      await commandsA.addPrice({
        id: "entry-a",
        listId: "list-1",
        sellableId: "variant-1",
        amount: amount("10.00"),
        validFrom: instant("2026-01-01T00:00:00.000Z"),
      });
      await commandsB.addPrice({
        id: "entry-b",
        listId: "list-1",
        sellableId: "variant-1",
        amount: amount("20.00"),
        validFrom: instant("2026-01-01T00:00:00.000Z"),
      });

      // Alternancia sobre una misma conexion del pool (max: 1).
      assert.deepEqual(
        (await queriesA.listPriceLists()).map((list) => list.name),
        ["Empresa A"],
      );
      assert.deepEqual(
        (await queriesB.listPriceLists()).map((list) => list.name),
        ["Empresa B"],
      );
      assert.deepEqual(
        (await queriesA.listPriceLists()).map((list) => list.name),
        ["Empresa A"],
      );
      const resolvedA = await queriesA.resolve(
        "list-1",
        "variant-1",
        instant("2026-01-15T00:00:00.000Z"),
      );
      const resolvedB = await queriesB.resolve(
        "list-1",
        "variant-1",
        instant("2026-01-15T00:00:00.000Z"),
      );
      assert.equal(resolvedA.amount.toDecimal(), "10.00");
      assert.equal(resolvedB.amount.toDecimal(), "20.00");

      // Un id de otra empresa se comporta como inexistente.
      assert.equal(await repoA.priceEntries.findById("entry-b"), null);
      await assert.rejects(
        commandsA.closePrice("entry-b", instant("2026-02-01T00:00:00.000Z")),
        (error) => {
          assert.equal(error.name, "PriceEntryNotFoundError");
          assert.equal(error.code, "PRICE_ENTRY_NOT_FOUND");
          return true;
        },
      );
      assert.equal((await repoB.priceEntries.findById("entry-b")).isOpen, true);

      // Lectura sin contexto: cero filas en todas las tablas de negocio.
      const probe = await app.connect();
      try {
        for (const table of [
          "pricing.price_lists",
          "pricing.price_entries",
          "pricing.offers",
          "pricing.idempotency_keys",
        ]) {
          const counted = await probe.query(`select count(*)::int as count from ${table}`);
          assert.equal(counted.rows[0].count, 0, `${table} without context`);
        }
        await assert.rejects(
          probe.query(
            "insert into pricing.price_lists (company_id, id, name) values ('company-a', 'x', 'X')",
          ),
          (error) => {
            assert.equal(error.code, "42501");
            return true;
          },
        );
      } finally {
        probe.release();
      }

      // Contexto de A: insertar una fila de B se rechaza por WITH CHECK.
      const cross = await app.connect();
      try {
        await cross.query("begin");
        await cross.query("select set_config('app.company_id', $1, true)", ["company-a"]);
        await cross.query("savepoint expected_error");
        await assert.rejects(
          cross.query(
            "insert into pricing.price_lists (company_id, id, name) values ('company-b', 'x', 'X')",
          ),
          (error) => {
            assert.equal(error.code, "42501");
            return true;
          },
        );
        await cross.query("rollback to savepoint expected_error");
        await assert.rejects(
          cross.query(
            `insert into pricing.idempotency_keys
               (company_id, scope, operation, key, request_fingerprint, status)
             values ('company-b', 'company-b', 'add-price', 'k', 'f', 'in_progress')`,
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

      // Alternancia despues de un rollback: no queda ambito residual.
      const rollback = await app.connect();
      try {
        await rollback.query("begin");
        await rollback.query("select set_config('app.company_id', $1, true)", ["company-a"]);
        const seen = await rollback.query("select count(*)::int as count from pricing.price_lists");
        assert.equal(seen.rows[0].count, 1);
        await rollback.query("rollback");
      } finally {
        rollback.release();
      }
      assert.deepEqual(
        (await queriesB.listPriceLists()).map((list) => list.name),
        ["Empresa B"],
      );
      assert.deepEqual(
        (await queriesA.listPriceLists()).map((list) => list.name),
        ["Empresa A"],
      );

      // Roles: el rol de aplicacion no es owner ni tiene BYPASSRLS.
      const role = await admin.query(
        `select rolbypassrls, rolsuper, current_user as owner
           from pg_roles where rolname = $1`,
        [appRole],
      );
      assert.equal(role.rows[0].rolbypassrls, false);
      assert.equal(role.rows[0].rolsuper, false);
      for (const table of ["price_lists", "price_entries", "offers", "idempotency_keys"]) {
        const owner = await admin.query(
          "select tableowner from pg_tables where schemaname = 'pricing' and tablename = $1",
          [table],
        );
        assert.equal(owner.rows[0].tableowner, role.rows[0].owner);
        assert.notEqual(owner.rows[0].tableowner, appRole);
      }
    },
    { appOptions: { max: 1 } },
  );
});

test("RLS: a background job uses the company stored in its job row", async () => {
  await withDatabase(async (admin, app) => {
    const repoA = new PostgresPricingRepository(app, { companyId: "company-a" });
    const repoB = new PostgresPricingRepository(app, { companyId: "company-b" });
    await commandsFor(repoA, "a").createPriceList({ id: "list-job", name: "Job A" });
    await commandsFor(repoB, "b").createPriceList({ id: "list-job", name: "Job B" });

    await admin.query(
      `insert into public.pricing_test_jobs (job_id, company_id)
       values ('job-a', 'company-a'), ('job-b', 'company-b')`,
    );

    for (const [jobId, expected] of [
      ["job-a", "Job A"],
      ["job-b", "Job B"],
    ]) {
      const job = await app.query(
        "select job_id, company_id from public.pricing_test_jobs where job_id = $1",
        [jobId],
      );
      assert.equal(job.rows.length, 1);
      const scope = { companyId: job.rows[0].company_id };
      const repository = new PostgresPricingRepository(app, scope);
      const names = (await queriesFor(repository).listPriceLists()).map((list) => list.name);
      assert.deepEqual(names, [expected]);
    }
  });
});

test("RLS: cross-company composite foreign key is enforced for the application role", async () => {
  await withDatabase(async (_admin, app) => {
    const repoB = new PostgresPricingRepository(app, { companyId: "company-b" });
    await commandsFor(repoB, "b").createPriceList({ id: "list-b", name: "B" });

    const client = await app.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('app.company_id', $1, true)", ["company-a"]);
      await assert.rejects(
        client.query(
          `insert into pricing.price_entries
             (company_id, id, list_id, sellable_id, amount_minor_units, currency_code,
              currency_scale, valid_from, origin)
           values ('company-a', 'entry-cross', 'list-b', 'variant-1', 1000, 'UYU', 2, now(), 'list')`,
        ),
        (error) => {
          assert.equal(error.code, "23503");
          assert.equal(error.constraint, "price_entries_list_fk");
          return true;
        },
      );
      await client.query("rollback");
    } finally {
      client.release();
    }
  });
});
