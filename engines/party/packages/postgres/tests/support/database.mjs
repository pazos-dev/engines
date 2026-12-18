import { Pool } from "pg";
import { runPartyMigrations } from "../../dist/index.js";

const DEFAULT_URL = "postgresql://postgres:postgres@127.0.0.1:5432/postgres";

export const adminUrl =
  process.env.PARTY_TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? DEFAULT_URL;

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
