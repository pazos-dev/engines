import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import os from "node:os";
import process from "node:process";

import { Pool } from "pg";
import { CompanyScope, CostingCommands } from "@pazos-dev/valuation-core";

import { PgValuationDb, runValuationMigrations } from "../dist/index.js";
import { ensureTestDatabase } from "./ensure-test-database.mjs";

const SIZES = [1000, 10000];
const BASE_TIME = "2026-01-01T00:00:00.000Z";

function milliseconds(value) {
  return value.toFixed(2);
}

async function prepareAppPool(admin, databaseUrl) {
  const suffix = new URL(databaseUrl).pathname.slice("/valuation_test_".length);
  const role = `valuation_app_${suffix}`;
  const password = randomBytes(16).toString("hex");
  await admin.query(
    `create role ${role} login password '${password}' nosuperuser nocreatedb nocreaterole nobypassrls`,
  );
  await admin.query(`grant usage on schema valuation to ${role}`);
  const tables = await admin.query(
    `select tablename from pg_tables
      where schemaname = 'valuation' and tablename <> 'schema_migrations'`,
  );
  for (const row of tables.rows) {
    await admin.query(
      `grant select, insert, update, delete on table valuation.${row.tablename} to ${role}`,
    );
  }
  const url = new URL(databaseUrl);
  url.username = role;
  url.password = password;
  return new Pool({ connectionString: url.toString() });
}

async function seedCompany(admin, companyId, articleId, warehouseId, layers) {
  const client = await admin.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.company_id', $1, true)", [companyId]);
    await client.query(
      `insert into valuation.settings
         (company_id, functional_currency_code, functional_currency_scale, updated_at)
       values ($1, 'USD', 2, $2::timestamptz)`,
      [companyId, BASE_TIME],
    );
    await client.query(
      `insert into valuation.method_configs (company_id, id, method, warehouse_id, recorded_at)
       values ($1, $2, 'fifo', null, $3::timestamptz)`,
      [companyId, `${companyId}-config`, BASE_TIME],
    );
    await client.query(
      `insert into valuation.cost_entries
         (company_id, id, article_id, warehouse_id, source_kind, source_reference_id, quantity,
          document_minor_units, document_currency_code, document_currency_scale,
          exchange_rate_from_code, exchange_rate_from_scale, exchange_rate_to_code,
          exchange_rate_to_scale, exchange_rate_factor, functional_minor_units,
          functional_currency_code, functional_currency_scale, unit_cost, occurred_at, recorded_at)
       select $1,
              $1 || '-entry-' || lpad(i::text, 6, '0'),
              $3,
              $4,
              'purchase',
              $1 || '-purchase-' || i,
              '1',
              100,
              'USD',
              2,
              null, null, null, null, null,
              100,
              'USD',
              2,
              '1.000000000000',
              $5::timestamptz + (i * interval '1 second'),
              $5::timestamptz + (i * interval '1 second')
         from generate_series(1, $2::int) as series(i)`,
      [companyId, layers, articleId, warehouseId, BASE_TIME],
    );
    await client.query(
      `insert into valuation.cost_layers
         (company_id, id, entry_id, article_id, warehouse_id, source_kind, source_reference_id,
          quantity, remaining_quantity, remaining_cost_minor_units, currency_code,
          currency_scale, sequence, occurred_at, recorded_at)
       select $1,
              $1 || '-entry-' || lpad(i::text, 6, '0'),
              $1 || '-entry-' || lpad(i::text, 6, '0'),
              $3,
              $4,
              'purchase',
              $1 || '-purchase-' || i,
              '1',
              '1',
              100,
              'USD',
              2,
              i - 1,
              $5::timestamptz + (i * interval '1 second'),
              $5::timestamptz + (i * interval '1 second')
         from generate_series(1, $2::int) as series(i)`,
      [companyId, layers, articleId, warehouseId, BASE_TIME],
    );
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function layerXmins(admin, companyId) {
  const result = await admin.query(
    `select id, xmin::text as xmin
       from valuation.cost_layers
      where company_id = $1`,
    [companyId],
  );
  return new Map(result.rows.map((row) => [row.id, row.xmin]));
}

function diffRows(before, after) {
  let updated = 0;
  let inserted = 0;
  let deleted = 0;
  for (const [id, xmin] of before) {
    if (!after.has(id)) {
      deleted += 1;
    } else if (after.get(id) !== xmin) {
      updated += 1;
    }
  }
  for (const id of after.keys()) {
    if (!before.has(id)) {
      inserted += 1;
    }
  }
  return { updated, inserted, deleted };
}

async function main() {
  const database = await ensureTestDatabase();
  const admin = new Pool({ connectionString: database.url });
  let app;
  let db;
  try {
    await runValuationMigrations(admin);
    app = await prepareAppPool(admin, database.url);
    await app.query("select 1");
    db = PgValuationDb.fromPool(app, {
      clock: { now: () => new Date() },
      idGenerator: {
        newId: () => randomBytes(12).toString("hex"),
      },
    });

    const version = await admin.query("show server_version");
    const results = [];
    for (const layers of SIZES) {
      const companyId = `company-bench-${layers}`;
      const articleId = "article-bench";
      const warehouseId = "warehouse-bench";
      const seedStarted = performance.now();
      await seedCompany(admin, companyId, articleId, warehouseId, layers);
      const seedMs = performance.now() - seedStarted;

      const before = await layerXmins(admin, companyId);
      const occurredAt = new Date(Date.parse(BASE_TIME) + (layers + 10) * 1000).toISOString();
      const issueStarted = performance.now();
      const result = await CostingCommands.recordIssue(db.unitOfWork, new CompanyScope(companyId), {
        articleId,
        warehouseId,
        source: { kind: "movement", referenceId: `${companyId}-sale-1` },
        quantity: "1",
        occurredAt,
      });
      const issueMs = performance.now() - issueStarted;
      if (result.status !== "created") {
        throw new Error(`unexpected issue status ${result.status} for ${companyId}`);
      }
      const after = await layerXmins(admin, companyId);
      if (after.size !== layers) {
        throw new Error(`expected ${layers} layers after issue, got ${after.size}`);
      }
      const touched = diffRows(before, after);
      results.push({ layers, seedMs, issueMs, touched });
    }

    const rows = results
      .map(
        (entry) =>
          `| ${entry.layers} | ${milliseconds(entry.seedMs)} | ${milliseconds(entry.issueMs)} | ` +
          `${entry.touched.updated} | ${entry.touched.inserted} | ${entry.touched.deleted} |`,
      )
      .join("\n");

    console.log(`# FIFO persistence benchmark

Generated: ${new Date().toISOString()} (single run, no thresholds)

## Environment

- Node.js: ${process.version}
- PostgreSQL: ${version.rows[0].server_version}
- Platform: ${os.platform()} ${os.release()} (${os.arch()})
- CPU: ${os.cpus()[0]?.model ?? "unknown"}
- Memory: ${(os.totalmem() / 1024 / 1024 / 1024).toFixed(1)} GiB
- Database: throwaway cluster via scripts/ensure-test-database.mjs with migrations 0001-0003 and a
  non-superuser application role without BYPASSRLS

## Method

Each company is seeded with direct SQL (settings, FIFO config, cost entries and cost layers), then
one issue of 1 unit runs through CostingCommands.recordIssue. Issue latency includes reading and
rehydrating the full FIFO state, updating the cost of sale, outbox and idempotency writes, and saving
the diffed layer set. Rows touched counts cost_layers rows whose xmin changed, plus inserted and
deleted rows, comparing xmin before and after the issue.

## Results

| Layers | Seed (ms) | 1-unit issue (ms) | Layer rows updated | Layer rows inserted | Layer rows deleted |
| --- | ---: | ---: | ---: | ---: | ---: |
${rows}

## Notes

- Observed numbers from one run on this machine; they are evidence, not a fixed threshold.
- Seeding is direct SQL and is excluded from issue latency.
- No commit identifier is embedded because the report is generated from an uncommitted worktree.`);
  } finally {
    await db?.close();
    await app?.end().catch(() => {});
    await admin.end().catch(() => {});
    await database.dispose();
  }
}

await main();
