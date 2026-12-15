import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { SCHEMA_MIGRATIONS, migrateSchema } from "../dist/index.js";
import { integrationTest, withDatabase } from "./helpers/database.mjs";

const COMPANY = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-000000000010";
const MEMBERSHIP = "00000000-0000-4000-8000-000000000020";
const SESSION = "00000000-0000-4000-8000-000000000030";
const ROLE = "00000000-0000-4000-8000-000000000040";

async function indexDefinitions(client, names) {
  const { rows } = await client.query(
    `select indexname, indexdef
       from pg_indexes
      where schemaname = current_schema() and indexname = any($1::text[])`,
    [names],
  );

  return Object.fromEntries(rows.map((row) => [row.indexname, row.indexdef]));
}

test("migration version 7 declares the missing query indexes with their reasons", () => {
  const migration = SCHEMA_MIGRATIONS.find((candidate) => candidate.version === 7);

  assert.ok(migration, "version 7 exists");
  assert.equal(migration.name, "query-indexes");
  assert.equal(migration.checksum, createHash("sha256").update(migration.sql).digest("hex"));
  assert.match(
    migration.sql,
    /create index session_company_live_idx on session \(company_id, user_id\)/,
    "company revocation and per-user company revocation need the company_id index",
  );
  assert.match(migration.sql, /where revoked_at is null and closed_at is null/);
  assert.match(
    migration.sql,
    /create index role_permission_permission_idx on role_permission \(permission_key, company_id, role_id\)/,
    "permission reassignment and retirement filter role_permission by permission_key",
  );
  assert.match(
    migration.sql,
    /-- .*revokeByCompany/,
    "the migration documents the query that justifies each index",
  );
});

integrationTest("migrating to version 8 creates the query indexes", async () => {
  await withDatabase(async (client) => {
    const applied = await migrateSchema(client);

    assert.deepEqual(
      [...applied],
      [1, 2, 3, 4, 5, 6, 7, 8, 9],
      "the empty database applies the new forward migrations",
    );

    const indexes = await indexDefinitions(client, [
      "session_company_live_idx",
      "role_permission_permission_idx",
    ]);

    assert.match(
      indexes.session_company_live_idx,
      /company_id, user_id/,
      "session company index leads with company_id and also covers per-user revocation",
    );
    assert.match(indexes.session_company_live_idx, /revoked_at is null/i);
    assert.match(indexes.session_company_live_idx, /closed_at is null/i);
    assert.doesNotMatch(indexes.session_company_live_idx, /unique/i);

    assert.match(
      indexes.role_permission_permission_idx,
      /permission_key, company_id, role_id/,
      "role_permission index leads with permission_key",
    );
  });
});

integrationTest(
  "upgrading from version 6 applies the query indexes and preserves existing rows",
  async () => {
    await withDatabase(async (client) => {
      for (const migration of SCHEMA_MIGRATIONS.slice(0, 6)) {
        await client.query(migration.sql);
      }

      await client.query(
        `insert into company (id, name, slug) values ($1, 'Existing Co', 'existing')`,
        [COMPANY],
      );
      await client.query(`insert into "user" (id, email) values ($1, 'existing@example.com')`, [
        USER,
      ]);
      await client.query(`insert into membership (id, company_id, user_id) values ($1, $2, $3)`, [
        MEMBERSHIP,
        COMPANY,
        USER,
      ]);
      await client.query(`insert into role (id, company_id, name) values ($1, $2, 'Owner')`, [
        ROLE,
        COMPANY,
      ]);
      await client.query(
        `insert into session
           (id, user_id, company_id, token_hash, issued_at, expires_at, absolute_expires_at)
         values ($1, $2, $3, $4, now(), now() + interval '1 hour', now() + interval '1 day')`,
        [SESSION, USER, COMPANY, "sha256:" + "a".repeat(64)],
      );

      const applied = await migrateSchema(client);

      assert.deepEqual(
        [...applied],
        [1, 2, 3, 4, 5, 6, 7, 8, 9],
        "versions 7 and 8 are applied over the existing version 6 schema",
      );

      const indexes = await indexDefinitions(client, [
        "session_company_live_idx",
        "role_permission_permission_idx",
      ]);

      assert.ok(indexes.session_company_live_idx, "session_company_live_idx exists after upgrade");
      assert.ok(
        indexes.role_permission_permission_idx,
        "role_permission_permission_idx exists after upgrade",
      );
      assert.equal(
        (await client.query("select count(*)::int as total from session")).rows[0].total,
        1,
        "the session row survives the migration",
      );
      assert.equal(
        (await client.query("select count(*)::int as total from membership")).rows[0].total,
        1,
        "the membership row survives the migration",
      );
      assert.deepEqual([...(await migrateSchema(client))], [], "a rerun applies nothing");
    });
  },
);
