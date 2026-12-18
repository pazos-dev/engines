import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST = "127.0.0.1";

/**
 * Base desechable para los tests del adaptador.
 *
 * Con `PARTY_TEST_DATABASE_URL` definida se usa esa base (el runner no la crea ni la borra). Sin
 * ella se levanta un cluster descartable en `tmpdir` con un puerto libre, para que los tests nunca
 * tomen la conexion `DATABASE_URL` de produccion ni compartan datos con otra base.
 */
export async function ensureTestDatabase() {
  if (process.env.NODE_ENV === "production") {
    throw new Error("party tests refuse to run with NODE_ENV=production");
  }

  const explicit = process.env.PARTY_TEST_DATABASE_URL;
  if (typeof explicit === "string" && explicit.length > 0) {
    return { url: explicit, dispose() {} };
  }

  const data = mkdtempSync(join(tmpdir(), "party-pg-"));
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

    return {
      url: `postgres://postgres@${HOST}:${port}/postgres`,
      dispose() {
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
