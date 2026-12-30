import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";

import { TreasuryMigrationError } from "./errors.js";

const MIGRATIONS_DIR = fileURLToPath(new URL("../migrations/", import.meta.url));
const FILE = /^(\d{4})_([a-z0-9]+(?:[-_][a-z0-9]+)*)\.(up|down)\.sql$/;
const LOCK_KEY = "hashtextextended('treasury.schema_migrations', 0)";
const DEFAULT_APPLIED_BY = "treasury-migrations";

export interface TreasuryMigration {
  readonly version: string;
  readonly name: string;
  readonly up: string;
  readonly down: string | null;
  readonly checksum: string;
}

/** Lee las migraciones del paquete en orden de version; un archivo invalido corta el runner. */
export function loadTreasuryMigrations(directory = MIGRATIONS_DIR): readonly TreasuryMigration[] {
  const found = new Map<string, { name: string; up?: string; down?: string }>();

  for (const file of readdirSync(directory).toSorted()) {
    if (!file.endsWith(".sql")) {
      continue;
    }

    const match = FILE.exec(file);
    if (match === null) {
      throw new TreasuryMigrationError(
        "MIGRATION_INVALID_FILE",
        `${file} does not follow NNNN_<name>.{up,down}.sql`,
      );
    }

    const [, version = "", name = "", direction = ""] = match;
    const entry = found.get(version) ?? { name };
    if (entry.name !== name) {
      throw new TreasuryMigrationError(
        "MIGRATION_INVALID_FILE",
        `migration ${version} has two names: ${entry.name} and ${name}`,
      );
    }
    if (direction === "up") {
      entry.up = join(directory, file);
    } else {
      entry.down = join(directory, file);
    }
    found.set(version, entry);
  }

  return [...found.entries()]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([version, entry]) => {
      if (entry.up === undefined) {
        throw new TreasuryMigrationError(
          "MIGRATION_MISSING_UP",
          `migration ${version} has no up file`,
        );
      }
      const content = readFileSync(entry.up, "utf8");
      return {
        version,
        name: entry.name,
        up: entry.up,
        down: entry.down ?? null,
        checksum: createHash("sha256").update(content, "utf8").digest("hex"),
      };
    });
}

/**
 * Aplica las migraciones pendientes del schema `treasury` en orden, con bloqueo consultivo y
 * checksum. `treasury.schema_migrations` guarda version, nombre, checksum, fecha y quien la aplico.
 * Si un archivo ya aplicado cambio o desaparecio, el runner falla antes de aplicar nada.
 */
export async function runTreasuryMigrations(
  pool: Pool,
  options: { readonly appliedBy?: string } = {},
): Promise<{ readonly applied: readonly string[] }> {
  const client = await pool.connect();
  const applied: string[] = [];

  try {
    await client.query(`select pg_advisory_lock(${LOCK_KEY})`);
    await client.query("create schema if not exists treasury");
    await client.query(
      `create table if not exists treasury.schema_migrations (
        version text primary key,
        name text not null,
        checksum text not null,
        applied_at timestamptz not null default now(),
        applied_by text not null
      )`,
    );

    const migrations = loadTreasuryMigrations();
    const { rows } = await client.query<{ version: string; checksum: string }>(
      "select version, checksum from treasury.schema_migrations",
    );
    const stored = new Map(rows.map((row) => [row.version, row.checksum]));

    for (const [version, checksum] of stored) {
      const migration = migrations.find((entry) => entry.version === version);
      if (migration === undefined) {
        throw new TreasuryMigrationError(
          "MIGRATION_MISSING",
          `migration ${version} is applied but missing from the repository`,
        );
      }
      if (migration.checksum !== checksum) {
        throw new TreasuryMigrationError(
          "MIGRATION_CHECKSUM_MISMATCH",
          `migration ${version} changed after it was applied`,
        );
      }
    }

    for (const migration of migrations) {
      if (stored.has(migration.version)) {
        continue;
      }

      await client.query("begin");
      try {
        await client.query(readFileSync(migration.up, "utf8"));
        await client.query(
          `insert into treasury.schema_migrations (version, name, checksum, applied_by)
           values ($1, $2, $3, $4)`,
          [
            migration.version,
            migration.name,
            migration.checksum,
            options.appliedBy ?? DEFAULT_APPLIED_BY,
          ],
        );
        await client.query("commit");
      } catch (error) {
        await client.query("rollback").catch(() => undefined);
        throw error;
      }
      applied.push(migration.version);
    }

    return { applied };
  } finally {
    await client.query(`select pg_advisory_unlock(${LOCK_KEY})`).catch(() => undefined);
    client.release();
  }
}

/** Revierte la ultima migracion aplicada (solo desarrollo/tests) y borra su fila del libro. */
export async function rollbackLastTreasuryMigration(pool: Pool): Promise<string | null> {
  const client = await pool.connect();

  try {
    await client.query(`select pg_advisory_lock(${LOCK_KEY})`);
    const ledger = await client.query<{ name: string | null }>(
      "select to_regclass('treasury.schema_migrations') as name",
    );
    if (ledger.rows[0] === undefined || ledger.rows[0].name === null) {
      return null;
    }

    const { rows } = await client.query<{ version: string }>(
      "select version from treasury.schema_migrations order by version desc limit 1",
    );
    const version = rows[0]?.version;
    if (version === undefined) {
      return null;
    }

    const migration = loadTreasuryMigrations().find((entry) => entry.version === version);
    if (migration === undefined) {
      throw new TreasuryMigrationError(
        "MIGRATION_MISSING",
        `migration ${version} is applied but missing from the repository`,
      );
    }
    if (migration.down === null) {
      throw new TreasuryMigrationError(
        "MIGRATION_MISSING_DOWN",
        `migration ${version} has no down file`,
      );
    }

    await client.query("begin");
    try {
      await client.query(readFileSync(migration.down, "utf8"));
      await client.query("delete from treasury.schema_migrations where version = $1", [version]);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    }
    return version;
  } finally {
    await client.query(`select pg_advisory_unlock(${LOCK_KEY})`).catch(() => undefined);
    client.release();
  }
}
