import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { SCHEMA_MIGRATION_TABLE, SCHEMA_TABLES, readSchema } from "../schema.js";
import type { Queryable, SchemaTarget } from "../schema.js";

/**
 * Las migraciones versionadas de S14/A10.
 *
 * El SQL de las versiones 1 y 2 sigue viviendo en `src/schema/`: el baseline es todo lo anterior a
 * `135-session-ending.sql` y la version 2 es ese delta. La version 3 agrega a `security_audit` las
 * columnas de resultado y correlacion (S6/A6), la version 4 reemplaza el indice unico parcial de
 * sesion por uno no unico y agrega la etiqueta opcional de dispositivo (S22/A16), la version 5 crea
 * la tabla de claves de idempotencia (S7/A7/D43), la version 6 cierra las invitaciones pendientes
 * vencidas o duplicadas y crea el indice unico parcial por compania y correo (S9/T11), la version 7
 * agrega los indices de consulta que faltaban para la revocacion por compania y el reemplazo de
 * permisos (S11/A13), y la version 8 agrega los indices de mantenimiento que faltaban (S15/A14).
 * Una base vacia aplica las ocho y una base legada se adopta sin perder filas.
 * El lock y cada transaccion son del motor, no del host.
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
const IDEMPOTENCY_TABLE = "idempotency_key";
const INVITATION_PENDING_EMAIL_INDEX = "invitation_pending_email_uk";
const SESSION_COMPANY_LIVE_INDEX = "session_company_live_idx";
const ROLE_PERMISSION_INDEX = "role_permission_permission_idx";
const CHALLENGE_LIVE_INDEX = "identity_challenge_live_uk";
const MAINTENANCE_INDEX_NAMES = [
  "session_maintenance_idx",
  "invitation_maintenance_idx",
  "identity_challenge_maintenance_idx",
  "security_audit_occurred_at_idx",
  "user_deleted_idx",
] as const;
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

/** El delta de S22/A16: sesiones vivas concurrentes y etiqueta opcional de dispositivo. */
const SESSION_CONCURRENCY_SQL = `alter table session
  add column device_label text;

alter table session
  add constraint session_device_label_ck check (
    device_label is null or (
      char_length(device_label) between 1 and 100 and device_label = btrim(device_label)
    )
  );

drop index session_single_live_uk;

create index session_live_idx on session (user_id)
  where revoked_at is null and closed_at is null;`;

/** El delta de S7/A7/D43: claves de idempotencia con alcance, pedido, resultado seguro y vencimiento. */
const IDEMPOTENCY_KEY_SQL = `create table idempotency_key (
  id bigint generated always as identity primary key,
  operation text not null,
  company_id text not null default '',
  actor_id text not null default '',
  key_hash text not null,
  request_hash text not null,
  result jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,

  constraint idempotency_key_scope_uk unique (operation, company_id, actor_id, key_hash),
  constraint idempotency_key_operation_ck check (char_length(operation) between 1 and 100),
  constraint idempotency_key_company_ck check (char_length(company_id) <= 200),
  constraint idempotency_key_actor_ck check (char_length(actor_id) <= 200),
  constraint idempotency_key_key_hash_ck check (char_length(key_hash) between 1 and 200),
  constraint idempotency_key_request_hash_ck check (char_length(request_hash) between 1 and 512),
  constraint idempotency_key_result_ck check (
    result is null or (jsonb_typeof(result) = 'object' and octet_length(result::text) <= 4096)
  )
);

create index idempotency_key_expires_idx on idempotency_key (expires_at);`;

/**
 * El delta de S9/T11: una sola invitacion pendiente por compania y correo.
 *
 * Las pendientes ya vencidas se marcan `expired` y, si habia duplicados vigentes del mismo correo, se
 * conserva el mas reciente y los anteriores pasan a `revoked`. Asi el indice unico parcial se puede
 * crear sobre datos existentes sin borrar historia. El caso de uso ademas cierra vencidas antes de
 * insertar, porque el predicado del indice no puede usar `now()`.
 */
const INVITATION_PENDING_EMAIL_SQL = `update invitation
  set status = 'expired'
  where status = 'pending' and expires_at <= now();

with pending_duplicates as (
  select id,
         row_number() over (
           partition by company_id, email_normalized
           order by created_at desc, id desc
         ) as position
    from invitation
   where status = 'pending'
)
update invitation
  set status = 'revoked',
      revoked_at = coalesce(revoked_at, now())
  from pending_duplicates
  where invitation.id = pending_duplicates.id
    and pending_duplicates.position > 1;

create unique index invitation_pending_email_uk
  on invitation (company_id, email_normalized)
  where status = 'pending';`;

/**
 * El delta de S11/A13: los indices que faltaban para consultas reales del adaptador.
 *
 * `session_company_live_idx` respalda `revokeByCompany` y `revokeByCompanyAndUser` (S3/T3), que
 * filtran por compania y por compania y usuario sobre las sesiones vivas; sin el, revocar una
 * compania recorre la tabla entera. `role_permission_permission_idx` respalda la reasignacion y el
 * retiro del catalogo en `PgPermissionRepository.apply`, que buscan y borran por `permission_key`
 * sin un indice que empiece por esa columna; el primario empieza por `role_id`.
 */
const QUERY_INDEXES_SQL = `-- session_company_live_idx: revokeByCompany y revokeByCompanyAndUser buscan por company_id
-- y, en el segundo, por company_id y user_id, solo sobre sesiones vivas.
create index session_company_live_idx on session (company_id, user_id)
  where revoked_at is null and closed_at is null;

-- role_permission_permission_idx: la reasignacion de permisos busca y borra por permission_key.
create index role_permission_permission_idx on role_permission (permission_key, company_id, role_id);`;

/**
 * El delta de S15/A14: los indices que faltaban para los barridos de mantenimiento.
 *
 * session_maintenance_idx respalda PurgeEndedSessions, que filtra por el primer instante en que
 * una sesion deja de servir (vencimiento, tope absoluto, revocacion o cierre).
 * invitation_maintenance_idx respalda PurgeExpiredInvitations, que filtra por el instante
 * terminal o de vencimiento sin compania en el predicado. identity_challenge_maintenance_idx
 * respalda PurgeConsumedChallenges, que filtra por consumo o vencimiento. security_audit ya tenia
 * indices que empiezan por compania o actor, pero no uno global por occurred_at para la poda por
 * antiguedad. user_deleted_idx encuentra las cuentas dadas de baja para purgar sus secretos sin
 * recorrer todas las cuentas activas. idempotency_key ya tenia expires_at indexado en la version 5.
 */
const MAINTENANCE_INDEXES_SQL = `-- session_maintenance_idx: PurgeEndedSessions compara el primer instante en que la sesion deja de servir.
create index session_maintenance_idx on session
  (least(expires_at, absolute_expires_at, revoked_at, closed_at));

-- invitation_maintenance_idx: PurgeExpiredInvitations compara el instante terminal o de vencimiento.
create index invitation_maintenance_idx on invitation
  (coalesce(accepted_at, revoked_at, expires_at));

-- identity_challenge_maintenance_idx: PurgeConsumedChallenges compara consumo y vencimiento.
create index identity_challenge_maintenance_idx on identity_challenge
  (least(expires_at, consumed_at));

-- security_audit_occurred_at_idx: PruneSecurityAudit poda por antiguedad global sin compania ni actor.
create index security_audit_occurred_at_idx on security_audit (occurred_at);

-- user_deleted_idx: PurgeDeletedAccountSecrets busca cuentas dadas de baja sin recorrer las activas.
create index user_deleted_idx on "user" (id) where status = 'deleted';`;

const CHALLENGE_LIVE_SQL = `with live_duplicates as (
  select token_hash,
         purpose,
         row_number() over (
           partition by user_id, purpose
           order by created_at desc, token_hash desc
         ) as position
    from identity_challenge
   where consumed_at is null
)
update identity_challenge c
  set consumed_at = now()
  from live_duplicates d
 where c.token_hash = d.token_hash
   and c.purpose = d.purpose
   and d.position > 1;

create unique index identity_challenge_live_uk
  on identity_challenge (user_id, purpose)
  where consumed_at is null;`;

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
    Object.freeze({
      version: 4,
      name: "concurrent-sessions",
      sql: SESSION_CONCURRENCY_SQL,
      checksum: checksumOf(SESSION_CONCURRENCY_SQL),
    }),
    Object.freeze({
      version: 5,
      name: "idempotency-key",
      sql: IDEMPOTENCY_KEY_SQL,
      checksum: checksumOf(IDEMPOTENCY_KEY_SQL),
    }),
    Object.freeze({
      version: 6,
      name: "invitation-pending-email",
      sql: INVITATION_PENDING_EMAIL_SQL,
      checksum: checksumOf(INVITATION_PENDING_EMAIL_SQL),
    }),
    Object.freeze({
      version: 7,
      name: "query-indexes",
      sql: QUERY_INDEXES_SQL,
      checksum: checksumOf(QUERY_INDEXES_SQL),
    }),
    Object.freeze({
      version: 8,
      name: "maintenance-indexes",
      sql: MAINTENANCE_INDEXES_SQL,
      checksum: checksumOf(MAINTENANCE_INDEXES_SQL),
    }),
    Object.freeze({
      version: 9,
      name: "challenge-single-live",
      sql: CHALLENGE_LIVE_SQL,
      checksum: checksumOf(CHALLENGE_LIVE_SQL),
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

type SessionShape = "baseline" | "ending" | "concurrent";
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

    const expectsIdempotency = recorded.includes(5);
    const hasIdempotency = await relationExists(client, IDEMPOTENCY_TABLE);

    if (expectsIdempotency !== hasIdempotency) {
      throw new SchemaMigrationError(
        "SCHEMA_MIGRATION_STATE_UNKNOWN",
        `schema_migration records versions up to ${recorded.at(-1)}, which expect the ` +
          `idempotency table to be ${expectsIdempotency ? "present" : "absent"}, but it is ` +
          `${hasIdempotency ? "present" : "absent"}`,
      );
    }

    const expectsPendingEmailIndex = recorded.includes(6);
    const hasPendingEmailIndex = await indexExists(client, INVITATION_PENDING_EMAIL_INDEX);

    if (expectsPendingEmailIndex !== hasPendingEmailIndex) {
      throw new SchemaMigrationError(
        "SCHEMA_MIGRATION_STATE_UNKNOWN",
        `schema_migration records versions up to ${recorded.at(-1)}, which expect the ` +
          `${INVITATION_PENDING_EMAIL_INDEX} index to be ` +
          `${expectsPendingEmailIndex ? "present" : "absent"}, but it is ` +
          `${hasPendingEmailIndex ? "present" : "absent"}`,
      );
    }

    const expectedIndexes = recorded.includes(7);
    const hasSessionCompanyLiveIndex = await indexExists(client, SESSION_COMPANY_LIVE_INDEX);
    const hasRolePermissionIndex = await indexExists(client, ROLE_PERMISSION_INDEX);
    const hasQueryIndexes = hasSessionCompanyLiveIndex && hasRolePermissionIndex;

    if (hasSessionCompanyLiveIndex !== hasRolePermissionIndex) {
      throw new SchemaMigrationError(
        "SCHEMA_MIGRATION_STATE_UNKNOWN",
        `schema_migration records versions up to ${recorded.at(-1)}, but only one of the query ` +
          "indexes of version 7 is present",
      );
    }

    if (expectedIndexes !== hasQueryIndexes) {
      throw new SchemaMigrationError(
        "SCHEMA_MIGRATION_STATE_UNKNOWN",
        `schema_migration records versions up to ${recorded.at(-1)}, which expect the query ` +
          `indexes to be ${expectedIndexes ? "present" : "absent"}, but they are ` +
          `${hasQueryIndexes ? "present" : "absent"}`,
      );
    }

    const expectedMaintenanceIndexes = recorded.includes(8);
    const maintenanceIndexes = await maintenanceIndexState(client);

    if (maintenanceIndexes === "partial") {
      throw new SchemaMigrationError(
        "SCHEMA_MIGRATION_STATE_UNKNOWN",
        `schema_migration records versions up to ${recorded.at(-1)}, but only part of the ` +
          "maintenance indexes of version 8 is present",
      );
    }

    const hasMaintenanceIndexes = maintenanceIndexes === "all";

    if (expectedMaintenanceIndexes !== hasMaintenanceIndexes) {
      throw new SchemaMigrationError(
        "SCHEMA_MIGRATION_STATE_UNKNOWN",
        `schema_migration records versions up to ${recorded.at(-1)}, which expect the maintenance ` +
          `indexes to be ${expectedMaintenanceIndexes ? "present" : "absent"}, but they are ` +
          `${hasMaintenanceIndexes ? "present" : "absent"}`,
      );
    }

    const expectsChallengeLive = recorded.includes(9);
    const hasChallengeLive = await indexExists(client, CHALLENGE_LIVE_INDEX);

    if (expectsChallengeLive !== hasChallengeLive) {
      throw new SchemaMigrationError(
        "SCHEMA_MIGRATION_STATE_UNKNOWN",
        `schema_migration records versions up to ${recorded.at(-1)}, which expect the ` +
          `${CHALLENGE_LIVE_INDEX} index to be ` +
          `${expectsChallengeLive ? "present" : "absent"}, but it is ` +
          `${hasChallengeLive ? "present" : "absent"}`,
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

  const hasIdempotency = await relationExists(client, IDEMPOTENCY_TABLE);
  let adopted = legacyAdoptedMigrations(migrations, shape, auditShape);

  if (hasIdempotency) {
    if (shape !== "concurrent" || auditShape !== "current" || adopted.length !== 4) {
      throw new SchemaMigrationError(
        "SCHEMA_MIGRATION_STATE_UNKNOWN",
        "the legacy schema has the idempotency table without the deltas that precede it",
      );
    }

    adopted = migrations.slice(0, 5);
  }

  const hasPendingEmailIndex = await indexExists(client, INVITATION_PENDING_EMAIL_INDEX);

  if (hasPendingEmailIndex) {
    if (adopted.length !== 5) {
      throw new SchemaMigrationError(
        "SCHEMA_MIGRATION_STATE_UNKNOWN",
        "the legacy schema has the invitation pending email index without the deltas that precede it",
      );
    }

    adopted = migrations.slice(0, 6);
  }

  const hasSessionCompanyLiveIndex = await indexExists(client, SESSION_COMPANY_LIVE_INDEX);
  const hasRolePermissionIndex = await indexExists(client, ROLE_PERMISSION_INDEX);

  if (hasSessionCompanyLiveIndex !== hasRolePermissionIndex) {
    throw new SchemaMigrationError(
      "SCHEMA_MIGRATION_STATE_UNKNOWN",
      "the legacy schema has only one of the query indexes of version 7",
    );
  }

  if (hasSessionCompanyLiveIndex && hasRolePermissionIndex) {
    if (adopted.length !== 6) {
      throw new SchemaMigrationError(
        "SCHEMA_MIGRATION_STATE_UNKNOWN",
        "the legacy schema has the query indexes without the deltas that precede them",
      );
    }

    adopted = migrations.slice(0, 7);
  }

  const maintenanceIndexes = await maintenanceIndexState(client);

  if (maintenanceIndexes === "partial") {
    throw new SchemaMigrationError(
      "SCHEMA_MIGRATION_STATE_UNKNOWN",
      "the legacy schema has only part of the maintenance indexes of version 8",
    );
  }

  if (maintenanceIndexes === "all") {
    if (adopted.length !== 7) {
      throw new SchemaMigrationError(
        "SCHEMA_MIGRATION_STATE_UNKNOWN",
        "the legacy schema has the maintenance indexes without the deltas that precede them",
      );
    }

    adopted = migrations.slice(0, 8);
  }

  const hasChallengeLive = await indexExists(client, CHALLENGE_LIVE_INDEX);

  if (hasChallengeLive) {
    if (adopted.length !== 8) {
      throw new SchemaMigrationError(
        "SCHEMA_MIGRATION_STATE_UNKNOWN",
        "the legacy schema has the live challenge index without the deltas that precede it",
      );
    }

    adopted = migrations.slice(0, 9);
  }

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

async function indexExists(client: Queryable, name: string): Promise<boolean> {
  const result = await client.query<{ name: string }>(
    `select indexname as name from pg_indexes
      where schemaname = current_schema() and indexname = $1`,
    [name],
  );

  return result.rows.length === 1;
}

type MaintenanceIndexState = "all" | "none" | "partial";

async function maintenanceIndexState(client: Queryable): Promise<MaintenanceIndexState> {
  const result = await client.query<{ name: string }>(
    `select indexname as name from pg_indexes
      where schemaname = current_schema() and indexname = any($1::text[])`,
    [[...MAINTENANCE_INDEX_NAMES]],
  );

  if (result.rows.length === 0) return "none";
  if (result.rows.length === MAINTENANCE_INDEX_NAMES.length) return "all";

  return "partial";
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
  if (recorded.includes(4)) return "concurrent";
  if (recorded.includes(2)) return "ending";
  return "baseline";
}

function legacyAdoptedMigrations(
  migrations: readonly SchemaMigration[],
  shape: SessionShape,
  auditShape: AuditShape,
): readonly SchemaMigration[] {
  if (shape === "baseline") {
    return migrations.slice(0, 1);
  }

  if (shape === "ending") {
    return migrations.slice(0, auditShape === "current" ? 3 : 2);
  }

  if (auditShape !== "current") {
    throw new SchemaMigrationError(
      "SCHEMA_MIGRATION_STATE_UNKNOWN",
      "the concurrent session schema has no audit context columns, so its version history is ambiguous",
    );
  }

  return migrations.slice(0, 4);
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
  const columns = await client.query<{ column_name: string }>(
    `select column_name from information_schema.columns
      where table_schema = current_schema()
        and table_name = 'session'
        and column_name in ('closed_at', 'device_label')`,
  );
  const names = new Set(columns.rows.map((row) => row.column_name));
  const hasClosedAt = names.has("closed_at");
  const hasDeviceLabel = names.has("device_label");
  const indexes = await client.query<{ indexname: string; indexdef: string }>(
    `select indexname, indexdef from pg_indexes
      where schemaname = current_schema()
        and indexname in ('session_single_live_uk', 'session_live_idx')`,
  );
  const byName = new Map(
    indexes.rows.map((row) => [row.indexname, normalizeIndexDefinition(row.indexdef)]),
  );
  const uniqueIndex = byName.get("session_single_live_uk");
  const liveIndex = byName.get("session_live_idx");
  const hasBothEndings = (definition: string) =>
    definition.includes("revoked_at is null") && definition.includes("closed_at is null");

  if (!hasClosedAt) {
    const revokedOnly =
      uniqueIndex !== undefined &&
      uniqueIndex.includes("unique") &&
      uniqueIndex.includes("revoked_at is null") &&
      !uniqueIndex.includes("closed_at");

    if (hasDeviceLabel || liveIndex !== undefined || !revokedOnly) {
      throw new SchemaMigrationError(
        "SCHEMA_MIGRATION_STATE_UNKNOWN",
        "the legacy session schema is neither the baseline nor an ending shape",
      );
    }

    return "baseline";
  }

  const constraint = await client.query<{ total: number }>(
    `select count(*)::int as total from pg_constraint
      where conrelid = format('%I.%I', current_schema(), 'session')::regclass
        and conname = 'session_ending_ck'`,
  );

  if (constraint.rows[0]?.total !== 1) {
    throw new SchemaMigrationError(
      "SCHEMA_MIGRATION_STATE_UNKNOWN",
      "the session table has closed_at but its ending constraint is missing",
    );
  }

  if (hasDeviceLabel) {
    const nonUniqueLive =
      liveIndex !== undefined && !liveIndex.includes("unique") && hasBothEndings(liveIndex);

    if (uniqueIndex !== undefined || !nonUniqueLive) {
      throw new SchemaMigrationError(
        "SCHEMA_MIGRATION_STATE_UNKNOWN",
        "the concurrent session schema must carry a non-unique live index and no unique live index",
      );
    }

    return "concurrent";
  }

  const uniqueLive =
    uniqueIndex !== undefined && uniqueIndex.includes("unique") && hasBothEndings(uniqueIndex);

  if (!uniqueLive || liveIndex !== undefined) {
    throw new SchemaMigrationError(
      "SCHEMA_MIGRATION_STATE_UNKNOWN",
      "the ending session schema must carry the unique live index and no concurrent live index",
    );
  }

  return "ending";
}

function normalizeIndexDefinition(definition: string): string {
  return definition.toLowerCase().replaceAll(/\s+/g, " ");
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
