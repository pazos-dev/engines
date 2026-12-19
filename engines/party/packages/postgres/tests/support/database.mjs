import { Pool } from "pg";
import { runPartyMigrations } from "../../dist/index.js";

const testUrl = process.env.PARTY_TEST_DATABASE_URL;
if (typeof testUrl !== "string" || testUrl.length === 0) {
  throw new Error(
    "PARTY_TEST_DATABASE_URL must point to a disposable test database; run the suite with " +
      "`pnpm test` (it bootstraps a throwaway cluster when the variable is unset)",
  );
}
if (!/^\/party_test_[0-9a-f]{16}$/.test(new URL(testUrl).pathname)) {
  throw new Error(
    "tests only run against the temporary party_test_* database created by `pnpm test`; " +
      "do not point PARTY_TEST_DATABASE_URL at a shared or production database",
  );
}

export const adminUrl = testUrl;

export function poolFor(url, options = {}) {
  return new Pool({ connectionString: url, ...options });
}

export function appUrl(role = "party_app", password = "party_app") {
  const url = new URL(adminUrl);
  url.username = role;
  url.password = password;
  return url.toString();
}

/** Deja el schema `party` desde cero con las migraciones del paquete y prepara el rol de aplicacion. */
export async function prepareSchema(admin) {
  await admin.query("drop schema if exists party cascade");
  await runPartyMigrations(admin, { appliedBy: "party-test" });
  await admin.query(`do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'party_app') then
      create role party_app login password 'party_app';
    end if;
    alter role party_app with login password 'party_app' nosuperuser nocreatedb nocreaterole nobypassrls;
  end $$;`);
  await admin.query("grant usage on schema party to party_app");
  await admin.query("grant select, insert, update, delete on table party.party to party_app");
}
