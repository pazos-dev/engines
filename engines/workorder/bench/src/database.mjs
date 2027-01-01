// Cluster descartable en tmpdir, como el de los tests. No lee DATABASE_URL ni ninguna otra URL.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Pool } from "pg";

import { runWorkOrderMigrations } from "@pazos-dev/workorder-postgres";

const HOST = "127.0.0.1";

// autovacuum y checkpoints periodicos apagados: el WAL medido es solo el de las operaciones.
// wal_keep_size conserva el tramo medido hasta que pg_walinspect lo lee.
const COMMON =
  "-c autovacuum=off -c checkpoint_timeout=1h -c max_wal_size=8GB -c wal_keep_size=4GB";
const DURABILITY = {
  durable: "-c fsync=on -c synchronous_commit=on -c full_page_writes=on",
  experimental: "-c fsync=off -c synchronous_commit=off -c full_page_writes=off",
};

export async function openCluster(durability) {
  const data = mkdtempSync(join(tmpdir(), "workorder-bench-pg-"));
  const log = `${data}.log`;
  let started = false;
  const stop = () => {
    if (started) {
      spawnSync("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"], { stdio: "ignore" });
    }
    rmSync(data, { recursive: true, force: true });
    rmSync(log, { force: true });
  };
  let port;
  try {
    port = await freePort();
    run("initdb", ["-D", data, "-U", "postgres", "--auth=trust", "-E", "UTF8", "--locale=C"]);
    const settings = `-p ${port} -c listen_addresses=${HOST} -c unix_socket_directories=${data}`;
    const options = `${settings} ${COMMON} ${DURABILITY[durability]}`;
    run("pg_ctl", ["-D", data, "-o", options, "-l", log, "-w", "start"]);
    started = true;
  } catch (error) {
    stop();
    throw error;
  }
  const url = new URL(`postgres://postgres@${HOST}:${String(port)}`);
  return { url, filesystem: filesystemOf(data), stop };
}

/** Base nueva con las migraciones y un rol de aplicacion sin BYPASSRLS. */
export async function createDatabase(cluster) {
  const name = `workorder_bench_${randomBytes(8).toString("hex")}`;
  const server = new Pool({ connectionString: new URL("/postgres", cluster.url).toString() });
  await server.query(`create database ${name}`);
  await server.end();
  const adminUrl = new URL(`/${name}`, cluster.url);
  const admin = new Pool({ connectionString: adminUrl.toString(), max: 2 });
  await runWorkOrderMigrations(admin, { appliedBy: "workorder-bench" });
  const role = `${name}_app`;
  await admin.query(`create role ${role} login nosuperuser nocreatedb nocreaterole nobypassrls`);
  await admin.query(`grant usage on schema workorder to ${role}`);
  await admin.query(
    `grant select, insert, update, delete on all tables in schema workorder to ${role}`,
  );
  await admin.query("create extension if not exists pg_walinspect");
  const appUrl = new URL(adminUrl);
  appUrl.username = role;
  const drop = async () => {
    const owner = new Pool({ connectionString: new URL("/postgres", cluster.url).toString() });
    await owner.query(`drop database ${name} with (force)`);
    await owner.query(`drop role ${role}`);
    await owner.end();
  };
  return { admin, appUrl: appUrl.toString(), drop };
}

function filesystemOf(directory) {
  const result = spawnSync("df", ["--output=fstype", directory], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim().split("\n").at(-1) : "unknown";
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, HOST, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function run(command, args) {
  // Sin tuberias: el postmaster que deja pg_ctl las heredaria y spawnSync no volveria.
  const result = spawnSync(command, args, { stdio: "ignore" });
  if (result.error !== undefined) {
    throw new Error(`${command} is not available: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`${command} failed (exit ${String(result.status)})`);
  }
}
