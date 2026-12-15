import { CryptoTokenGenerator, ScryptPasswordHasher } from "@pazos-dev/identity-node";

import { PASSWORD } from "../src/catalog.mjs";
import { percentile } from "../src/driver.mjs";
import { count, printResources } from "../src/report.mjs";

function parse(argv) {
  const options = { scryptIterations: 5, tokenIterations: 20000 };

  for (const argument of argv) {
    if (argument === "--") {
      continue;
    }

    const [name, raw] = argument.replace(/^--/, "").split("=");
    const value = Number(raw);

    if (name === "scrypt-iterations" && Number.isInteger(value) && value > 0) {
      options.scryptIterations = value;
    } else if (name === "token-iterations" && Number.isInteger(value) && value > 0) {
      options.tokenIterations = value;
    } else {
      console.error(`flag desconocido o invalido: ${argument}`);
      process.exit(2);
    }
  }

  return options;
}

async function measure(name, iterations, work) {
  await work(0);
  const latencies = [];
  const started = process.hrtime.bigint();

  for (let index = 1; index <= iterations; index += 1) {
    const entry = process.hrtime.bigint();
    await work(index);
    latencies.push(Number(process.hrtime.bigint() - entry) / 1e6);
  }

  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  const sorted = latencies.toSorted((left, right) => left - right);

  return {
    name,
    iterations,
    opsPerSecond: iterations / (elapsedMs / 1000),
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
  };
}

const options = parse(process.argv.slice(2));
const hasher = new ScryptPasswordHasher({ maxConcurrency: 4 });
const tokens = new CryptoTokenGenerator();
const stored = await hasher.hash(PASSWORD);
const cpuBefore = process.cpuUsage();
const rssBefore = process.memoryUsage().rss;
const started = process.hrtime.bigint();

const rows = [
  await measure("scrypt hash", options.scryptIterations, () => hasher.hash(PASSWORD)),
  await measure("scrypt verify", options.scryptIterations, () => hasher.verify(PASSWORD, stored)),
  await measure("scrypt verify contra decoy", options.scryptIterations, async () => {
    const decoy = await hasher.decoyHash();
    await hasher.verify(PASSWORD, decoy);
  }),
  await measure("token issue (CSPRNG 256 bits + sha256)", options.tokenIterations, () =>
    tokens.issue(),
  ),
  await measure("token hash (sha256)", options.tokenIterations, () => tokens.hash("bench-token")),
];

const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
const cpu = process.cpuUsage(cpuBefore);
const rssAfter = process.memoryUsage().rss;
const maxRssBytes = process.resourceUsage().maxRSS * 1024;

console.log(
  `scrypt parametros: N=${hasher.N} r=${hasher.r} p=${hasher.p} keyLength=${hasher.keyLength} ` +
    `maxConcurrency=${hasher.maxConcurrency}  scrypt-iteraciones=${options.scryptIterations}  ` +
    `token-iteraciones=${options.tokenIterations}  fecha=${new Date().toISOString()}`,
);
console.log("");

const columns = [
  ["tarea", 38, (row) => row.name],
  ["llamadas", 9, (row) => count(row.iterations)],
  ["ops/s", 12, (row) => row.opsPerSecond.toFixed(1)],
  ["p50", 10, (row) => row.p50.toFixed(3)],
  ["p95", 10, (row) => row.p95.toFixed(3)],
  ["p99", 10, (row) => row.p99.toFixed(3)],
];

console.log(columns.map(([title, width]) => title.padStart(width)).join("  "));
console.log(columns.map(([, width]) => "-".repeat(width)).join("  "));

for (const row of rows) {
  console.log(columns.map(([, width, value]) => value(row).padStart(width)).join("  "));
}

console.log("");
console.log(`medido: ${(elapsedMs / 1000).toFixed(2)} s  latencia en ms`);
printResources({
  cpuUserMs: cpu.user / 1000,
  cpuSystemMs: cpu.system / 1000,
  cpuPercent: ((cpu.user + cpu.system) / 1000 / elapsedMs) * 100,
  rssBeforeBytes: rssBefore,
  rssAfterBytes: rssAfter,
  maxRssBytes,
});
