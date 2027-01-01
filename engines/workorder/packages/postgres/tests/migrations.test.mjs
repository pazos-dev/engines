import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { MaterialCommands } from "@pazos-dev/workorder-core";

import {
  loadWorkOrderMigrations,
  rollbackLastWorkOrderMigration,
  runWorkOrderMigrations,
} from "../dist/index.js";
import { BUSINESS_TABLES, adminUrl, appRole, poolFor, withDatabase } from "./support/database.mjs";
import { postgresEnvironment, qty, scope } from "./support/environment.mjs";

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
    assert.deepEqual(results.map((result) => result.applied.length).toSorted(), [0, 11]);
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
    assert.deepEqual(
      ledger.rows.toSorted((a, b) => a.version.localeCompare(b.version)),
      loadWorkOrderMigrations().map(({ version, name, checksum }) => ({ version, name, checksum })),
    );
    assert.deepEqual(
      loadWorkOrderMigrations().map(({ version, name }) => `${version}_${name}`),
      [
        "0001_init",
        "0002_records_and_outbox",
        "0003_device_access",
        "0004_work_templates",
        "0005_time_tracking",
        "0006_appointments",
        "0007_preventive_plans",
        "0008_unique_item_origin",
        "0009_order_reentries",
        "0010_traceability",
        "0011_stocked_items",
      ],
    );
  });
});

test("down reverts and up applies again", async () => {
  await withAdmin(async (admin) => {
    await runWorkOrderMigrations(admin);
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0011");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0010");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0009");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0008");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0007");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0006");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0005");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0004");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0003");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0002");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0001");
    assert.deepEqual(await tables(admin), ["workorder.schema_migrations"]);
    assert.equal(await rollbackLastWorkOrderMigration(admin), null);
    assert.deepEqual((await runWorkOrderMigrations(admin)).applied, [
      "0001",
      "0002",
      "0003",
      "0004",
      "0005",
      "0006",
      "0007",
      "0008",
      "0009",
      "0010",
      "0011",
    ]);
    assert.deepEqual(await tables(admin), expected);
  });
});

test("0002 upgrades a schema that already holds orders", async () => {
  await withAdmin(async (admin) => {
    await runWorkOrderMigrations(admin);
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0011");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0010");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0009");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0008");
    await rollbackLastWorkOrderMigration(admin);
    await rollbackLastWorkOrderMigration(admin);
    await rollbackLastWorkOrderMigration(admin);
    await rollbackLastWorkOrderMigration(admin);
    await rollbackLastWorkOrderMigration(admin);
    await rollbackLastWorkOrderMigration(admin);
    await admin.query(
      `insert into workorder.orders (company_id, id, number, type, description, place, opened_at,
         opened_by, promised_at, revision)
       values ('c1', 'o1', 1000, 'internal', 'd', 'p', now(), 'ana', now(), 1)`,
    );
    assert.deepEqual((await runWorkOrderMigrations(admin)).applied, [
      "0002",
      "0003",
      "0004",
      "0005",
      "0006",
      "0007",
      "0008",
      "0009",
      "0010",
      "0011",
    ]);
    const { rows } = await admin.query("select id from workorder.orders");
    assert.deepEqual(rows, [{ id: "o1" }]);
    assert.deepEqual(await tables(admin), expected);
  });
});

test("0004 upgrades stored lines and history, and its down keeps what was audited", async () => {
  await withAdmin(async (admin) => {
    await runWorkOrderMigrations(admin);
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0011");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0010");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0009");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0008");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0007");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0006");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0005");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0004");
    await admin.query(
      `insert into workorder.orders (company_id, id, number, type, description, place, opened_at,
         opened_by, promised_at, revision)
       values ('c1', 'o1', 1000, 'internal', 'd', 'p', now(), 'ana', now(), 1)`,
    );
    await admin.query(
      `insert into workorder.order_lines (company_id, order_id, id, position, description,
         quantity, item_ids, steps, assignees, materials, status, revision, holds,
         executed_quantity, consumption, unpublished_facts)
       values ('c1', 'o1', 'l1', 1, 'd', 1, '[]', '[]', '[]', '[]', 'authorized', 1, '[]', 0,
         '[]', '[]')`,
    );
    const audit = (kind) =>
      admin.query(
        `insert into workorder.history
           (company_id, subject_kind, subject_id, operation, revision, actor_id, at, details)
         values ('c1', $1, 'x', 'op', 1, 'ana', now(), '{}')`,
        [kind],
      );
    await audit("order");
    await assert.rejects(audit("template"), /history_subject_kind_check/);
    assert.deepEqual((await runWorkOrderMigrations(admin)).applied, [
      "0004",
      "0005",
      "0006",
      "0007",
      "0008",
      "0009",
      "0010",
      "0011",
    ]);
    const { rows } = await admin.query(
      "select template_id, template_version, estimated_minutes from workorder.order_lines",
    );
    assert.deepEqual(rows, [
      { template_id: null, template_version: null, estimated_minutes: null },
    ]);
    await audit("template");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0011");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0010");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0009");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0008");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0007");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0006");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0005");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0004");
    const kept = await admin.query("select count(*)::int as total from workorder.history");
    assert.equal(kept.rows[0].total, 2);
    await assert.rejects(audit("template"), /history_subject_kind_check/);
    assert.deepEqual((await runWorkOrderMigrations(admin)).applied, [
      "0004",
      "0005",
      "0006",
      "0007",
      "0008",
      "0009",
      "0010",
      "0011",
    ]);
  });
});

test("0004 refuses to revert while there are templates, even for an owner under forced RLS", async () => {
  await withAdmin(async (admin) => {
    await runWorkOrderMigrations(admin);
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0011");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0010");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0009");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0008");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0007");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0006");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0005");
    await admin.query(
      `insert into workorder.work_templates (company_id, id, position) values ('c1', 't1', 1)`,
    );
    await admin.query(
      `insert into workorder.work_template_versions
         (company_id, template_id, version, name, lines, actor_id, at)
       values ('c1', 't1', 1, 'n', '[{}]', 'ana', now())`,
    );
    await admin.query(
      `insert into workorder.orders (company_id, id, number, type, description, place, opened_at,
         opened_by, promised_at, revision)
       values ('c1', 'o1', 1000, 'internal', 'd', 'p', now(), 'ana', now(), 1)`,
    );
    await admin.query(
      `insert into workorder.order_lines (company_id, order_id, id, position, description,
         quantity, item_ids, steps, assignees, materials, status, revision, holds,
         executed_quantity, consumption, unpublished_facts, template_id, template_version,
         estimated_minutes)
       values ('c1', 'o1', 'l1', 1, 'd', 1, '[]', '[]', '[]', '[]', 'authorized', 1, '[]', 0,
         '[]', '[]', 't1', 1, 30)`,
    );
    const stored = async () => {
      const { rows } = await admin.query(
        `select (select count(*)::int from workorder.work_templates) as templates,
                (select count(*)::int from workorder.work_template_versions) as versions,
                (select jsonb_agg(jsonb_build_array(template_id, template_version,
                   estimated_minutes)) from workorder.order_lines) as lines,
                (select max(version) from workorder.schema_migrations) as applied,
                (select relforcerowsecurity from pg_class
                  where oid = 'workorder.order_lines'::regclass) as forced`,
      );
      return rows[0];
    };
    const before = await stored();
    assert.deepEqual(before.lines, [["t1", 1, 30]]);

    // Un dueno sin BYPASSRLS y sin empresa fijada no ve filas: la guarda debe verlas igual.
    const owner = appRole.replace("_app_", "_owner_");
    await admin.query(`create role ${owner} nosuperuser nobypassrls`);
    const owned = poolFor(adminUrl, { options: `-c role=${owner}` });
    try {
      await admin.query(`grant usage, create on schema workorder to ${owner}`);
      for (const table of await tables(admin)) {
        await admin.query(`alter table ${table} owner to ${owner}`);
      }
      for (const pool of [admin, owned]) {
        await assert.rejects(
          rollbackLastWorkOrderMigration(pool),
          /0004_work_templates no se puede revertir/,
        );
        assert.deepEqual(await stored(), before);
      }
    } finally {
      await owned.end();
      await admin.query("drop schema workorder cascade");
      await admin.query(`drop role ${owner}`);
    }
  });
});

test("0005 refuses to revert while there is time, even for an owner under forced RLS", async () => {
  await withAdmin(async (admin) => {
    await runWorkOrderMigrations(admin);
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0011");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0010");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0009");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0008");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0007");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0006");
    await admin.query(
      `insert into workorder.orders (company_id, id, number, type, description, place, opened_at,
         opened_by, promised_at, revision)
       values ('c1', 'o1', 1000, 'internal', 'd', 'p', now(), 'ana', now(), 1)`,
    );
    await admin.query(
      `insert into workorder.order_lines (company_id, order_id, id, position, description,
         quantity, item_ids, steps, assignees, materials, status, revision, holds,
         executed_quantity, consumption, unpublished_facts)
       values ('c1', 'o1', 'l1', 1, 'd', 1, '[]', '[]', '[]', '[]', 'authorized', 1, '[]', 0,
         '[]', '[]')`,
    );
    await admin.query(
      `insert into workorder.time_entries (company_id, id, order_id, line_id, technician_id,
         source, status, version, periods, counted_ms, created_by, created_at, position)
       values ('c1', 't1', 'o1', 'l1', 'tec', 'manual', 'stopped', 1, '[{"from":0,"to":1}]', 1,
         'ana', now(), 1)`,
    );
    const stored = async () => {
      const { rows } = await admin.query(
        `select (select count(*)::int from workorder.time_entries) as entries,
                (select max(version) from workorder.schema_migrations) as applied,
                (select relforcerowsecurity from pg_class
                  where oid = 'workorder.time_entries'::regclass) as forced`,
      );
      return rows[0];
    };
    const before = await stored();
    assert.deepEqual(before, { entries: 1, applied: "0005", forced: true });
    const owner = appRole.replace("_app_", "_owner5_");
    await admin.query(`create role ${owner} nosuperuser nobypassrls`);
    const owned = poolFor(adminUrl, { options: `-c role=${owner}` });
    try {
      await admin.query(`grant usage, create on schema workorder to ${owner}`);
      for (const table of await tables(admin)) {
        await admin.query(`alter table ${table} owner to ${owner}`);
      }
      for (const pool of [admin, owned]) {
        await assert.rejects(
          rollbackLastWorkOrderMigration(pool),
          /0005_time_tracking no se puede revertir/,
        );
        assert.deepEqual(await stored(), before);
      }
    } finally {
      await owned.end();
      await admin.query("drop schema workorder cascade");
      await admin.query(`drop role ${owner}`);
    }
  });
});

test("0006 refuses to revert while there are appointments, even for an owner under forced RLS", async () => {
  await withAdmin(async (admin) => {
    await runWorkOrderMigrations(admin);
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0011");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0010");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0009");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0008");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0007");
    await admin.query(
      `insert into workorder.orders (company_id, id, number, type, description, place, opened_at,
         opened_by, promised_at, revision)
       values ('c1', 'o1', 1000, 'internal', 'd', 'p', now(), 'ana', now(), 1)`,
    );
    await admin.query(
      `insert into workorder.appointments (company_id, id, order_id, technician_id, starts_at,
         ends_at, place, status, version, created_by, created_at, position)
       values ('c1', 'a1', 'o1', 'tec', now(), now() + interval '1 hour', 'p', 'scheduled', 1,
         'ana', now(), 1)`,
    );
    const stored = async () => {
      const { rows } = await admin.query(
        `select (select count(*)::int from workorder.appointments) as appointments,
                (select max(version) from workorder.schema_migrations) as applied,
                (select relforcerowsecurity from pg_class
                  where oid = 'workorder.appointments'::regclass) as forced`,
      );
      return rows[0];
    };
    const before = await stored();
    assert.deepEqual(before, { appointments: 1, applied: "0006", forced: true });
    const owner = appRole.replace("_app_", "_owner6_");
    await admin.query(`create role ${owner} nosuperuser nobypassrls`);
    const owned = poolFor(adminUrl, { options: `-c role=${owner}` });
    try {
      await admin.query(`grant usage, create on schema workorder to ${owner}`);
      for (const table of await tables(admin)) {
        await admin.query(`alter table ${table} owner to ${owner}`);
      }
      for (const pool of [admin, owned]) {
        await assert.rejects(
          rollbackLastWorkOrderMigration(pool),
          /0006_appointments no se puede revertir/,
        );
        assert.deepEqual(await stored(), before);
      }
    } finally {
      await owned.end();
      await admin.query("drop schema workorder cascade");
      await admin.query(`drop role ${owner}`);
    }
  });
});

test("0007 refuses to revert while there are plans, even for an owner under forced RLS", async () => {
  await withAdmin(async (admin) => {
    await runWorkOrderMigrations(admin);
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0011");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0010");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0009");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0008");
    await admin.query(
      `insert into workorder.preventive_plans (company_id, id, position) values ('c1', 'p1', 1)`,
    );
    const stored = async () => {
      const { rows } = await admin.query(
        `select (select count(*)::int from workorder.preventive_plans) as plans,
                (select max(version) from workorder.schema_migrations) as applied,
                (select relforcerowsecurity from pg_class
                  where oid = 'workorder.preventive_plans'::regclass) as forced`,
      );
      return rows[0];
    };
    const before = await stored();
    assert.deepEqual(before, { plans: 1, applied: "0007", forced: true });
    const owner = appRole.replace("_app_", "_owner7_");
    await admin.query(`create role ${owner} nosuperuser nobypassrls`);
    const owned = poolFor(adminUrl, { options: `-c role=${owner}` });
    try {
      await admin.query(`grant usage, create on schema workorder to ${owner}`);
      for (const table of await tables(admin)) {
        await admin.query(`alter table ${table} owner to ${owner}`);
      }
      for (const pool of [admin, owned]) {
        await assert.rejects(
          rollbackLastWorkOrderMigration(pool),
          /0007_preventive_plans no se puede revertir/,
        );
        assert.deepEqual(await stored(), before);
      }
    } finally {
      await owned.end();
      await admin.query("drop schema workorder cascade");
      await admin.query(`drop role ${owner}`);
    }
  });
});

test("0008 refuses outputs already received twice, even for an owner under forced RLS", async () => {
  await withAdmin(async (admin) => {
    await runWorkOrderMigrations(admin);
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0011");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0010");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0009");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0008");
    for (const [id, number] of [
      ["o1", 1000],
      ["o2", 1001],
    ]) {
      await admin.query(
        `insert into workorder.orders (company_id, id, number, type, description, place, opened_at,
           opened_by, promised_at, revision)
         values ('c1', $1, $2, 'internal', 'd', 'p', now(), 'ana', now(), 1)`,
        [id, number],
      );
    }
    await admin.query(
      `insert into workorder.order_outputs (company_id, order_id, id, position, kind, label,
         description, identifiers, attributes, item_ids, planned_destination, stocked)
       values ('c1', 'o1', 'out', 1, 'k', 'l', 'd', '[]', '{}', '[]', 'to_stock', false)`,
    );
    const receive = (id, position) =>
      admin.query(
        `insert into workorder.order_items (company_id, order_id, id, position, kind, label,
           identifiers, attributes, origin_order_id, origin_output_id, planned_destination)
         values ('c1', 'o2', $1, $2, 'k', 'l', '[]', '{}', 'o1', 'out', 'scrap')`,
        [id, position],
      );
    await receive("i1", 1);
    await receive("i2", 2);
    const stored = async () => {
      const { rows } = await admin.query(
        `select (select count(*)::int from workorder.order_items) as items,
                (select max(version) from workorder.schema_migrations) as applied,
                (select relforcerowsecurity from pg_class
                  where oid = 'workorder.order_items'::regclass) as forced,
                to_regclass('workorder.order_items_origin_unique')::text as index`,
      );
      return rows[0];
    };
    const before = await stored();
    assert.deepEqual(before, { items: 2, applied: "0007", forced: true, index: null });
    const owner = appRole.replace("_app_", "_owner8_");
    await admin.query(`create role ${owner} nosuperuser nobypassrls`);
    const owned = poolFor(adminUrl, { options: `-c role=${owner}` });
    try {
      await admin.query(`grant usage, create on schema workorder to ${owner}`);
      // El runner crea el schema si falta: el dueno necesita ese permiso sobre la base.
      const database = new URL(adminUrl).pathname.slice(1);
      await admin.query(`grant create on database ${database} to ${owner}`);
      for (const table of await tables(admin)) {
        await admin.query(`alter table ${table} owner to ${owner}`);
      }
      for (const pool of [admin, owned]) {
        await assert.rejects(
          runWorkOrderMigrations(pool),
          /0008_unique_item_origin no se puede aplicar/,
        );
        assert.deepEqual(await stored(), before);
      }
      await admin.query("delete from workorder.order_items where id = 'i2'");
      assert.deepEqual((await runWorkOrderMigrations(owned)).applied, [
        "0008",
        "0009",
        "0010",
        "0011",
      ]);
      await assert.rejects(receive("i2", 2), /order_items_origin_unique/);
      assert.equal(await rollbackLastWorkOrderMigration(owned), "0011");
      assert.equal(await rollbackLastWorkOrderMigration(owned), "0010");
      assert.equal(await rollbackLastWorkOrderMigration(owned), "0009");
      assert.equal(await rollbackLastWorkOrderMigration(owned), "0008");
      await receive("i2", 2);
    } finally {
      await owned.end();
      await admin.query("drop schema workorder cascade");
      await admin.query(`drop owned by ${owner}`);
      await admin.query(`drop role ${owner}`);
    }
  });
});

test("a changed or missing applied migration stops the runner", async () => {
  await withAdmin(async (admin) => {
    await runWorkOrderMigrations(admin);
    await admin.query("update workorder.schema_migrations set checksum = 'other'");
    await assert.rejects(runWorkOrderMigrations(admin), { code: "MIGRATION_CHECKSUM_MISMATCH" });
    await admin.query("insert into workorder.schema_migrations values ('9999','x','y',now(),'t')");
    await admin.query("delete from workorder.schema_migrations where version <> '9999'");
    await assert.rejects(runWorkOrderMigrations(admin), { code: "MIGRATION_MISSING" });
  });
});

test("an invalid migration file is rejected", () => {
  const directory = mkdtempSync(join(tmpdir(), "workorder-migrations-"));
  try {
    cpSync(fileURLToPath(new URL("../migrations/", import.meta.url)), directory, {
      recursive: true,
    });
    assert.equal(loadWorkOrderMigrations(directory).length, 11);
    writeFileSync(join(directory, "bad.sql"), "select 1");
    assert.throws(() => loadWorkOrderMigrations(directory), { code: "MIGRATION_INVALID_FILE" });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("0009 keeps old outputs of items as replacements and does not drop declared parts", async () => {
  await withAdmin(async (admin) => {
    await runWorkOrderMigrations(admin);
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0011");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0010");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0009");
    await admin.query(
      `insert into workorder.orders (company_id, id, number, type, description, place, opened_at,
         opened_by, promised_at, revision)
       values ('c1', 'o1', 1000, 'internal', 'd', 'p', now(), 'ana', now(), 1)`,
    );
    await admin.query(
      `insert into workorder.order_outputs (company_id, order_id, id, position, kind, label,
         description, identifiers, attributes, item_ids, planned_destination, stocked)
       values ('c1', 'o1', 'derived', 1, 'k', 'l', 'd', '[]', '{}', '["i1"]', 'scrap', false),
              ('c1', 'o1', 'new', 2, 'k', 'l', 'd', '[]', '{}', '[]', 'scrap', false)`,
    );
    assert.deepEqual((await runWorkOrderMigrations(admin)).applied, ["0009", "0010", "0011"]);
    const { rows } = await admin.query(
      "select id, replaces_item from workorder.order_outputs order by position",
    );
    assert.deepEqual(rows, [
      { id: "derived", replaces_item: true },
      { id: "new", replaces_item: false },
    ]);
    await assert.rejects(
      admin.query("update workorder.order_outputs set replaces_item = true where id = 'new'"),
      /order_outputs_replaces_item_check/,
    );
    await admin.query("update workorder.order_outputs set replaces_item = false");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0011");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0010");
    await assert.rejects(rollbackLastWorkOrderMigration(admin), /partes declaradas/);
    await admin.query(
      "update workorder.order_outputs set replaces_item = true where id = 'derived'",
    );
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0009");
  });
});

test("0009 refuses to revert while there are re-entries, even for an owner under forced RLS", async () => {
  await withAdmin(async (admin) => {
    await runWorkOrderMigrations(admin);
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0011");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0010");
    await admin.query(
      `insert into workorder.orders (company_id, id, number, type, description, place, opened_at,
         opened_by, promised_at, revision)
       values ('c1', 'o1', 1000, 'internal', 'd', 'p', now(), 'ana', now(), 1)`,
    );
    await admin.query(
      `insert into workorder.order_closures (company_id, order_id, position, at, actor_id)
       values ('c1', 'o1', 1, now(), 'ana')`,
    );
    await admin.query(
      `insert into workorder.order_handovers (company_id, order_id, position, id, things,
         received_by, handed_over_by, at, closure)
       values ('c1', 'o1', 1, 'h1', '[]', 'Juan', 'ana', now(), 1)`,
    );
    await admin.query(
      `insert into workorder.order_reentries (company_id, order_id, position, id, things,
         brought_by, received_by, at, after_handovers)
       values ('c1', 'o1', 1, 'r1', '[]', 'Juan', 'ana', now(), 1)`,
    );
    const owner = appRole.replace("_app_", "_owner9_");
    await admin.query(`create role ${owner} nosuperuser nobypassrls`);
    const owned = poolFor(adminUrl, { options: `-c role=${owner}` });
    try {
      await admin.query(`grant usage, create on schema workorder to ${owner}`);
      for (const table of await tables(admin)) {
        await admin.query(`alter table ${table} owner to ${owner}`);
      }
      for (const pool of [admin, owned]) {
        await assert.rejects(
          rollbackLastWorkOrderMigration(pool),
          /0009_order_reentries no se puede revertir/,
        );
      }
      const { rows } = await admin.query(
        `select (select count(*)::int from workorder.order_reentries) as reentries,
                (select relforcerowsecurity from pg_class
                  where oid = 'workorder.order_reentries'::regclass) as forced`,
      );
      assert.deepEqual(rows[0], { reentries: 1, forced: true });
      await admin.query("delete from workorder.order_reentries");
      assert.equal(await rollbackLastWorkOrderMigration(owned), "0009");
    } finally {
      await owned.end();
      await admin.query("drop schema workorder cascade");
      await admin.query(`drop owned by ${owner}`);
      await admin.query(`drop role ${owner}`);
    }
  });
});

/** Orden con una linea, dos autorizaciones y dos ejecuciones, como quedaba con 0009. */
async function legacyExecutions(admin) {
  await admin.query(
    `insert into workorder.orders (company_id, id, number, type, description, place, opened_at,
       opened_by, promised_at, revision)
     values ('c1', 'o1', 1000, 'internal', 'd', 'p', now(), 'ana', now(), 5)`,
  );
  await admin.query(
    `insert into workorder.order_lines (company_id, order_id, id, position, description,
       quantity, item_ids, steps, assignees, materials, status, revision, holds,
       executed_quantity, consumption, unpublished_facts)
     values ('c1', 'o1', 'l1', 1, 'd', 5, '[]', '[]', '[]', '[]', 'authorized', 2, '[]', 2,
       '[]', '[]')`,
  );
  // Mismo instante en todo: la cobertura sale del orden del historial, no del reloj.
  for (const [id, revision] of [
    ["a1", 1],
    ["a2", 2],
  ]) {
    await admin.query(
      `insert into workorder.authorizations (company_id, id, order_id, source, decision, lines,
         actor_id, at)
       values ('c1', $1, 'o1', 'internal', 'approved', $2, 'ana', now())`,
      [id, JSON.stringify([{ lineId: "l1", revision }])],
    );
  }
  for (const [revision, operation, details] of [
    [1, "open-order", { authorizationId: "a1" }],
    [2, "record-execution", { executionId: "x1" }],
    [3, "change-line-scope", { authorizationId: "a2" }],
    [4, "record-execution", { executionId: "x2" }],
  ]) {
    await admin.query(
      `insert into workorder.history
         (company_id, subject_kind, subject_id, operation, revision, actor_id, at, details)
       values ('c1', 'order', 'o1', $1, $2, 'ana', now(), $3)`,
      [operation, revision, details],
    );
  }
  for (const id of ["x1", "x2"]) {
    await admin.query(
      `insert into workorder.executions
         (company_id, id, order_id, line_id, quantity, effective_at, actor_id, recorded_at)
       values ('c1', $1, 'o1', 'l1', 1, now(), 'ana', now())`,
      [id],
    );
  }
}

test("0010 backfills execution coverage from history and leaves old returns unlinked", async () => {
  await withAdmin(async (admin) => {
    await runWorkOrderMigrations(admin);
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0011");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0010");
    await legacyExecutions(admin);
    const fact = (id, kind, extra = "", value = "") =>
      admin.query(
        `insert into workorder.material_facts (company_id, id, order_id, line_id, kind,
           material_ref, quantity, unit, actor_id, recorded_at${extra})
         values ('c1', $1, 'o1', 'l1', $2, 'm', 1, 'un', 'ana', now()${value})`,
        [id, kind],
      );
    await fact("f1", "used");
    await fact("f2", "returned");

    const owner = appRole.replace("_app_", "_owner10_");
    await admin.query(`create role ${owner} nosuperuser nobypassrls`);
    const owned = poolFor(adminUrl, { options: `-c role=${owner}` });
    try {
      await admin.query(`grant usage, create on schema workorder to ${owner}`);
      const database = new URL(adminUrl).pathname.slice(1);
      await admin.query(`grant create on database ${database} to ${owner}`);
      for (const table of await tables(admin)) {
        await admin.query(`alter table ${table} owner to ${owner}`);
      }
      assert.deepEqual((await runWorkOrderMigrations(owned)).applied, ["0010", "0011"]);
      const executions = await admin.query(
        "select id, line_revision, authorization_id from workorder.executions order by id",
      );
      assert.deepEqual(executions.rows, [
        { id: "x1", line_revision: 1, authorization_id: "a1" },
        { id: "x2", line_revision: 2, authorization_id: "a2" },
      ]);
      const { rows } = await admin.query(
        `select count(*)::int as total from pg_class
          where relnamespace = 'workorder'::regnamespace and relforcerowsecurity
            and relname in ('executions', 'authorizations', 'history')`,
      );
      assert.equal(rows[0].total, 3);
      await assert.rejects(
        admin.query("update workorder.executions set line_revision = 9"),
        /append-only/,
      );
      const old = await admin.query(
        "select reverses_fact_id from workorder.material_facts where id = 'f2'",
      );
      assert.deepEqual(old.rows, [{ reverses_fact_id: null }]);
      // Toda fila nueva exige la referencia, y solo las reversiones la llevan.
      await assert.rejects(fact("f3", "returned"), /material_facts_reversal_check/);
      await assert.rejects(
        fact("f3", "used", ", reverses_fact_id", ", 'f1'"),
        /material_facts_reversal_check/,
      );
      await assert.rejects(
        fact("f3", "rejected", ", reverses_fact_id", ", 'missing'"),
        /material_facts_reverses_fk/,
      );
      // Sin referencias nuevas el down es seguro; con ellas se niega.
      assert.equal(await rollbackLastWorkOrderMigration(owned), "0011");
      assert.equal(await rollbackLastWorkOrderMigration(owned), "0010");
      assert.deepEqual((await runWorkOrderMigrations(owned)).applied, ["0010", "0011"]);
      await fact("f3", "rejected", ", reverses_fact_id", ", 'f1'");
      assert.equal(await rollbackLastWorkOrderMigration(owned), "0011");
      await assert.rejects(
        rollbackLastWorkOrderMigration(owned),
        /0010_traceability no se puede revertir/,
      );
    } finally {
      await owned.end();
      await admin.query("drop schema workorder cascade");
      await admin.query(`drop owned by ${owner}`);
      await admin.query(`drop role ${owner}`);
    }
  });
});

test("0010 refuses executions whose authorization cannot be derived", async () => {
  await withAdmin(async (admin) => {
    await runWorkOrderMigrations(admin);
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0011");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0010");
    await legacyExecutions(admin);
    await admin.query(
      `insert into workorder.executions
         (company_id, id, order_id, line_id, quantity, effective_at, actor_id, recorded_at)
       values ('c1', 'unaudited', 'o1', 'l1', 1, now(), 'ana', now())`,
    );
    await assert.rejects(runWorkOrderMigrations(admin), /0010_traceability no se puede aplicar/);
    const { rows } = await admin.query(
      "select max(version) as applied from workorder.schema_migrations",
    );
    assert.equal(rows[0].applied, "0009");
  });
});

test("0010 keeps replaying a return recorded before it, by its permanent identity", async () => {
  await withDatabase(async ({ app, admin }) => {
    const env = postgresEnvironment(app);
    let order = await env.open();
    const record = (factId, kind, extra = {}) =>
      MaterialCommands.recordMaterialFact(env.unitOfWork, scope, {
        idempotencyKey: env.key(),
        orderId: order.id,
        expectedRevision: order.revision,
        lineId: "l1",
        factId,
        kind,
        materialRef: "flux",
        unit: "ml",
        quantity: qty("1"),
        ...extra,
      });
    order = (await record("f1", "used")).order;
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0011");
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0010");
    await admin.query(
      `insert into workorder.material_facts (company_id, id, order_id, line_id, kind,
         material_ref, quantity, unit, actor_id, recorded_at)
       values ('c1', 'old', $1, 'l1', 'returned', 'flux', 1, 'ml', 'ana', now())`,
      [order.id],
    );
    assert.deepEqual((await runWorkOrderMigrations(admin)).applied, ["0010", "0011"]);
    const again = await record("old", "returned");
    assert.equal(again.status, "replayed");
    assert.equal("reversesFactId" in again.fact, false);
    await assert.rejects(record("old", "returned", { reversesFactId: "f1" }), {
      name: "MaterialFactConflictError",
    });
    await assert.rejects(record("new", "returned"), { name: "InvalidMaterialReversalError" });
  });
});

test("0011 marks the items that a past closing sent to stock", async () => {
  await withAdmin(async (admin) => {
    await runWorkOrderMigrations(admin);
    assert.equal(await rollbackLastWorkOrderMigration(admin), "0011");
    await admin.query(
      `insert into workorder.orders (company_id, id, number, type, description, place, opened_at,
         opened_by, promised_at, revision)
       values ('c1', 'o1', 1000, 'internal', 'd', 'p', now(), 'ana', now(), 1)`,
    );
    await admin.query(
      `insert into workorder.order_closures (company_id, order_id, position, at, actor_id)
       values ('c1', 'o1', 1, to_timestamp(2000), 'ana')`,
    );
    for (const [position, id, destination] of [
      [1, "sent", { kind: "to_stock", at: 2_000_000 }],
      [2, "later", { kind: "to_stock", at: 2_000_001 }],
      [3, "scrapped", { kind: "scrap", at: 1_000_000 }],
      [4, "pending", null],
    ]) {
      await admin.query(
        `insert into workorder.order_items (company_id, order_id, id, position, kind, label,
           identifiers, attributes, planned_destination, destination)
         values ('c1', 'o1', $1, $2, 'k', 'l', '[]', '{}', 'scrap', $3)`,
        [id, position, destination],
      );
    }
    assert.deepEqual((await runWorkOrderMigrations(admin)).applied, ["0011"]);
    const { rows } = await admin.query(
      "select id from workorder.order_items where stocked order by position",
    );
    assert.deepEqual(rows, [{ id: "sent" }]);
    await assert.rejects(
      admin.query("update workorder.order_items set stocked = true where id = 'pending'"),
      /order_items_stocked_check/,
    );
  });
});
