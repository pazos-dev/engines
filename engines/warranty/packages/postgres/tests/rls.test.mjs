import test from "node:test";
import assert from "node:assert/strict";
import { AssignmentCommands, PolicyCommands, PolicyQueries } from "../../core/dist/internal.js";
import { PostgresWarrantyPolicyStore } from "../dist/index.js";
import { appRole, withDatabase } from "./support/database.mjs";

function createIds(prefix = "id") {
  let next = 0;
  return {
    newId() {
      next += 1;
      return `${prefix}-${next}`;
    },
  };
}

function commandsFor(store, prefix) {
  return {
    policies: new PolicyCommands(store, { idGenerator: createIds(prefix) }),
    assignments: new AssignmentCommands(store, { idGenerator: createIds(`${prefix}-assignment`) }),
    queries: new PolicyQueries(store),
  };
}

function createPolicyInput(overrides = {}) {
  return {
    name: "Standard 12 months",
    description: "Cobertura base",
    direction: "issued",
    startsOn: "invoice",
    term: { length: 12, unit: "month" },
    coverage: {
      description: "Falla mecanica cubierta",
      inclusions: ["Repuesto"],
      exclusions: ["Golpe"],
    },
    replacementPolicy: "remaining",
    ...overrides,
  };
}

test("RLS: isolates companies on a reused pool connection across reads and writes", async () => {
  await withDatabase(
    async (admin, app) => {
      const repoA = new PostgresWarrantyPolicyStore(app, { companyId: "company-a" });
      const repoB = new PostgresWarrantyPolicyStore(app, { companyId: "company-b" });
      const companyA = commandsFor(repoA, "a");
      const companyB = commandsFor(repoB, "b");

      await companyA.policies.createPolicy(
        createPolicyInput({ id: "shared-id", name: "Empresa A" }),
      );
      await companyB.policies.createPolicy(
        createPolicyInput({ id: "shared-id", name: "Empresa B" }),
      );
      await companyA.policies.createPolicy(createPolicyInput({ id: "only-a", name: "Solo A" }));
      await companyB.policies.createPolicy(createPolicyInput({ id: "only-b", name: "Solo B" }));
      await companyA.assignments.assignPolicy({
        id: "assignment-a",
        policyId: "shared-id",
        sellableId: "sellable-1",
      });
      await companyB.assignments.assignPolicy({
        id: "assignment-b",
        policyId: "shared-id",
        sellableId: "sellable-1",
      });
      await companyA.policies.createPolicySnapshot({
        policyId: "shared-id",
        tracking: "quantity",
      });
      await companyB.policies.createPolicySnapshot({
        policyId: "shared-id",
        tracking: "unit",
      });

      // Alternancia sobre una misma conexion del pool (max: 1).
      assert.deepEqual(
        (await companyA.queries.listPolicies()).map((policy) => policy.name),
        ["Solo A", "Empresa A"],
      );
      assert.deepEqual(
        (await companyB.queries.listPolicies()).map((policy) => policy.name),
        ["Solo B", "Empresa B"],
      );
      assert.deepEqual(
        (await companyA.queries.listPolicies()).map((policy) => policy.name),
        ["Solo A", "Empresa A"],
      );
      assert.equal(await companyA.queries.getPolicy("only-b"), null);
      assert.equal(await companyB.queries.getPolicy("only-a"), null);
      assert.equal(
        (
          await companyA.queries.getPolicySnapshot({
            policyId: "shared-id",
            policyVersion: 1,
            tracking: "quantity",
          })
        )?.tracking,
        "quantity",
      );
      assert.equal(
        (
          await companyB.queries.getPolicySnapshot({
            policyId: "shared-id",
            policyVersion: 1,
            tracking: "unit",
          })
        )?.tracking,
        "unit",
      );

      // Un id de otra empresa se comporta como inexistente.
      await assert.rejects(companyA.policies.deactivatePolicy("only-b"), (error) => {
        assert.equal(error.name, "PolicyNotFoundError");
        return true;
      });
      await assert.rejects(
        companyA.assignments.assignPolicy({ policyId: "only-b", sellableId: "sellable-2" }),
        (error) => {
          assert.equal(error.name, "PolicyNotFoundError");
          return true;
        },
      );
      assert.equal((await companyB.queries.getPolicy("only-b")).active, true);

      // Lectura sin contexto: cero filas en todas las tablas de negocio.
      const probe = await app.connect();
      try {
        for (const table of [
          "warranty.policies",
          "warranty.policy_assignments",
          "warranty.policy_snapshots",
        ]) {
          const counted = await probe.query(`select count(*)::int as count from ${table}`);
          assert.equal(counted.rows[0].count, 0, `${table} without context`);
        }
        await assert.rejects(
          probe.query(
            `insert into warranty.policies
               (company_id, id, name, direction, starts_on, term_length, term_unit, coverage,
                replacement_policy, active, version)
             values ('company-a', 'x', 'X', 'issued', 'invoice', 12, 'month',
                     '{"description":"Base"}'::jsonb, 'remaining', true, 1)`,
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
            `insert into warranty.policies
               (company_id, id, name, direction, starts_on, term_length, term_unit, coverage,
                replacement_policy, active, version)
             values ('company-b', 'x', 'X', 'issued', 'invoice', 12, 'month',
                     '{"description":"Base"}'::jsonb, 'remaining', true, 1)`,
          ),
          (error) => {
            assert.equal(error.code, "42501");
            return true;
          },
        );
        await cross.query("rollback to savepoint expected_error");
        await assert.rejects(
          cross.query(
            `insert into warranty.policy_assignments
               (company_id, id, policy_id, sellable_id, counterparty_id, active)
             values ('company-b', 'x', 'only-b', 'sellable-1', null, true)`,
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
        const seen = await rollback.query("select count(*)::int as count from warranty.policies");
        assert.equal(seen.rows[0].count, 2);
        await rollback.query("rollback");
      } finally {
        rollback.release();
      }
      assert.deepEqual(
        (await companyB.queries.listPolicies()).map((policy) => policy.name),
        ["Solo B", "Empresa B"],
      );
      assert.deepEqual(
        (await companyA.queries.listPolicies()).map((policy) => policy.name),
        ["Solo A", "Empresa A"],
      );

      // Roles: el rol de aplicacion no es owner ni tiene BYPASSRLS.
      const role = await admin.query(
        `select rolbypassrls, rolsuper from pg_roles where rolname = $1`,
        [appRole],
      );
      assert.equal(role.rows[0].rolbypassrls, false);
      assert.equal(role.rows[0].rolsuper, false);
      for (const table of ["policies", "policy_assignments", "policy_snapshots"]) {
        const owner = await admin.query(
          "select tableowner from pg_tables where schemaname = 'warranty' and tablename = $1",
          [table],
        );
        assert.notEqual(owner.rows[0].tableowner, appRole);
      }
    },
    { max: 1 },
  );
});

test("RLS: a background job uses the company stored in its job row", async () => {
  await withDatabase(async (admin, app) => {
    const repoA = new PostgresWarrantyPolicyStore(app, { companyId: "company-a" });
    const repoB = new PostgresWarrantyPolicyStore(app, { companyId: "company-b" });
    await commandsFor(repoA, "a").policies.createPolicy(
      createPolicyInput({ id: "job-policy", name: "Job A" }),
    );
    await commandsFor(repoB, "b").policies.createPolicy(
      createPolicyInput({ id: "job-policy", name: "Job B" }),
    );

    await admin.query(
      `insert into public.warranty_test_jobs (job_id, company_id)
       values ('job-a', 'company-a'), ('job-b', 'company-b')`,
    );

    for (const [jobId, expected] of [
      ["job-a", "Job A"],
      ["job-b", "Job B"],
    ]) {
      const job = await app.query(
        "select job_id, company_id from public.warranty_test_jobs where job_id = $1",
        [jobId],
      );
      assert.equal(job.rows.length, 1);
      const store = new PostgresWarrantyPolicyStore(app, {
        companyId: job.rows[0].company_id,
      });
      const names = (await new PolicyQueries(store).listPolicies()).map((policy) => policy.name);
      assert.deepEqual(names, [expected]);
    }
  });
});
