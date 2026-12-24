import test from "node:test";
import assert from "node:assert/strict";
import { adminUrl, appUrl, poolFor, prepareSchema } from "./support/database.mjs";

const POLICY_INSERT = `insert into warranty.policies
  (company_id, id, name, description, direction, starts_on, term_length, term_unit,
   coverage, replacement_policy, active, version)
  values ($1, $2, $3, 'Cobertura', 'issued', 'invoice', 12, 'month',
          '{"description":"Base","inclusions":[],"exclusions":[]}'::jsonb, 'remaining', true, $4)`;

const ASSIGNMENT_INSERT = `insert into warranty.policy_assignments
  (company_id, id, policy_id, sellable_id, counterparty_id, active)
  values ($1, $2, $3, $4, $5, true)`;

const SNAPSHOT_INSERT = `insert into warranty.policy_snapshots
  (company_id, policy_id, policy_version, schema_version, name, description, direction,
   starts_on, term_length, term_unit, coverage, replacement_policy, tracking)
  values ($1, $2, $3, 1, 'Base', 'Cobertura', 'issued', 'invoice', 12, 'month',
          '{"description":"Base","inclusions":[],"exclusions":[]}'::jsonb, 'remaining', $4)`;

async function withSchema(run) {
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

async function withCompany(app, companyId, work) {
  const client = await app.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.company_id', $1, true)", [companyId]);
    const result = await work(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function expectSqlError(client, sql, values, check) {
  await client.query("savepoint expected_error");
  try {
    await assert.rejects(client.query(sql, values), check);
  } finally {
    await client.query("rollback to savepoint expected_error");
  }
}

test("constraints: composite keys, logical assignment uniqueness and cross-company FK", async () => {
  await withSchema(async (_admin, app) => {
    await withCompany(app, "company-a", async (client) => {
      await client.query(POLICY_INSERT, ["company-a", "policy-1", "Base", 1]);
      await expectSqlError(
        client,
        POLICY_INSERT,
        ["company-a", "policy-1", "Duplicate", 1],
        (error) => {
          assert.equal(error.code, "23505");
          assert.equal(error.constraint, "policies_pkey");
          return true;
        },
      );

      await client.query(ASSIGNMENT_INSERT, [
        "company-a",
        "assignment-general",
        "policy-1",
        "sellable-1",
        null,
      ]);
      await expectSqlError(
        client,
        ASSIGNMENT_INSERT,
        ["company-a", "assignment-general-2", "policy-1", "sellable-1", null],
        (error) => {
          assert.equal(error.code, "23505");
          assert.equal(error.constraint, "policy_assignments_logical_key");
          return true;
        },
      );
      await client.query(ASSIGNMENT_INSERT, [
        "company-a",
        "assignment-specific",
        "policy-1",
        "sellable-1",
        "counterparty-1",
      ]);
      await expectSqlError(
        client,
        ASSIGNMENT_INSERT,
        ["company-a", "assignment-specific-2", "policy-1", "sellable-1", "counterparty-1"],
        (error) => {
          assert.equal(error.code, "23505");
          assert.equal(error.constraint, "policy_assignments_logical_key");
          return true;
        },
      );
      await client.query(ASSIGNMENT_INSERT, [
        "company-a",
        "assignment-other-counterparty",
        "policy-1",
        "sellable-1",
        "counterparty-2",
      ]);
      await expectSqlError(
        client,
        ASSIGNMENT_INSERT,
        ["company-a", "assignment-missing-policy", "missing-policy", "sellable-1", null],
        (error) => {
          assert.equal(error.code, "23503");
          assert.equal(error.constraint, "policy_assignments_policy_fk");
          return true;
        },
      );
      await client.query(SNAPSHOT_INSERT, ["company-a", "policy-1", 1, "quantity"]);
      await client.query(SNAPSHOT_INSERT, ["company-a", "policy-1", 1, "unit"]);
      await expectSqlError(
        client,
        SNAPSHOT_INSERT,
        ["company-a", "policy-1", 1, "unit"],
        (error) => {
          assert.equal(error.code, "23505");
          assert.equal(error.constraint, "policy_snapshots_pkey");
          return true;
        },
      );
      const snapshotRows = await client.query(
        `select tracking from warranty.policy_snapshots
          where company_id = 'company-a' and policy_id = 'policy-1' and policy_version = 1
          order by tracking`,
      );
      assert.deepEqual(snapshotRows.rows, [{ tracking: "quantity" }, { tracking: "unit" }]);
    });

    await withCompany(app, "company-b", async (client) => {
      await client.query(POLICY_INSERT, ["company-b", "policy-1", "Empresa B", 1]);
      await client.query(POLICY_INSERT, ["company-b", "policy-b", "Empresa B 2", 1]);
    });

    await withCompany(app, "company-a", async (client) => {
      // El id de politica existe en otra empresa, pero la FK compuesta no encuentra (company-a, policy-b).
      await expectSqlError(
        client,
        ASSIGNMENT_INSERT,
        ["company-a", "assignment-cross", "policy-b", "sellable-1", null],
        (error) => {
          assert.equal(error.code, "23503");
          assert.equal(error.constraint, "policy_assignments_policy_fk");
          return true;
        },
      );
      await expectSqlError(
        client,
        SNAPSHOT_INSERT,
        ["company-a", "policy-b", 1, "quantity"],
        (error) => {
          assert.equal(error.code, "23503");
          assert.equal(error.constraint, "policy_snapshots_policy_fk");
          return true;
        },
      );
      // Escribir una fila con company_id ajeno en el contexto de A lo rechaza RLS WITH CHECK.
      await expectSqlError(
        client,
        POLICY_INSERT,
        ["company-b", "policy-forged", "Forged", 1],
        (error) => {
          assert.equal(error.code, "42501");
          return true;
        },
      );
    });
  });
});

test("constraints: policy versions stay monotonic and snapshots stay immutable", async () => {
  await withSchema(async (_admin, app) => {
    await withCompany(app, "company-a", async (client) => {
      await client.query(POLICY_INSERT, ["company-a", "policy-1", "Base", 2]);

      await expectSqlError(
        client,
        "update warranty.policies set version = 1 where id = 'policy-1'",
        [],
        (error) => {
          assert.equal(error.code, "23514");
          assert.match(error.message, /policy version/);
          return true;
        },
      );
      await expectSqlError(
        client,
        "update warranty.policies set version = 4 where id = 'policy-1'",
        [],
        (error) => {
          assert.equal(error.code, "23514");
          assert.match(error.message, /policy version/);
          return true;
        },
      );
      await expectSqlError(
        client,
        "update warranty.policies set id = 'policy-2' where id = 'policy-1'",
        [],
        (error) => {
          assert.equal(error.code, "23514");
          assert.match(error.message, /identity/);
          return true;
        },
      );
      await expectSqlError(
        client,
        "update warranty.policies set active = false where id = 'policy-1'",
        [],
        (error) => {
          assert.equal(error.code, "23514");
          assert.match(error.message, /active change/);
          return true;
        },
      );
      await client.query(
        "update warranty.policies set version = 3, active = false where id = 'policy-1'",
      );
      await client.query(
        "update warranty.policies set version = 4, active = true where id = 'policy-1'",
      );

      const current = await client.query(
        "select version, active from warranty.policies where id = 'policy-1'",
      );
      assert.deepEqual(current.rows, [{ version: 4, active: true }]);

      await client.query(SNAPSHOT_INSERT, ["company-a", "policy-1", 3, "quantity"]);
      await expectSqlError(
        client,
        "update warranty.policy_snapshots set name = 'Mutated' where policy_id = 'policy-1'",
        [],
        (error) => {
          assert.match(error.message, /immutable/);
          return true;
        },
      );
      await expectSqlError(
        client,
        "delete from warranty.policy_snapshots where policy_id = 'policy-1'",
        [],
        (error) => {
          assert.match(error.message, /immutable/);
          return true;
        },
      );
    });
  });
});
