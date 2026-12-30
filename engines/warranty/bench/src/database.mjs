import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, statSync, statfsSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runWarrantyMigrations } from "../../packages/postgres/dist/index.js";

const require = createRequire(new URL("../../packages/postgres/package.json", import.meta.url));
const { Pool } = require("pg");

const HOST = "127.0.0.1";
const APPLICATION_TABLES_GRANT = "select, insert, update, delete";
const TMPFS_MAGIC = 0x01021994;
const CLUSTER_SETTINGS = {
  experimental: "-c fsync=off -c full_page_writes=off -c synchronous_commit=off",
  durable: "-c fsync=on -c synchronous_commit=on -c full_page_writes=on",
};

function createPool(options) {
  const pool = new Pool(options);
  const checkedOut = new WeakSet();
  const connect = pool.connect.bind(pool);
  pool.on("error", () => {});
  pool.connect = (...args) => {
    if (args.length > 0) return connect(...args);
    return connect().then((client) => {
      if (!checkedOut.has(client)) {
        checkedOut.add(client);
        client.on("error", () => {});
      }
      return client;
    });
  };
  return pool;
}

export function createAppPool(url, max) {
  return createPool({ connectionString: url, max });
}

export async function openBenchDatabase(options = {}) {
  if (process.env.NODE_ENV === "production") {
    throw new Error("warranty bench refuses to run with NODE_ENV=production");
  }
  const durability = options.durability ?? "experimental";
  if (!Object.hasOwn(CLUSTER_SETTINGS, durability)) {
    throw new Error(`unknown bench durability mode: ${durability}`);
  }
  const explicit = process.env.WARRANTY_BENCH_DATABASE_URL;
  if (typeof explicit === "string" && explicit.length > 0) {
    return openOnExplicitServer(explicit);
  }
  return openOnThrowawayCluster(durability);
}

function addError(errors, error) {
  if (error !== undefined && error !== null) errors.push(error);
}

function throwIfErrors(errors, message) {
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, message, { cause: errors[0] });
}

async function endPool(pool, errors) {
  try {
    await pool.end();
  } catch (error) {
    addError(errors, error);
  }
}

function stopCluster(data, errors) {
  const stop = spawnSync("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"], {
    encoding: "utf8",
  });
  if (stop.error !== undefined) addError(errors, stop.error);
  else if (stop.status !== 0) {
    addError(
      errors,
      new Error(`pg_ctl stop failed (exit ${String(stop.status)}): ${(stop.stderr ?? "").trim()}`),
    );
  }
}

function removePath(path, errors, options) {
  try {
    rmSync(path, options);
  } catch (error) {
    addError(errors, error);
  }
}

async function openOnExplicitServer(serverUrl) {
  const parsed = validServerUrl(serverUrl, "WARRANTY_BENCH_DATABASE_URL");
  const explicitTempDir = null;
  const adminServer = createPool({ connectionString: parsed.toString(), max: 2 });
  try {
    await adminServer.query("select 1");
  } catch (error) {
    const errors = [error];
    await endPool(adminServer, errors);
    throwIfErrors(errors, "explicit bench server failed and admin pool close failed");
  }
  let provisioned;
  try {
    provisioned = await provisionDatabase(adminServer, parsed.toString(), "explicit-server");
  } catch (error) {
    const errors = [error];
    await endPool(adminServer, errors);
    throwIfErrors(errors, "explicit bench provisioning failed and admin pool close failed");
  }
  let disposePromise = null;
  return {
    ...provisioned,
    tempDir: explicitTempDir,
    dispose() {
      if (disposePromise === null) {
        disposePromise = (async () => {
          const errors = [];
          await endPool(provisioned.adminPool, errors);
          try {
            await cleanupDatabase(adminServer, provisioned);
          } catch (error) {
            addError(errors, error);
          }
          await endPool(adminServer, errors);
          throwIfErrors(errors, "cleanup explicit warranty bench database failed");
        })();
      }
      return disposePromise;
    },
  };
}

async function openOnThrowawayCluster(durability) {
  const data = mkdtempSync(join(tmpdir(), "warranty-bench-pg-"));
  const log = `${data}.log`;
  const tempDir = { path: data, tmpfs: isTmpfs(data) };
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
        CLUSTER_SETTINGS[durability],
      "-l",
      log,
      "start",
    ]);
    started = true;
    waitUntilReady(port);
    const serverUrl = `postgres://postgres@${HOST}:${String(port)}/postgres`;
    adminServer = createPool({ connectionString: serverUrl, max: 2 });
    const provisioned = await provisionDatabase(adminServer, serverUrl, "throwaway-cluster");
    let disposePromise = null;
    return {
      ...provisioned,
      tempDir,
      dispose() {
        if (disposePromise === null) {
          disposePromise = (async () => {
            const errors = [];
            await endPool(provisioned.adminPool, errors);
            try {
              await cleanupDatabase(adminServer, provisioned);
            } catch (error) {
              addError(errors, error);
            }
            await endPool(adminServer, errors);
            if (started) {
              stopCluster(data, errors);
              started = false;
            }
            removePath(data, errors, { recursive: true, force: true });
            removePath(log, errors, { force: true });
            throwIfErrors(errors, "cleanup throwaway warranty bench cluster failed");
          })();
        }
        return disposePromise;
      },
    };
  } catch (error) {
    const cleanupErrors = [error];
    if (adminServer !== null) await endPool(adminServer, cleanupErrors);
    if (started) {
      stopCluster(data, cleanupErrors);
      started = false;
    }
    removePath(data, cleanupErrors, { recursive: true, force: true });
    removePath(log, cleanupErrors, { force: true });
    throwIfErrors(cleanupErrors, "throwaway cluster setup failed and cleanup failed");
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
  const adminPool = createPool({ connectionString: databaseUrl.toString(), max: 4 });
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
    const errors = [error];
    await endPool(adminPool, errors);
    try {
      await cleanupDatabase(adminServer, { databaseName, role });
    } catch (cleanupError) {
      addError(errors, cleanupError);
    }
    throwIfErrors(errors, "provisioning warranty bench database failed and cleanup failed");
    throw error;
  }
}

async function cleanupDatabase(adminServer, { databaseName, role }) {
  const errors = [];
  try {
    await adminServer.query(
      "select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()",
      [databaseName],
    );
  } catch (error) {
    addError(errors, error);
  }
  try {
    await adminServer.query(`drop database if exists ${databaseName}`);
  } catch (error) {
    addError(errors, error);
  }
  try {
    await adminServer.query(`drop role if exists ${role}`);
  } catch (error) {
    addError(errors, error);
  }
  throwIfErrors(errors, `cleanup warranty bench database ${databaseName} failed`);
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
    fsync === "on" && synchronousCommit === "on" && fullPageWrites === "on";
  return {
    version: String(version.rows[0]?.version ?? "unknown"),
    fsync,
    synchronousCommit,
    fullPageWrites,
    source,
    durabilityClass: durableSettings ? "durable-settings" : "experimental",
  };
}

function isTmpfs(path) {
  try {
    return statfsSync(path).type === TMPFS_MAGIC;
  } catch {
    return null;
  }
}

function directorySizeBytes(dir) {
  let total = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) stack.push(path);
      else if (entry.isFile()) {
        try {
          total += statSync(path).size;
        } catch {
          return null;
        }
      }
    }
  }
  return total;
}

export async function readBenchDiskUsage(database) {
  if (database === null || database === undefined) return null;
  let databaseBytes = null;
  try {
    const result = await database.adminPool.query(
      "select pg_database_size(current_database())::bigint as bytes",
    );
    const raw = result.rows[0]?.bytes;
    const parsed = typeof raw === "number" ? raw : Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) databaseBytes = parsed;
  } catch {
    databaseBytes = null;
  }
  const dataDirBytes = database.tempDir?.path ? directorySizeBytes(database.tempDir.path) : null;
  return { databaseBytes, dataDirBytes };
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
