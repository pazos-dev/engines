import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import { readSchemaSql } from "../scripts/schema-sql.mjs";
import { createPool, resetDatabase } from "./support/database.mjs";

// `force` es lo que hace que el dueno de las tablas deje de esquivar las politicas, y `with check` lo
// que declara que filas se pueden escribir. Estos casos miden las tres piezas de S1: el catalogo
// —todas las tablas forzadas, todas las politicas con las dos caras—, que el dueno quede sujeto a
// ellas, y que el rol de mantenimiento con `bypassrls` sea el que sigue sembrando.
const TABLES = [
  "warehouse",
  "location",
  "movement",
  "movement_lot",
  "stock",
  "stock_minimum",
  "reservation",
];
const OWNER_ROLE = "inventory_rls_force_owner";
const MAINTENANCE_ROLE = "inventory_rls_force_maintenance";
const SCHEMAS = ["rls_force_owner", "rls_force_maintenance"];

const pool = createPool();
const probes = new Map();

/** Un esquema propio con el baseline aplicado, para no cambiar el dueno de las tablas de `public`. */
async function probe(schema) {
  const client = await pool.connect();

  await client.query(`drop schema if exists ${schema} cascade`);
  await client.query(`create schema ${schema}`);
  await client.query(`set search_path to ${schema}`);
  await client.query(readSchemaSql());
  probes.set(schema, client);

  return client;
}

async function role(client, name, attributes = "nologin") {
  await client.query(`do $$ begin
    if not exists (select from pg_roles where rolname = '${name}') then
      create role ${name} ${attributes};
    end if;
  end $$`);
}

before(async () => {
  await role(pool, OWNER_ROLE);
  await role(pool, MAINTENANCE_ROLE, "nologin bypassrls");
});

after(async () => {
  for (const client of probes.values()) {
    await client.end();
  }

  for (const schema of SCHEMAS) {
    await pool.query(`drop schema if exists ${schema} cascade`);
  }

  for (const name of [OWNER_ROLE, MAINTENANCE_ROLE]) {
    await pool.query(`drop role if exists ${name}`);
  }

  await pool.end();
});

test("every table forces row level security and every policy declares both sides", async () => {
  await resetDatabase(pool);

  const { rows: tables } = await pool.query(
    `select c.relname as name, c.relrowsecurity as enabled, c.relforcerowsecurity as forced
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = current_schema() and c.relname = any($1::text[])
      order by c.relname`,
    [TABLES],
  );

  assert.deepEqual(
    tables.map((table) => [table.name, table.enabled, table.forced]),
    [...TABLES].toSorted().map((table) => [table, true, true]),
  );

  const { rows: policies } = await pool.query(
    `select tablename, policyname, qual is not null as has_using, with_check is not null as has_check
       from pg_policies
      where schemaname = current_schema()
      order by tablename`,
  );

  assert.deepEqual(
    policies.map((policy) => [policy.tablename, policy.has_using, policy.has_check]),
    TABLES.toSorted().map((table) => [table, true, true]),
  );
});

test("with force the owner of the tables no longer escapes the policies", async () => {
  const client = await probe("rls_force_owner");
  await client.query(`grant usage on schema rls_force_owner to ${OWNER_ROLE}`);

  for (const table of TABLES) {
    await client.query(`alter table ${table} owner to ${OWNER_ROLE}`);
  }

  // El dueno escribe otra empresa sin `app.company_id` puesto: con `enable` solo, el dueno la
  // esquivaba; con `force`, la politica lo alcanza y el `with check` la rechaza.
  await client.query("begin");
  await client.query(`set local role ${OWNER_ROLE}`);

  try {
    await assert.rejects(
      () =>
        client.query("insert into warehouse (company_id, id, name) values ('other', 'WH-X', 'X')"),
      (error) => error.code === "42501",
    );
  } finally {
    await client.query("rollback");
  }
});

test("a role with bypassrls is what seeds and maintains with force", async () => {
  const client = await probe("rls_force_maintenance");
  await client.query(`grant usage on schema rls_force_maintenance to ${MAINTENANCE_ROLE}`);
  await client.query(
    `grant select, insert, update, delete on all tables in schema rls_force_maintenance to ${MAINTENANCE_ROLE}`,
  );
  await client.query(
    `grant usage, select on all sequences in schema rls_force_maintenance to ${MAINTENANCE_ROLE}`,
  );

  // La siembra de una empresa no fija `app.company_id`: es el rol de mantenimiento el que esquiva las
  // politicas, no el dueno y no una variable que quedaria puesta en la conexion.
  await client.query("begin");
  await client.query(`set local role ${MAINTENANCE_ROLE}`);

  try {
    await client.query(
      "insert into warehouse (company_id, id, name) values ('other', 'WH-Y', 'Y')",
    );
  } finally {
    await client.query("rollback");
  }
});
