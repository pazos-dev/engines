import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { parseArgs } from "node:util";

import { Pool } from "pg";

import { PgSession, WorkOrderDb } from "@pazos-dev/workorder-postgres";

import { contention, orderCases } from "./cases.mjs";
import { createDatabase, openCluster } from "./database.mjs";
import { instrument } from "./instrument.mjs";
import { measureCase } from "./measure.mjs";
import { seedOrders } from "./orders.mjs";
import { renderReport } from "./report.mjs";

const PROFILES = {
  full: { sizes: "5,100,500", samples: "100", warmup: "5", runs: "3", writers: "4,16" },
  quick: { sizes: "5,100", samples: "10", warmup: "2", runs: "1", writers: "4" },
};
// Ordenes abiertas sobre las que rotan las mutaciones.
const OPEN_ORDERS = 50;
// Los datos son fijos; la semilla se informa para que el reporte declare que no hay azar.
const SEED = "ninguna (datos deterministas, sin PRNG)";

function readOptions() {
  const flags = ["profile", "sizes", "samples", "warmup", "runs", "writers", "durability"];
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((argument) => argument !== "--"),
    options: {
      ...Object.fromEntries(flags.map((flag) => [flag, { type: "string" }])),
      "no-write": { type: "boolean", default: false },
    },
  });
  const profile = values.profile ?? "full";
  if (!Object.hasOwn(PROFILES, profile)) throw new Error("--profile must be full or quick");
  const merged = { durability: "durable", ...PROFILES[profile], ...values };
  const integer = (flag, text, min) => {
    const value = Number(text);
    if (!Number.isInteger(value) || value < min) {
      throw new Error(`--${flag} must be an integer from ${min}`);
    }
    return value;
  };
  const list = (flag) => merged[flag].split(",").map((text) => integer(flag, text, 1));
  if (!["durable", "experimental"].includes(merged.durability)) {
    throw new Error("--durability must be durable or experimental");
  }
  return {
    profile,
    durability: merged.durability,
    sizes: list("sizes"),
    writers: list("writers"),
    samples: integer("samples", merged.samples, 1),
    warmup: integer("warmup", merged.warmup, 0),
    runs: integer("runs", merged.runs, 1),
    seed: SEED,
    write: !values["no-write"],
  };
}

async function runSize(cluster, options, lineCount, run) {
  const database = await createDatabase(cluster);
  const app = new Pool({ connectionString: database.appUrl, max: 1, idleTimeoutMillis: 0 });
  const writers = Math.max(...options.writers);
  const parallel = new Pool({ connectionString: database.appUrl, max: writers });
  const clock = { now: () => new Date() };
  try {
    const probe = instrument(app);
    const { unitOfWork } = WorkOrderDb.fromSession(new PgSession(probe.pool), { clock });
    const open = Math.max(OPEN_ORDERS, writers);
    const closable = options.samples + options.warmup;
    const seeded = await seedOrders(
      { unitOfWork, admin: database.admin },
      { lineCount, open, closable },
    );

    const results = [];
    const runId = `${lineCount}-${run}`;
    for (const [name, operation] of orderCases(unitOfWork, { lineCount, open, runId, ...seeded })) {
      const measured = await measureCase(
        { admin: database.admin, app, probe },
        { samples: options.samples, warmup: options.warmup, operation },
      );
      results.push({ lines: lineCount, name, ...measured });
      console.log(
        `run ${run} lines ${lineCount} ${name}: p50 ${measured.p50.toFixed(2)} ms, ` +
          `rows ${measured.rows.toFixed(1)}, wal ${measured.walBytes.toFixed(0)} B`,
      );
    }

    const shared = WorkOrderDb.fromSession(new PgSession(parallel), { clock });
    const contended = [];
    for (const count of options.writers) {
      for (const sameOrder of [true, false]) {
        const target = sameOrder ? "la misma" : "una por escritor";
        const measured = await contention(shared.unitOfWork, {
          writers: count,
          sameOrder,
          operations: options.samples,
          lineCount,
          runId: `${runId}-${count}-${sameOrder}`,
        });
        contended.push({ lines: lineCount, writers: count, target, ...measured });
        console.log(
          `run ${run} lines ${lineCount} writers ${count} ${target}: ` +
            `${measured.opsPerSecond.toFixed(1)} ops/s, conflicts/op ${measured.conflictsPerOp.toFixed(2)}`,
        );
      }
    }
    const { rows } = await database.admin.query(
      `select version() as version, current_setting('fsync') as fsync,
              current_setting('synchronous_commit') as sync,
              current_setting('full_page_writes') as fpw`,
    );
    return { results, contended, server: rows[0] };
  } finally {
    await Promise.all([app.end(), parallel.end(), database.admin.end()]);
  }
}

function environmentOf(cluster, server) {
  const git = (...args) => spawnSync("git", args, { encoding: "utf8" }).stdout?.trim() || "unknown";
  const dirty = spawnSync("git", ["status", "--porcelain"], { encoding: "utf8" }).stdout;
  return {
    date: new Date().toISOString(),
    commit: git("rev-parse", "--short=7", "HEAD"),
    branch: git("branch", "--show-current"),
    dirty: dirty ? "sí" : "no",
    command: ["node", "src/main.mjs", ...process.argv.slice(2)].join(" "),
    cpu: `${cpus().length} vCPU — ${cpus()[0]?.model ?? "unknown"}`,
    memory: `${(totalmem() / 2 ** 30).toFixed(1)} GB`,
    node: `${process.version} (${process.platform}/${process.arch})`,
    postgres:
      `PostgreSQL: ${server.version} (fsync=${server.fsync}, synchronous_commit=${server.sync}, ` +
      `full_page_writes=${server.fpw}, autovacuum=off); cluster descartable local, ` +
      `data dir en ${cluster.filesystem}`,
  };
}

const options = readOptions();
const cluster = await openCluster(options.durability);
try {
  const results = [];
  const contended = [];
  let server;
  for (let run = 1; run <= options.runs; run += 1) {
    for (const lineCount of options.sizes) {
      const outcome = await runSize(cluster, options, lineCount, run);
      results.push(...outcome.results);
      contended.push(...outcome.contended);
      server = outcome.server;
    }
  }
  const environment = environmentOf(cluster, server);
  const report = renderReport({ environment, options, results, contended });
  console.log(report);
  if (options.write) {
    const directory = new URL("../results/", import.meta.url);
    mkdirSync(directory, { recursive: true });
    const name = `${environment.date.slice(0, 10)}-${environment.commit}-${options.sizes.join("-")}.md`;
    writeFileSync(new URL(name, directory), report);
    console.log(`written results/${name}`);
  }
} finally {
  cluster.stop();
}
