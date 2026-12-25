import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runWarrantyMigrations } from "../../packages/postgres/dist/index.js";

const require = createRequire(new URL("../../packages/postgres/package.json", import.meta.url));
const { Pool } = require("pg");

const HOST = "127.0.0.1";
const APPLICATION_TABLES_GRANT = "select, insert, update, delete";

export function createAppPool(url, max) {
  return new Pool({ connectionString: url, max });
}

export async function openBenchDatabase() {
  if (process.env.NODE_ENV === "production") {
    throw new Error("warranty bench refuses to run with NODE_ENV=production");
  }
  const explicit = process.env.WARRANTY_BENCH_DATABASE_URL;
  if (typeof explicit === "string" && explicit.length > 0) {
    return openOnExplicitServer(explicit);
  }
  return openOnThrowawayCluster();
}

async function openOnExplicitServer(serverUrl) {
  const parsed = validServerUrl(serverUrl, "WARRANTY_BENCH_DATABASE_URL");
  const adminServer = new Pool({ connectionString: parsed.toString(), max: 2 });
  try {
    await adminServer.query("select 1");
  } catch (error) {
    await adminServer.end().catch(() => {});
    throw error;
  }
  try {
    const provisioned = await provisionDatabase(adminServer, parsed.toString(), "explicit-server");
    return {
      ...provisioned,
      async dispose() {
        await provisioned.adminPool.end().catch(() => {});
        await cleanupDatabase(adminServer, provisioned);
        await adminServer.end().catch(() => {});
      },
    };
  } catch (error) {
    await adminServer.end().catch(() => {});
    throw error;
  }
}

async function openOnThrowawayCluster() {
  const data = mkdtempSync(join(tmpdir(), "warranty-bench-pg-"));
  const log = `${data}.log`;
  let started = false;
  let adminServer = null;
  try {
    const port = await freePort();
    run("initdb", ["-D", data, "-U", "postgres", "--auth=trust", "-E", "UTF8", "--locale=C"]);
    run("pg_ctl", [
      "-D",
      data,
      "-o",
      `-p ${port} -c listen_addresses=${HOST} -c unix_socket_directories=${data} ` +
        "-c fsync=off -c full_page_writes=off -c synchronous_commit=off",
      "-l",
      log,
      "start",
    ]);
    started = true;
    waitUntilReady(port);
    const serverUrl = `postgres://postgres@${HOST}:${String(port)}/postgres`;
    adminServer = new Pool({ connectionString: serverUrl, max: 2 });
    const provisioned = await provisionDatabase(adminServer, serverUrl, "throwaway-cluster");
    return {
      ...provisioned,
      async dispose() {
        try {
          await provisioned.adminPool.end().catch(() => {});
          await cleanupDatabase(adminServer, provisioned);
        } finally {
          await adminServer.end().catch(() => {});
          if (started) {
            spawnSync("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"], {
              stdio: "ignore",
            });
          }
          rmSync(data, { recursive: true, force: true });
          rmSync(log, { force: true });
        }
      },
    };
  } catch (error) {
    if (adminServer !== null) await adminServer.end().catch(() => {});
    if (started) {
      spawnSync("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"], { stdio: "ignore" });
    }
    rmSync(data, { recursive: true, force: true });
    rmSync(log, { force: true });
    throw error;
  }
}

async function provisionDatabase(adminServer, serverUrl, source) {
  const suffix = randomBytes(8).toString("hex");
  const databaseName = `warranty_bench_${suffix}`;
  const role = `warranty_bench_app_${suffix}`;
  const password = randomBytes(16).toString("hex");
  const adminUrl = new URL(serverUrl);
  const databaseUrl = new URL(serverUrl);
  databaseUrl.pathname = `/${databaseName}`;

  await adminServer.query(`create database ${databaseName}`);
  const adminPool = new Pool({ connectionString: databaseUrl.toString(), max: 4 });
  try {
    const migrationResult = await runWarrantyMigrations(adminPool, {
      appliedBy: "warranty-bench",
    });
    await adminPool.query(
      `create role ${role} login password '${password}' ` +
        "nosuperuser nocreatedb nocreaterole nobypassrls",
    );
    await adminPool.query(`grant usage on schema warranty to ${role}`);
    await adminPool.query(
      `grant ${APPLICATION_TABLES_GRANT} on all tables in schema warranty to ${role}`,
    );
    const pgInfo = await readPgInfo(adminPool, source);
    const appUrl = new URL(databaseUrl.toString());
    appUrl.username = role;
    appUrl.password = password;
    return {
      databaseName,
      role,
      password,
      adminUrl,
      adminPool,
      appUrl: appUrl.toString(),
      pgInfo,
      migrationsApplied: migrationResult.applied,
    };
  } catch (error) {
    await adminPool.end().catch(() => {});
    await cleanupDatabase(adminServer, { databaseName, role });
    throw error;
  }
}

async function cleanupDatabase(adminServer, { databaseName, role }) {
  await adminServer
    .query(
      "select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()",
      [databaseName],
    )
    .catch(() => {});
  await adminServer.query(`drop database if exists ${databaseName}`);
  await adminServer.query(`drop role if exists ${role}`);
}

async function readPgInfo(adminPool, source) {
  const version = await adminPool.query("select version() as version");
  const settings = await adminPool.query(
    "select current_setting('fsync') as fsync, " +
      "current_setting('synchronous_commit') as synchronous_commit, " +
      "current_setting('full_page_writes') as full_page_writes",
  );
  const row = settings.rows[0] ?? {};
  const fsync = String(row.fsync ?? "unknown");
  const synchronousCommit = String(row.synchronous_commit ?? "unknown");
  const fullPageWrites = String(row.full_page_writes ?? "unknown");
  const durableSettings =
    source === "explicit-server" &&
    fsync === "on" &&
    synchronousCommit === "on" &&
    fullPageWrites === "on";
  return {
    version: String(version.rows[0]?.version ?? "unknown"),
    fsync,
    synchronousCommit,
    fullPageWrites,
    source,
    durabilityClass: durableSettings ? "production-like" : "experimental",
  };
}

function validServerUrl(value, name) {
  const parsed = new URL(value);
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(`${name} must be a postgres URL`);
  }
  return parsed;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, HOST, () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.error !== undefined) {
    throw new Error(`${command} is not available: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed (exit ${String(result.status)}): ${result.stderr.trim()}`,
    );
  }
}

function waitUntilReady(port) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const result = spawnSync("pg_isready", ["-h", HOST, "-p", String(port)], {
      stdio: "ignore",
    });
    if (result.status === 0) return;
    spawnSync("sleep", ["0.1"]);
  }
  throw new Error(`Postgres did not respond on ${HOST}:${String(port)}`);
}
