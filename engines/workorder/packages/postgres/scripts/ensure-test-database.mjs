import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pool } from "pg";

const HOST = "127.0.0.1";

/**
 * Base desechable para los tests del adaptador WorkOrder.
 *
 * - Con `WORKORDER_TEST_DATABASE_URL` se usa solo como servidor administrativo: se crea una base
 *   temporal unica para esta corrida y se borra al terminar; los tests nunca tocan la base indicada.
 * - Sin ella se levanta un cluster descartable en `tmpdir` con un puerto libre.
 * - En ambos casos la conexion de tests es una base temporal `workorder_test_<hex>`.
 */
export async function ensureTestDatabase() {
  if (process.env.NODE_ENV === "production") {
    throw new Error("workorder tests refuse to run with NODE_ENV=production");
  }

  const explicit = process.env.WORKORDER_TEST_DATABASE_URL;
  if (typeof explicit === "string" && explicit.length > 0) {
    return temporaryDatabaseOn(explicit);
  }

  const data = mkdtempSync(join(tmpdir(), "workorder-pg-"));
  const log = `${data}.log`;
  let started = false;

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

    const temporary = await temporaryDatabaseOn(`postgres://postgres@${HOST}:${port}/postgres`);
    return {
      url: temporary.url,
      async dispose() {
        await temporary.dispose();
        if (started) {
          spawnSync("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"], { stdio: "ignore" });
        }
        rmSync(data, { recursive: true, force: true });
        rmSync(log, { force: true });
      },
    };
  } catch (error) {
    if (started) {
      spawnSync("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"], { stdio: "ignore" });
    }
    rmSync(data, { recursive: true, force: true });
    rmSync(log, { force: true });
    throw error;
  }
}

async function temporaryDatabaseOn(serverUrl) {
  const parsed = new URL(serverUrl);
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error("WORKORDER_TEST_DATABASE_URL must be a postgres URL");
  }

  const suffix = randomBytes(8).toString("hex");
  const name = `workorder_test_${suffix}`;
  const roleName = `workorder_app_${suffix}`;
  const admin = new Pool({ connectionString: serverUrl });
  try {
    await admin.query(`create database ${name}`);
  } catch (error) {
    await admin.end();
    throw error;
  }

  const testUrl = new URL(serverUrl);
  testUrl.pathname = `/${name}`;

  return {
    url: testUrl.toString(),
    async dispose() {
      try {
        await admin.query(
          "select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()",
          [name],
        );
        await admin.query(`drop database if exists ${name}`);
        await admin.query(`drop role if exists ${roleName}`);
      } finally {
        await admin.end();
      }
    },
  };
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
    throw new Error(`${command} no esta disponible: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed (exit ${result.status}): ${result.stderr.trim()}`,
    );
  }
}

function waitUntilReady(port) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const result = spawnSync("pg_isready", ["-h", HOST, "-p", String(port)], { stdio: "ignore" });
    if (result.status === 0) return;
    spawnSync("sleep", ["0.1"]);
  }
  throw new Error(`Postgres no respondio en ${HOST}:${port}`);
}
