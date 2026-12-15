import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { SCHEMA_MIGRATION_TABLE, SCHEMA_TABLES, readSchema } from "../schema.js";
import type { Queryable, SchemaTarget } from "../schema.js";

/**
 * Las migraciones versionadas de S14/A10.
 *
 * El SQL de las versiones 1 y 2 sigue viviendo en `src/schema/`: el baseline es todo lo anterior a
 * `135-session-ending.sql` y la version 2 es ese delta. La version 3 agrega a `security_audit` las
 * columnas de resultado y correlacion (S6/A6). Una base vacia aplica las tres y una base legada se
 * adopta sin perder filas. El lock y cada transaccion son del motor, no del host.
 */
export interface SchemaMigration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
  readonly checksum: string;
}

export type SchemaMigrationErrorCode =
  "SCHEMA_MIGRATION_CHECKSUM_MISMATCH" | "SCHEMA_MIGRATION_STATE_UNKNOWN";

export class SchemaMigrationError extends Error {
  readonly code: SchemaMigrationErrorCode;
  readonly version: number | null;

  constructor(code: SchemaMigrationErrorCode, message: string, version: number | null = null) {
    super(message);
    this.name = "SchemaMigrationError";
    this.code = code;
    this.version = version;
  }
}

const SESSION_ENDING_FILE = "135-session-ending.sql";
const LOCK_KEY = "identity:schema_migration";

/** El delta de S6/A6: resultado y correlacion de cada entrada de auditoria. */
const AUDIT_CONTEXT_SQL = `alter table security_audit
  add column result text,
  add column correlation_id text;

alter table security_audit
  add constraint security_audit_result_ck check (
    result is null or result in ('accepted', 'rejected')
  ),
  add constraint security_audit_correlation_ck check (
    correlation_id is null or char_length(correlation_id) between 1 and 200
  );

create index security_audit_correlation_idx on security_audit (correlation_id);`;

function checksumOf(sql: string): string {
  return createHash("sha256").update(sql).digest("hex");
}

function buildMigrations(): readonly SchemaMigration[] {
  const files = readSchema();
  const sessionEnding = files.find((file) => file.name === SESSION_ENDING_FILE);

  if (sessionEnding === undefined) {
    throw new SchemaMigrationError(
      "SCHEMA_MIGRATION_STATE_UNKNOWN",
      `the schema sources do not contain ${SESSION_ENDING_FILE}, so version 2 cannot be defined`,
    );
  }

  const baselineSql = files
    .filter((file) => file.name !== SESSION_ENDING_FILE)
    .map((file) => file.sql)
    .join("\n");

  return Object.freeze([
    Object.freeze({
      version: 1,
      name: "baseline",
      sql: baselineSql,
      checksum: checksumOf(baselineSql),
    }),
    Object.freeze({
      version: 2,
      name: "session-ending",
      sql: sessionEnding.sql,
      checksum: checksumOf(sessionEnding.sql),
    }),
    Object.freeze({
      version: 3,
      name: "audit-context",
      sql: AUDIT_CONTEXT_SQL,
      checksum: checksumOf(AUDIT_CONTEXT_SQL),
    }),
  ]);
}

/** La lista ordenada de migraciones hacia adelante, con el sha-256 de cada SQL. */
export const SCHEMA_MIGRATIONS: readonly SchemaMigration[] = buildMigrations();

const LEDGER_DDL = `create table if not exists "${SCHEMA_MIGRATION_TABLE}" (
  version integer primary key,
  name text not null,
  checksum text not null,
  applied_at timestamptz not null default now()
)`;

const LEDGER_COLUMNS = ["version", "name", "checksum", "applied_at"] as const;

interface LedgerRow {
  readonly version: number;
  readonly name: string;
  readonly checksum: string;
}

type SessionShape = "baseline" | "current";
type AuditShape = "base" | "current";

/**
 * Aplica las migraciones pendientes sobre una conexion o un pool.
 *
 * Toma un advisory lock de sesion durante toda la corrida, crea el libro mayor si falta y aplica
 * cada version con su registro en una sola transaccion. No importa nada al cargar el modulo: solo
 * corre cuando el host lo llama.
 */
export async function migrateSchema(target: SchemaTarget): Promise<readonly number[]> {
  if (!isPool(target)) return runMigrations(target);

  const client = await target.connect();
  try {
    return await runMigrations(client);
  } finally {
    client.release();
  }
}

function isPool(target: SchemaTarget): target is Pool {
  return "totalCount" in target;
}

async function runMigrations(client: Queryable): Promise<readonly number[]> {
  await client.query(
    "select pg_advisory_lock(hashtextextended($1::text || ':' || current_schema()::text, 0))",
    [LOCK_KEY],
  );

  try {
    return await migrateLocked(client);
  } finally {
    await client
      .query(
        "select pg_advisory_unlock(hashtextextended($1::text || ':' || current_schema()::text, 0))",
        [LOCK_KEY],
      )
      .catch(() => undefined);
  }
}

async function migrateLocked(client: Queryable): Promise<readonly number[]> {
  const migrations = SCHEMA_MIGRATIONS;
  const tables = await existingDomainTables(client);
  const hasLedger = await relationExists(client, SCHEMA_MIGRATION_TABLE);
  const rows = hasLedger ? await readLedger(client) : [];
  const recorded = validateLedger(rows, migrations);

  if (recorded.length > 0) {
    requireCompleteDomainSchema(tables);

    const recordedShape = expectedShapeFor(recorded);
    const actualShape = await detectSessionShape(client);

    if (actualShape !== recordedShape) {
      throw new SchemaMigrationError(
        "SCHEMA_MIGRATION_STATE_UNKNOWN",
        `schema_migration records versions up to ${recorded.at(-1)}, which expect the ` +
          `${recordedShape} session shape, but the database has the ${actualShape} shape`,
      );
    }

    const expectedAudit: AuditShape = recorded.includes(3) ? "current" : "base";
    const actualAudit = await detectAuditShape(client);

    if (actualAudit !== expectedAudit) {
      throw new SchemaMigrationError(
        "SCHEMA_MIGRATION_STATE_UNKNOWN",
        `schema_migration records versions up to ${recorded.at(-1)}, which expect the ` +
          `${expectedAudit} audit shape, but the database has the ${actualAudit} shape`,
      );
    }

    await applyPending(client, migrations, recorded);
    return pendingVersions(migrations, recorded);
  }

  if (tables.length === 0) {
    await ensureLedger(client);
    const applied = pendingVersions(migrations, recorded);

    await applyPending(client, migrations, recorded);
    return applied;
  }

  if (tables.length !== SCHEMA_TABLES.length) {
    const present = new Set(tables);
    const missing = SCHEMA_TABLES.filter((table) => !present.has(table));

    throw new SchemaMigrationError(
      "SCHEMA_MIGRATION_STATE_UNKNOWN",
      `the database has a partial identity schema: present [${tables.join(", ")}], ` +
        `missing [${missing.join(", ")}]`,
    );
  }

  const shape = await detectSessionShape(client);
  const auditShape = await detectAuditShape(client);

  if (shape === "baseline" && auditShape === "current") {
    throw new SchemaMigrationError(
      "SCHEMA_MIGRATION_STATE_UNKNOWN",
      "the legacy schema has the audit context columns without the session ending delta",
    );
  }

  const adopted =
    shape === "baseline"
      ? migrations.slice(0, 1)
      : auditShape === "current"
        ? migrations
        : migrations.slice(0, 2);
  const adoptedVersions = adopted.map((migration) => migration.version);

  await adoptLedger(client, adopted);

  const pending = migrations.filter((migration) => !adoptedVersions.includes(migration.version));
  await applyPending(client, migrations, adoptedVersions);

  return [...adoptedVersions, ...pending.map((migration) => migration.version)];
}

async function existingDomainTables(client: Queryable): Promise<readonly string[]> {
  const result = await client.query<{ name: string }>(
    `select table_name as name
       from information_schema.tables
      where table_schema = current_schema()
        and table_type = 'BASE TABLE'
        and table_name = any($1::text[])
      order by array_position($1::text[], table_name)`,
    [[...SCHEMA_TABLES]],
  );

  return result.rows.map((row) => row.name);
}

function requireCompleteDomainSchema(tables: readonly string[]): void {
  if (tables.length === SCHEMA_TABLES.length) return;

  const present = new Set(tables);
  const missing = SCHEMA_TABLES.filter((table) => !present.has(table));

  throw new SchemaMigrationError(
    "SCHEMA_MIGRATION_STATE_UNKNOWN",
    `schema_migration has recorded versions but the identity schema is incomplete: ` +
      `present [${tables.join(", ")}], missing [${missing.join(", ")}]`,
  );
}

async function relationExists(client: Queryable, name: string): Promise<boolean> {
  const result = await client.query<{ name: string | null }>(
    `select to_regclass(format('%I.%I', current_schema(), $1::text))::text as name`,
    [name],
  );

  return result.rows[0]?.name !== null && result.rows[0]?.name !== undefined;
}

async function readLedger(client: Queryable): Promise<readonly LedgerRow[]> {
  try {
    const result = await client.query<LedgerRow>(
      `select ${LEDGER_COLUMNS.map((column) => `"${column}"`).join(", ")}
         from "${SCHEMA_MIGRATION_TABLE}"
        order by version`,
    );

    return result.rows;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);

    throw new SchemaMigrationError(
      "SCHEMA_MIGRATION_STATE_UNKNOWN",
      `the ${SCHEMA_MIGRATION_TABLE} table exists but cannot be read as the migration ledger: ${detail}`,
    );
  }
}

function validateLedger(
  rows: readonly LedgerRow[],
  migrations: readonly SchemaMigration[],
): readonly number[] {
  const recorded: number[] = [];

  for (const [index, row] of rows.entries()) {
    const known = migrations.find((migration) => migration.version === row.version);

    if (known === undefined) {
      throw new SchemaMigrationError(
        "SCHEMA_MIGRATION_STATE_UNKNOWN",
        `schema_migration records unknown version ${row.version}`,
        row.version,
      );
    }

    const expected = migrations[index];
    if (expected === undefined || row.version !== expected.version) {
      throw new SchemaMigrationError(
        "SCHEMA_MIGRATION_STATE_UNKNOWN",
        `schema_migration is not a contiguous prefix from version 1: found version ${row.version} ` +
          `at position ${index + 1}`,
        row.version,
      );
    }

    if (row.name !== known.name) {
      throw new SchemaMigrationError(
        "SCHEMA_MIGRATION_STATE_UNKNOWN",
        `schema_migration version ${row.version} is named ${row.name}, expected ${known.name}`,
        row.version,
      );
    }

    if (row.checksum !== known.checksum) {
      throw new SchemaMigrationError(
        "SCHEMA_MIGRATION_CHECKSUM_MISMATCH",
        `schema_migration version ${row.version} (${row.name}) has checksum ${row.checksum}, ` +
          `but this binary expects ${known.checksum}`,
        row.version,
      );
    }

    recorded.push(row.version);
  }

  return recorded;
}

function expectedShapeFor(recorded: readonly number[]): SessionShape {
  return recorded.includes(2) ? "current" : "baseline";
}

function pendingVersions(
  migrations: readonly SchemaMigration[],
  recorded: readonly number[],
): readonly number[] {
  return migrations
    .filter((migration) => !recorded.includes(migration.version))
    .map((migration) => migration.version);
}

async function detectSessionShape(client: Queryable): Promise<SessionShape> {
  const column = await client.query<{ present: boolean }>(
    `select exists(
       select 1 from information_schema.columns
        where table_schema = current_schema()
          and table_name = 'session'
          and column_name = 'closed_at'
     ) as present`,
  );
  const hasClosedAt = column.rows[0]?.present === true;
  const indexes = await client.query<{ indexdef: string }>(
    `select indexdef from pg_indexes
      where schemaname = current_schema() and indexname = 'session_single_live_uk'`,
  );
  const index = indexes.rows[0];

  if (index === undefined) {
    throw new SchemaMigrationError(
      "SCHEMA_MIGRATION_STATE_UNKNOWN",
      "the legacy session schema is missing the session_single_live_uk index",
    );
  }

  const normalized = index.indexdef.toLowerCase().replaceAll(/\s+/g, " ");
  const hasBothEndings =
    normalized.includes("revoked_at is null") && normalized.includes("closed_at is null");
  const revokedOnly =
    normalized.includes("revoked_at is null") && !normalized.includes("closed_at");

  if (hasClosedAt) {
    const constraint = await client.query<{ total: number }>(
      `select count(*)::int as total from pg_constraint
        where conrelid = format('%I.%I', current_schema(), 'session')::regclass
          and conname = 'session_ending_ck'`,
    );

    if (constraint.rows[0]?.total === 1 && hasBothEndings) return "current";

    throw new SchemaMigrationError(
      "SCHEMA_MIGRATION_STATE_UNKNOWN",
      "the session table has closed_at but its ending constraint or live-session index is incomplete",
    );
  }

  if (revokedOnly) return "baseline";

  throw new SchemaMigrationError(
    "SCHEMA_MIGRATION_STATE_UNKNOWN",
    "the legacy session schema is neither the baseline nor the current ending shape",
  );
}

async function detectAuditShape(client: Queryable): Promise<AuditShape> {
  const result = await client.query<{ total: number }>(
    `select count(*)::int as total
       from information_schema.columns
      where table_schema = current_schema()
        and table_name = 'security_audit'
        and column_name in ('result', 'correlation_id')`,
  );

  const total = result.rows[0]?.total ?? 0;

  if (total === 2) return "current";
  if (total === 0) return "base";

  throw new SchemaMigrationError(
    "SCHEMA_MIGRATION_STATE_UNKNOWN",
    `security_audit has ${total} of the 2 audit context columns`,
  );
}

async function ensureLedger(client: Queryable): Promise<void> {
  await client.query(LEDGER_DDL);
}

async function adoptLedger(client: Queryable, adopted: readonly SchemaMigration[]): Promise<void> {
  await client.query("begin");
  try {
    await ensureLedger(client);

    for (const migration of adopted) {
      await recordMigration(client, migration);
    }

    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  }
}

async function applyPending(
  client: Queryable,
  migrations: readonly SchemaMigration[],
  recorded: readonly number[],
): Promise<void> {
  for (const migration of migrations) {
    if (recorded.includes(migration.version)) continue;

    await client.query("begin");
    try {
      await client.query(migration.sql);
      await recordMigration(client, migration);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    }
  }
}

function recordMigration(client: Queryable, migration: SchemaMigration): Promise<unknown> {
  return client.query(
    `insert into "${SCHEMA_MIGRATION_TABLE}" (version, name, checksum) values ($1, $2, $3)`,
    [migration.version, migration.name, migration.checksum],
  );
}
