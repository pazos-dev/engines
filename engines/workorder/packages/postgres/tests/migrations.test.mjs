import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  loadWorkOrderMigrations,
  rollbackLastWorkOrderMigration,
  runWorkOrderMigrations,
} from "../dist/index.js";
import { BUSINESS_TABLES, adminUrl, poolFor } from "./support/database.mjs";

async function withAdmin(work) {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists workorder cascade");
    await work(admin);
  } finally {
    await admin.end();
  }
}

async function tables(admin) {
  const { rows } = await admin.query(
    "select tablename from pg_tables where schemaname = 'workorder' order by tablename",
  );
  return rows.map((row) => `workorder.${row.tablename}`);
}

const expected = [...BUSINESS_TABLES, "workorder.schema_migrations"].toSorted();

test("migrations build the schema from scratch, once, even when run concurrently", async () => {
  await withAdmin(async (admin) => {
    const results = await Promise.all([
      runWorkOrderMigrations(admin),
      runWorkOrderMigrations(admin),
    ]);
    assert.deepEqual(results.map((result) => result.applied.length).toSorted(), [0, 1]);
    assert.deepEqual((await runWorkOrderMigrations(admin)).applied, []);
    assert.deepEqual(await tables(admin), expected);
    const policies = await admin.query(
      `select count(*)::int as total from pg_policies
        where schemaname = 'workorder' and qual like '%app.company_id%'
          and with_check like '%app.company_id%'`,
    );
    assert.equal(policies.rows[0].total, BUSINESS_TABLES.length);
    const ledger = await admin.query(
      "select version, name, checksum from workorder.schema_migrations",
    );
    const [first] = loadWorkOrderMigrations();
    assert.deepEqual(ledger.rows, [{ version: "0001", name: "init", checksum: first.checksum }]);
  });
});

test("down reverts and up applies again", async () => {
  await withAdmin(async (admin) => {
    await runWorkOrderMigrations(admin);
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0001");
    assert.deepEqual(await tables(admin), ["workorder.schema_migrations"]);
    assert.equal(await rollbackLastWorkOrderMigration(admin), null);
    assert.deepEqual((await runWorkOrderMigrations(admin)).applied, ["0001"]);
    assert.deepEqual(await tables(admin), expected);
  });
});

test("a changed or missing applied migration stops the runner", async () => {
  await withAdmin(async (admin) => {
    await runWorkOrderMigrations(admin);
    await admin.query("update workorder.schema_migrations set checksum = 'other'");
    await assert.rejects(runWorkOrderMigrations(admin), { code: "MIGRATION_CHECKSUM_MISMATCH" });
    await admin.query("insert into workorder.schema_migrations values ('9999','x','y',now(),'t')");
    await admin.query("delete from workorder.schema_migrations where version = '0001'");
    await assert.rejects(runWorkOrderMigrations(admin), { code: "MIGRATION_MISSING" });
  });
});

test("an invalid migration file is rejected", () => {
  const directory = mkdtempSync(join(tmpdir(), "workorder-migrations-"));
  try {
    cpSync(fileURLToPath(new URL("../migrations/", import.meta.url)), directory, {
      recursive: true,
    });
    assert.equal(loadWorkOrderMigrations(directory).length, 1);
    writeFileSync(join(directory, "bad.sql"), "select 1");
    assert.throws(() => loadWorkOrderMigrations(directory), { code: "MIGRATION_INVALID_FILE" });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
