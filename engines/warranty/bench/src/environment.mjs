import { spawnSync } from "node:child_process";
import { cpus, totalmem } from "node:os";

function git(args, fallback) {
  try {
    const result = spawnSync("git", args, { encoding: "utf8" });
    if (result.error !== undefined || result.status !== 0) return fallback;
    return result.stdout.trim();
  } catch {
    return fallback;
  }
}

export function collectEnvironment({ options, pgInfo, tempDir = null, initialDisk = null }) {
  const commitFull = git(["rev-parse", "HEAD"], null);
  const commit = commitFull === null ? "unknown" : commitFull.slice(0, 7);
  const branch = git(["branch", "--show-current"], "") || "unknown";
  const dirtyOutput = git(["status", "--porcelain"], null);
  const cpuList = cpus();
  return {
    date: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpuModel: cpuList[0]?.model ?? "unknown",
    cpuCount: cpuList.length,
    totalMemBytes: totalmem(),
    git: {
      commit,
      commitFull: commitFull ?? "unknown",
      branch,
      dirty: dirtyOutput === null ? null : dirtyOutput.length > 0,
    },
    pg: pgInfo ?? null,
    tempDir,
    initialDisk,
    command: [process.execPath, process.argv[1], ...process.argv.slice(2)].join(" "),
    options,
  };
}
