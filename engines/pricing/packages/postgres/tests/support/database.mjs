import { randomBytes } from "node:crypto";

import { Pool } from "pg";

import { runPricingMigrations } from "../../dist/index.js";

const testUrl = process.env.PRICING_TEST_DATABASE_URL;
if (typeof testUrl !== "string" || testUrl.length === 0) {
  throw new Error(
    "PRICING_TEST_DATABASE_URL must point to a disposable test database; run the suite with " +
      "`pnpm test` (it bootstraps a throwaway cluster when the variable is unset)",
  );
}
if (!/^\/pricing_test_[0-9a-f]{16}$/.test(new URL(testUrl).pathname)) {
  throw new Error(
    "tests only run against the temporary pricing_test_* database created by `pnpm test`; " +
      "do not point PRICING_TEST_DATABASE_URL at a shared or production database",
  );
}

export const adminUrl = testUrl;
// Rol unico por base temporal: nunca toca un rol fijo del cluster compartido. El nombre sale del
// sufijo aleatorio de la base y el password es efimero para esta corrida.
export const appRole = `pricing_app_${new URL(testUrl).pathname.slice("/pricing_test_".length)}`;
const appPassword = randomBytes(16).toString("hex");

const APPLICATION_TABLES = [
  "pricing.price_lists",
  "pricing.price_entries",
  "pricing.offers",
  "pricing.idempotency_keys",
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

/** Deja el schema `pricing` desde cero con las migraciones del paquete y prepara el rol de aplicacion. */
export async function prepareSchema(admin) {
  await admin.query("drop schema if exists pricing cascade");
  await runPricingMigrations(admin, { appliedBy: "pricing-test" });
  const existing = await admin.query("select 1 from pg_roles where rolname = $1", [appRole]);
  if (existing.rowCount === 0) {
    await admin.query(
      `create role ${appRole} login password '${appPassword}' nosuperuser nocreatedb nocreaterole nobypassrls`,
    );
  } else {
    await admin.query(`alter role ${appRole} with login password '${appPassword}'`);
  }
  await admin.query(`grant usage on schema pricing to ${appRole}`);
  await admin.query(
    `grant select, insert, update, delete on table ${APPLICATION_TABLES.join(", ")} to ${appRole}`,
  );
  // Tabla de prueba para simular un job de background que lleva su empresa en la fila persistida.
  await admin.query(
    `create table if not exists public.pricing_test_jobs (
       job_id text primary key,
       company_id text not null
     )`,
  );
  await admin.query("truncate public.pricing_test_jobs");
  await admin.query(`grant select, insert on table public.pricing_test_jobs to ${appRole}`);
}
