import { randomBytes } from "node:crypto";

import { Pool } from "pg";

import { runTreasuryMigrations } from "../../dist/index.js";

const testUrl = process.env.TREASURY_TEST_DATABASE_URL;
if (typeof testUrl !== "string" || testUrl.length === 0) {
  throw new Error(
    "TREASURY_TEST_DATABASE_URL must point to a disposable test database; run the suite with " +
      "`pnpm test` (it bootstraps a throwaway cluster when the variable is unset)",
  );
}
if (!/^\/treasury_test_[0-9a-f]{16}$/.test(new URL(testUrl).pathname)) {
  throw new Error(
    "tests only run against the temporary treasury_test_* database created by `pnpm test`; " +
      "do not point TREASURY_TEST_DATABASE_URL at a shared or production database",
  );
}

export const adminUrl = testUrl;
export const appRole = `treasury_app_${new URL(testUrl).pathname.slice("/treasury_test_".length)}`;
const appPassword = randomBytes(16).toString("hex");

export const BUSINESS_TABLES = [
  "treasury.accounts",
  "treasury.payments",
  "treasury.receipts",
  "treasury.allocations",
  "treasury.cancellations",
  "treasury.reconciliations",
  "treasury.idempotency_keys",
  "treasury.outbox_message",
  "treasury.outbox_delivery",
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

/** Deja el schema `treasury` desde cero con las migraciones del paquete y prepara el rol de aplicacion. */
export async function prepareSchema(admin) {
  await admin.query("drop schema if exists treasury cascade");
  await runTreasuryMigrations(admin, { appliedBy: "treasury-test" });
  const existing = await admin.query("select 1 from pg_roles where rolname = $1", [appRole]);
  if (existing.rowCount === 0) {
    await admin.query(
      `create role ${appRole} login password '${appPassword}' nosuperuser nocreatedb nocreaterole nobypassrls`,
    );
  } else {
    await admin.query(`alter role ${appRole} with login password '${appPassword}'`);
  }
  await admin.query(`grant usage on schema treasury to ${appRole}`);
  await admin.query(
    `grant select, insert, update, delete on table ${BUSINESS_TABLES.join(", ")} to ${appRole}`,
  );
  await admin.query(`grant select on table treasury.derived_balances to ${appRole}`);
  await admin.query(
    `grant execute on function treasury.derived_balance_minor(text, text, bigint, bigint[]) to ${appRole}`,
  );
}

export async function withDatabase(work, options = {}) {
  const admin = poolFor(adminUrl);
  const app = poolFor(appUrl(), options.appOptions ?? {});
  try {
    await prepareSchema(admin);
    await work({ admin, app });
  } finally {
    await app.end().catch(() => {});
    await admin.end().catch(() => {});
  }
}
