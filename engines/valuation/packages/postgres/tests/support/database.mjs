import { randomBytes } from "node:crypto";

import { Pool } from "pg";

import { runValuationMigrations } from "../../dist/index.js";

const testUrl = process.env.VALUATION_TEST_DATABASE_URL;
if (typeof testUrl !== "string" || testUrl.length === 0) {
  throw new Error(
    "VALUATION_TEST_DATABASE_URL must point to a disposable test database; run the suite with " +
      "`pnpm test` (it bootstraps a throwaway cluster when the variable is unset)",
  );
}
if (!/^\/valuation_test_[0-9a-f]{16}$/.test(new URL(testUrl).pathname)) {
  throw new Error(
    "tests only run against the temporary valuation_test_* database created by `pnpm test`; " +
      "do not point VALUATION_TEST_DATABASE_URL at a shared or production database",
  );
}

export const adminUrl = testUrl;
// Rol unico por base temporal: nunca toca un rol fijo del cluster compartido. El nombre sale del
// sufijo aleatorio de la base y el password es efimero para esta corrida.
export const appRole = `valuation_app_${new URL(testUrl).pathname.slice("/valuation_test_".length)}`;
const appPassword = randomBytes(16).toString("hex");

export const APPLICATION_TABLES = [
  "valuation.method_configs",
  "valuation.settings",
  "valuation.weighted_average_states",
  "valuation.cost_entries",
  "valuation.cost_layers",
  "valuation.cost_of_sale_records",
  "valuation.cost_of_sale_layer_consumptions",
  "valuation.cost_adjustments",
  "valuation.cost_outflow_records",
  "valuation.cost_outflow_consumptions",
  "valuation.cost_transfer_records",
  "valuation.cost_transfer_consumptions",
  "valuation.closed_periods",
  "valuation.idempotency_keys",
  "valuation.outbox_message",
  "valuation.outbox_delivery",
];

export function poolFor(url, options = {}) {
  return new Pool({ connectionString: url, ...options });
}

export function appUrl(role = appRole, password = appPassword) {
  const url = new URL(adminUrl);
  url.username = role;
  url.password = password;
  return url.toString();
}

/** Deja el schema `valuation` desde cero con las migraciones del paquete y prepara el rol de aplicacion. */
export async function prepareSchema(admin) {
  await admin.query("drop schema if exists valuation cascade");
  await runValuationMigrations(admin, { appliedBy: "valuation-test" });
  const existing = await admin.query("select 1 from pg_roles where rolname = $1", [appRole]);
  if (existing.rowCount === 0) {
    await admin.query(
      `create role ${appRole} login password '${appPassword}' nosuperuser nocreatedb nocreaterole nobypassrls`,
    );
  } else {
    await admin.query(`alter role ${appRole} with login password '${appPassword}'`);
  }
  await admin.query(`grant usage on schema valuation to ${appRole}`);
  await admin.query(
    `grant select, insert, update, delete on table ${APPLICATION_TABLES.join(", ")} to ${appRole}`,
  );
  // Tabla de prueba para simular un job de background que lleva su empresa en la fila persistida.
  await admin.query(
    `create table if not exists public.valuation_test_jobs (
       job_id text primary key,
       company_id text not null
     )`,
  );
  await admin.query("truncate public.valuation_test_jobs");
  await admin.query(`grant select, insert on table public.valuation_test_jobs to ${appRole}`);
}

export async function withDatabase(work, poolOptions = {}) {
  const admin = poolFor(adminUrl);
  const app = poolFor(appUrl(), poolOptions);
  try {
    await prepareSchema(admin);
    return await work(admin, app);
  } finally {
    await app.end().catch(() => {});
    await admin.end().catch(() => {});
  }
}

export async function withCompanyClient(pool, companyId, work) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.company_id', $1, true)", [companyId]);
    const value = await work(client);
    await client.query("commit");
    return value;
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
