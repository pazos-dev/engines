import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { SCHEMA_MIGRATIONS, migrateSchema } from "../dist/index.js";
import { integrationTest, withDatabase } from "./helpers/database.mjs";

const COMPANY = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-000000000010";
const MEMBERSHIP = "00000000-0000-4000-8000-000000000020";
const SESSION = "00000000-0000-4000-8000-000000000030";

const MAINTENANCE_INDEXES = [
  "session_maintenance_idx",
  "invitation_maintenance_idx",
  "identity_challenge_maintenance_idx",
  "security_audit_occurred_at_idx",
  "user_deleted_idx",
];

async function indexDefinitions(client, names) {
  const { rows } = await client.query(
    `select indexname, indexdef
       from pg_indexes
      where schemaname = current_schema() and indexname = any($1::text[])`,
    [names],
  );

  return Object.fromEntries(rows.map((row) => [row.indexname, row.indexdef]));
}

test("migration version 8 declares only the missing maintenance indexes with their reasons", () => {
  const migration = SCHEMA_MIGRATIONS.find((candidate) => candidate.version === 8);

  assert.ok(migration, "version 8 exists");
  assert.equal(migration.name, "maintenance-indexes");
  assert.equal(migration.checksum, createHash("sha256").update(migration.sql).digest("hex"));

  for (const index of MAINTENANCE_INDEXES) {
    assert.match(migration.sql, new RegExp(`create index ${index} on `), `${index} is declared`);
  }

  assert.match(
    migration.sql,
    /create index session_maintenance_idx on session\s+\(least\(expires_at, absolute_expires_at, revoked_at, closed_at\)\)/,
    "the session sweep filters on the earliest ending or expiry instant",
  );
  assert.match(
    migration.sql,
    /create index invitation_maintenance_idx on invitation\s+\(coalesce\(accepted_at, revoked_at, expires_at\)\)/,
    "the invitation sweep filters on the terminal or expiry instant",
  );
  assert.match(
    migration.sql,
    /create index identity_challenge_maintenance_idx on identity_challenge\s+\(least\(expires_at, consumed_at\)\)/,
    "the challenge sweep filters on the earliest consumption or expiry instant",
  );
  assert.match(
    migration.sql,
    /create index security_audit_occurred_at_idx on security_audit \(occurred_at\)/,
    "the audit prune needs an index that leads with occurred_at",
  );
  assert.match(
    migration.sql,
    /create index user_deleted_idx on "user" \(id\) where status = 'deleted'/,
    "the deleted account sweep finds deleted users without scanning every active account",
  );
  assert.doesNotMatch(
    migration.sql,
    /create index idempotency_key_expires_idx/,
    "idempotency_key already has expires_at indexed from version 5",
  );
  assert.match(
    migration.sql,
    /-- .*PurgeEndedSessions/,
    "the migration documents the maintenance operation that justifies each index",
  );
});

integrationTest(
  "upgrading from version 7 applies the maintenance indexes and preserves existing rows",
  async () => {
    await withDatabase(async (client) => {
      for (const migration of SCHEMA_MIGRATIONS.slice(0, 7)) {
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
      await client.query(
        `insert into session
           (id, user_id, company_id, token_hash, issued_at, expires_at, absolute_expires_at)
         values ($1, $2, $3, $4, now(), now() + interval '1 hour', now() + interval '1 day')`,
        [SESSION, USER, COMPANY, "sha256:" + "a".repeat(64)],
      );

      const applied = await migrateSchema(client);

      assert.deepEqual([...applied], [1, 2, 3, 4, 5, 6, 7, 8, 9]);

      const indexes = await indexDefinitions(client, MAINTENANCE_INDEXES);

      for (const index of MAINTENANCE_INDEXES) {
        assert.ok(indexes[index], `${index} exists after upgrade`);
      }
      assert.match(indexes.session_maintenance_idx, /expires_at/);
      assert.match(indexes.user_deleted_idx, /status = 'deleted'/);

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
