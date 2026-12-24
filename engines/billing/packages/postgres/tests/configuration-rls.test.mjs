import test from "node:test";
import assert from "node:assert/strict";

import { BillingDb } from "../dist/index.js";
import { appRole, appUrl, withDatabase } from "./support/database.mjs";
import { V1_FROM, databaseFor, definition, scope } from "./support/configuration.mjs";

test("configuration: RLS denies empty scope, cross-company writes and foreign rows", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const b = scope("company-b");

    await db.unitOfWork.run(a, () =>
      db.taxDefinitions.register(definition({ id: "tax-a", version: 1, validFrom: V1_FROM })),
    );
    await db.unitOfWork.run(b, () =>
      db.taxDefinitions.register(definition({ id: "tax-b", version: 1, validFrom: V1_FROM })),
    );

    const probe = await app.connect();
    try {
      for (const table of ["billing.tax_definitions", "billing.rounding_policies"]) {
        const counted = await probe.query(`select count(*)::int as count from ${table}`);
        assert.equal(counted.rows[0].count, 0, `${table} without context`);
      }
      await assert.rejects(
        probe.query(
          `insert into billing.rounding_policies
             (company_id, document_type, rounding_mode, tax_timing)
           values ('company-a', 'invoice', 'HALF_UP', 'per-line')`,
        ),
        (error) => error.code === "42501",
      );
    } finally {
      probe.release();
    }

    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          db.session.query(
            `insert into billing.tax_definitions
               (company_id, id, code, name, rate, purchase_treatment, valid_from, valid_until, version)
             values ('company-b', 'cross', 'X', 'X', 0.1, 'credit', now(), null, 1)`,
          ),
        ),
      (error) => error.code === "42501",
    );

    await assert.rejects(
      () => db.taxDefinitions.list(),
      (error) => {
        assert.equal(error.name, "CompanyScopeRequiredError");
        return true;
      },
    );
    await assert.rejects(
      () => db.roundingPolicies.find("invoice"),
      (error) => {
        assert.equal(error.name, "CompanyScopeRequiredError");
        return true;
      },
    );

    const isolated = await db.unitOfWork.run(a, () => db.taxDefinitions.list());
    assert.deepEqual(
      isolated.map((entry) => entry.id),
      ["tax-a"],
    );
    const isolatedB = await db.unitOfWork.run(b, () => db.taxDefinitions.list());
    assert.deepEqual(
      isolatedB.map((entry) => entry.id),
      ["tax-b"],
    );

    const role = await admin.query(
      "select rolsuper, rolbypassrls from pg_roles where rolname = $1",
      [appRole],
    );
    assert.equal(role.rows[0].rolsuper, false);
    assert.equal(role.rows[0].rolbypassrls, false);
    for (const table of ["tax_definitions", "rounding_policies"]) {
      const owner = await admin.query(
        "select tableowner from pg_tables where schemaname = 'billing' and tablename = $1",
        [table],
      );
      assert.notEqual(owner.rows[0].tableowner, appRole);
    }

    const owned = BillingDb.connect({ connectionString: appUrl() });
    await owned.unitOfWork.run(a, async () => {
      assert.equal((await owned.taxDefinitions.list()).length, 1);
    });
    await owned.close();
  });
});
