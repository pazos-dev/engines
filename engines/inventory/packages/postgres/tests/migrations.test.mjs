import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { Client, Pool } from "pg";

import { ensureDatabase } from "../scripts/ensure-database.mjs";
import { migrateDown, migrateUp, parseCommand } from "../scripts/migrate.mjs";
import { readSchemaSql } from "../scripts/schema-sql.mjs";

// Los escenarios corren en su propio esquema (namespace) y no en `public`: el baseline y las
// migraciones se aplican con `search_path` puesto ahi, asi que el mismo DDL queda aislado y las demas
// suites —que comparten `public` en esta misma base— no lo ven. Un cliente por escenario, porque el
// `search_path` queda pegado a la conexion y el pool lo devolveria con el puesto.
const TABLES = [
  "warehouse",
  "location",
  "movement",
  "movement_lot",
  "stock",
  "stock_minimum",
  "reservation",
];
const SCENARIOS = ["fresh", "baseline", "legacy", "roundtrip", "broken", "backfill", "guard"];

const databaseUrl = ensureDatabase();
const admin = new Pool({ connectionString: databaseUrl });
const clients = new Map();

async function scenario(name) {
  const client = new Client({ connectionString: databaseUrl });

  await client.connect();
  await client.query(`set search_path to migration_${name}`);
  clients.set(name, client);

  return client;
}

before(async () => {
  for (const name of SCENARIOS) {
    await admin.query(`drop schema if exists migration_${name} cascade`);
    await admin.query(`create schema migration_${name}`);
    await scenario(name);
  }
});

after(async () => {
  for (const client of clients.values()) {
    await client.end();
  }

  for (const name of SCENARIOS) {
    await admin.query(`drop schema if exists migration_${name} cascade`);
  }

  await admin.end();
});

async function ledger(client) {
  const { rows } = await client.query("select number from schema_migrations order by number");

  return rows.map((row) => row.number);
}

/**
 * Lo que las dos rutas tienen que igualar: las tablas con su aislamiento, sus politicas y sus
 * columnas. Las columnas se comparan por nombre y no por posicion porque agregar una columna a una
 * tabla que ya existe la deja al final, y `select *` no es una lectura de este adaptador: todas sus
 * consultas nombran las columnas.
 */
async function snapshot(client) {
  const { rows: columns } = await client.query(
    `select table_name, column_name, data_type, is_nullable, column_default
       from information_schema.columns
      where table_schema = current_schema() and table_name = any($1::text[])
      order by table_name, column_name`,
    [TABLES],
  );
  const { rows: tables } = await client.query(
    `select c.relname as table_name,
            c.relrowsecurity as enabled,
            c.relforcerowsecurity as forced
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = current_schema() and c.relname = any($1::text[])
      order by c.relname`,
    [TABLES],
  );
  const { rows: policies } = await client.query(
    `select tablename, policyname, qual is not null as has_using, with_check is not null as has_check
       from pg_policies
      where schemaname = current_schema()
      order by tablename, policyname`,
  );
  const { rows: checks } = await client.query(
    `select c.relname as table_name, con.conname, pg_get_constraintdef(con.oid) as definition
       from pg_constraint con
       join pg_class c on c.oid = con.conrelid
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = current_schema()
        and c.relname = any($1::text[])
        and con.contype = 'c'
      order by table_name, con.conname`,
    [TABLES],
  );

  return { tables, columns, policies, checks };
}

test("an empty database gets the baseline and every migration recorded", async () => {
  const client = clients.get("fresh");

  const result = await migrateUp(client);

  assert.equal(result.baseline, true);
  assert.deepEqual(
    result.applied.map((entry) => `${entry.number}-${entry.name}`),
    ["1-rls-force", "2-movement-actor", "3-reservation-confirmed", "4-movement-reservation"],
  );
  assert.deepEqual(await ledger(client), [1, 2, 3, 4]);

  const state = await snapshot(client);

  // Las siete tablas con la politica prendida y con `force`, que es lo que sujeta al dueno.
  assert.deepEqual(
    state.tables.map((table) => [table.table_name, table.enabled, table.forced]),
    [...TABLES].toSorted().map((table) => [table, true, true]),
  );
  // Toda politica declara las dos caras: `using` decide que se ve y `with check` que se escribe.
  assert.equal(state.policies.length, TABLES.length);
  assert.deepEqual(
    state.policies.filter((policy) => !policy.has_using || !policy.has_check),
    [],
  );
  assert.ok(
    state.columns.some(
      (column) =>
        column.table_name === "movement" &&
        column.column_name === "actor_id" &&
        column.is_nullable === "YES",
    ),
  );
  assert.ok(
    state.columns.some(
      (column) =>
        column.table_name === "movement" &&
        column.column_name === "reservation_id" &&
        column.is_nullable === "YES",
    ),
  );
  assert.ok(
    state.columns.some(
      (column) =>
        column.table_name === "reservation" &&
        column.column_name === "remaining_quantity" &&
        column.is_nullable === "NO",
    ),
  );
  assert.ok(
    state.checks.some(
      (check) =>
        check.table_name === "reservation" &&
        check.conname === "reservation_remaining_quantity_range",
    ),
  );
  assert.ok(
    state.checks.some(
      (check) =>
        check.table_name === "reservation" &&
        check.conname === "reservation_remaining_quantity_status",
    ),
  );
  const statusCheck = state.checks.find(
    (check) => check.table_name === "reservation" && check.conname === "reservation_status_check",
  );

  assert.match(statusCheck?.definition ?? "", /confirmed/);
  const { rows: indexes } = await client.query(
    "select indexdef from pg_indexes where schemaname = current_schema() and indexname = 'reservation_active_pair'",
  );

  assert.match(indexes[0].indexdef, /confirmed/);
});

test("creating from scratch and migrating a legacy base reach the same schema", async () => {
  // La creacion desde cero es el baseline: el mismo texto que aplica `psql -f schema.sql`.
  const fromScratch = clients.get("baseline");
  await fromScratch.query(readSchemaSql());
  const expected = await snapshot(fromScratch);

  // La base vieja es la de antes de este slice: se migra, se revierte 001 a 004 y queda en el estado
  // que tenia una base creada con el esquema anterior.
  const legacy = clients.get("legacy");
  await migrateUp(legacy);
  await migrateDown(legacy, 1);

  const legacyState = await snapshot(legacy);
  assert.deepEqual(await ledger(legacy), []);
  assert.equal(
    legacyState.columns.some((column) => column.column_name === "actor_id"),
    false,
  );
  assert.equal(
    legacyState.columns.some((column) => column.column_name === "reservation_id"),
    false,
  );
  assert.equal(
    legacyState.columns.some((column) => column.column_name === "remaining_quantity"),
    false,
  );
  assert.equal(
    legacyState.checks.some((check) => check.conname.startsWith("reservation_remaining")),
    false,
  );
  assert.deepEqual(
    legacyState.tables.map((table) => table.forced),
    [false, false, false, false, false, false, false],
  );
  assert.deepEqual(
    legacyState.policies.map((policy) => policy.has_check),
    [false, false, false, false, false, false, false],
  );

  // Y desde ahi, solo lo pendiente: 001 a 004 sobre la base que ya existe.
  const forward = await migrateUp(legacy);

  assert.equal(forward.baseline, false);
  assert.deepEqual(
    forward.applied.map((entry) => entry.number),
    [1, 2, 3, 4],
  );
  assert.deepEqual(await ledger(legacy), [1, 2, 3, 4]);
  assert.deepEqual(await snapshot(legacy), expected);
});

test("down reverts the reservation migration 003 and up applies it again", async () => {
  const client = clients.get("roundtrip");
  await migrateUp(client);

  const reverted = await migrateDown(client, 3);
  const afterDown = await snapshot(client);

  assert.deepEqual(
    reverted.map((entry) => entry.number),
    [4, 3],
  );
  assert.deepEqual(await ledger(client), [1, 2]);
  assert.equal(
    afterDown.columns.some((column) => column.column_name === "remaining_quantity"),
    false,
  );
  assert.equal(
    afterDown.columns.some((column) => column.column_name === "reservation_id"),
    false,
  );
  assert.ok(afterDown.columns.some((column) => column.column_name === "actor_id"));
  // 001 y 002 siguen aplicadas: bajar 003 no toca el aislamiento ni el actor.
  assert.deepEqual(
    afterDown.tables.map((table) => table.forced),
    [true, true, true, true, true, true, true],
  );

  const applied = await migrateUp(client);

  assert.deepEqual(
    applied.applied.map((entry) => entry.number),
    [3, 4],
  );
  assert.deepEqual(await ledger(client), [1, 2, 3, 4]);
  assert.ok(
    (await snapshot(client)).columns.some((column) => column.column_name === "remaining_quantity"),
  );
  assert.ok(
    (await snapshot(client)).columns.some((column) => column.column_name === "reservation_id"),
  );
});

test("migration 003 backfills expired reservations with their quantity and closed ones with zero", async () => {
  const client = clients.get("backfill");
  await migrateUp(client);
  await migrateDown(client, 3);

  assert.deepEqual(await ledger(client), [1, 2]);
  await client.query("insert into warehouse (company_id, id, name) values ($1, $2, $3)", [
    "ACME",
    "WH-1",
    "Central",
  ]);
  await client.query(
    `insert into reservation (company_id, id, article_id, warehouse_id, lot_id, location_id, quantity, status, reference, expires_at)
     values ('ACME', 'RSV-ACTIVE', 'ART-1', 'WH-1', null, null, 5, 'active', 'SALE-1', null),
            ('ACME', 'RSV-EXPIRED', 'ART-1', 'WH-1', null, null, 4, 'expired', 'SALE-2', null),
            ('ACME', 'RSV-CONSUMED', 'ART-1', 'WH-1', null, null, 3, 'consumed', 'SALE-3', null),
            ('ACME', 'RSV-RELEASED', 'ART-1', 'WH-1', null, null, 2, 'released', 'SALE-4', null)`,
  );

  const applied = await migrateUp(client);

  assert.deepEqual(
    applied.applied.map((entry) => entry.number),
    [3, 4],
  );
  assert.deepEqual(await ledger(client), [1, 2, 3, 4]);
  const { rows } = await client.query(
    "select id, remaining_quantity from reservation where company_id = 'ACME' order by id",
  );

  assert.deepEqual(rows, [
    { id: "RSV-ACTIVE", remaining_quantity: 5 },
    { id: "RSV-CONSUMED", remaining_quantity: 0 },
    { id: "RSV-EXPIRED", remaining_quantity: 4 },
    { id: "RSV-RELEASED", remaining_quantity: 0 },
  ]);
});

test("migration 003 refuses to revert when it would lose confirmed or partial reservations", async () => {
  const client = clients.get("guard");
  await migrateUp(client);
  await migrateDown(client, 4);
  await client.query("insert into warehouse (company_id, id, name) values ($1, $2, $3)", [
    "ACME",
    "WH-1",
    "Central",
  ]);

  const state = async () => {
    const { rows } = await client.query(
      "select id, status, remaining_quantity from reservation where company_id = 'ACME' order by id",
    );

    return { ledger: await ledger(client), snapshot: await snapshot(client), rows };
  };
  const guard = (error) =>
    /003-reservation-confirmed/.test(error.message) && /no se puede revertir/.test(error.message);

  await client.query(
    `insert into reservation (company_id, id, article_id, warehouse_id, lot_id, location_id, quantity, remaining_quantity, status, reference, expires_at)
     values ('ACME', 'RSV-CONFIRMED', 'ART-1', 'WH-1', null, null, 5, 5, 'confirmed', 'SALE-1', null)`,
  );
  const confirmedState = await state();

  await assert.rejects(() => migrateDown(client, 3), guard);
  assert.deepEqual(await state(), confirmedState);

  await client.query("delete from reservation where company_id = 'ACME'");
  await client.query(
    `insert into reservation (company_id, id, article_id, warehouse_id, lot_id, location_id, quantity, remaining_quantity, status, reference, expires_at)
     values ('ACME', 'RSV-PARTIAL', 'ART-1', 'WH-1', null, null, 5, 3, 'active', 'SALE-2', null)`,
  );
  const partialState = await state();

  await assert.rejects(() => migrateDown(client, 3), guard);
  assert.deepEqual(await state(), partialState);
  assert.deepEqual(partialState.ledger, [1, 2, 3]);
  assert.deepEqual(partialState.rows, [
    { id: "RSV-PARTIAL", status: "active", remaining_quantity: 3 },
  ]);
});

test("a migration that fails rolls back its schema change and leaves no ledger row", async () => {
  const client = clients.get("broken");
  await migrateUp(client);
  const initialState = await snapshot(client);

  // Sin la politica, el `down` de 001 falla despues de haber reescrito las anteriores: si la
  // migracion y su libro mayor no commitearan juntos, esas escrituras quedarian y el registro no.
  await client.query("drop policy movement_lot_company on movement_lot");

  await assert.rejects(() => migrateDown(client, 1), /does not exist/);

  // 003 y 002 si se revirtieron (sus transacciones cerraron), y 001 no dejo rastro: ni sus politicas
  // reescritas ni su fila del libro mayor. Eso es lo que commitea junto.
  assert.deepEqual(await ledger(client), [1]);
  const current = await snapshot(client);

  assert.equal(
    current.columns.some((column) => column.column_name === "actor_id"),
    false,
  );
  assert.equal(
    current.columns.some((column) => column.column_name === "remaining_quantity"),
    false,
  );
  assert.equal(
    current.columns.some((column) => column.column_name === "reservation_id"),
    false,
  );
  // El rollback devolvio las politicas que el `down` ya habia reescrito, y las tablas siguen forzadas.
  assert.deepEqual(current.tables, initialState.tables);
});

test("the cli rejects arguments it does not understand before touching the database", async () => {
  const script = fileURLToPath(new URL("../scripts/migrate.mjs", import.meta.url));
  const run = (args) =>
    new Promise((resolve) => {
      execFile(
        process.execPath,
        [script, ...args],
        { env: { ...process.env, DATABASE_URL: "postgres://127.0.0.1:1/none" } },
        (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }),
      );
    });

  const preview = await run(["down", "001", "--dry-run"]);

  assert.equal(preview.code, 1);
  assert.match(preview.stderr, /down takes exactly one migration number/);
  assert.equal(preview.stdout, "");

  const upExtra = await run(["up", "--dry-run"]);

  assert.equal(upExtra.code, 1);
  assert.match(upExtra.stderr, /up takes no arguments/);

  assert.throws(() => parseCommand(["down"]), /down takes exactly one migration number/);
  assert.throws(() => parseCommand(["bogus"]), /unknown command bogus/);
  assert.deepEqual(parseCommand(["down", "001"]), { command: "down", target: 1 });
  assert.deepEqual(parseCommand([]), { command: "up" });
});
