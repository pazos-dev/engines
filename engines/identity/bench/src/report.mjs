import { percentile } from "./driver.mjs";

const INTEGER = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 0 });

export function summarize(result) {
  const rows = result.stats.map((stat) => {
    const sorted = [...stat.latencies].toSorted((left, right) => left - right);
    const opsPerSecond = stat.total / (result.elapsedMs / 1000);

    return {
      name: stat.name,
      weight: stat.weight,
      total: stat.total,
      errors: stat.errors,
      errorRate: stat.total === 0 ? 0 : (stat.errors / stat.total) * 100,
      firstError: stat.firstError,
      queriesPerCall: stat.total === 0 ? 0 : stat.queries / stat.total,
      opsPerSecond,
      p50: percentile(sorted, 0.5),
      p95: percentile(sorted, 0.95),
      p99: percentile(sorted, 0.99),
      p999: percentile(sorted, 0.999),
    };
  });

  const all = result.stats
    .flatMap((stat) => stat.latencies)
    .toSorted((left, right) => left - right);
  const total = result.stats.reduce((sum, stat) => sum + stat.total, 0);
  const errors = result.stats.reduce((sum, stat) => sum + stat.errors, 0);
  const queries = result.stats.reduce((sum, stat) => sum + stat.queries, 0);

  return {
    elapsedMs: result.elapsedMs,
    rows,
    total: {
      name: "total",
      weight: result.stats.reduce((sum, stat) => sum + stat.weight, 0),
      total,
      errors,
      errorRate: total === 0 ? 0 : (errors / total) * 100,
      queriesPerCall: total === 0 ? 0 : queries / total,
      opsPerSecond: total / (result.elapsedMs / 1000),
      p50: percentile(all, 0.5),
      p95: percentile(all, 0.95),
      p99: percentile(all, 0.99),
      p999: percentile(all, 0.999),
    },
  };
}

export function printHeader({ mode, config, plan, base, environment }) {
  const ola = config.durationSeconds > 0 ? `${config.durationSeconds} s` : "sin cota";
  const iteraciones = config.iterations > 0 ? INTEGER.format(config.iterations) : "sin cota";

  console.log(`modo: ${mode}  fecha: ${new Date().toISOString()}  base: ${base}`);
  console.log(
    `usuarios: ${INTEGER.format(plan.counts.users)}  companias: ${INTEGER.format(plan.counts.companies)}  ` +
      `forma: ${config.shape}  spares: ${INTEGER.format(plan.counts.spares)}`,
  );
  console.log(
    `sesiones: ${INTEGER.format(plan.counts.validateSessions)} validar, ` +
      `${INTEGER.format(plan.counts.refreshSessions)} refresh, ` +
      `${INTEGER.format(plan.counts.revocations)} revocar  ` +
      `invitaciones: ${INTEGER.format(plan.counts.invitations)}  ` +
      `miembros regulares: ${INTEGER.format(plan.counts.regularMemberships)}`,
  );
  console.log(
    `concurrencia: ${config.concurrency} por instancia  instancias: ${config.instances}  ` +
      `duracion: ${ola}  iteraciones: ${iteraciones}`,
  );
  console.log(
    `operaciones: ${config.operations.map(({ name, weight }) => `${name} x${weight}`).join(", ")}`,
  );
  console.log(`entorno: ${environment.join("  ")}`);
  console.log("");
}

const COLUMNS = [
  ["operacion", 22, (row) => row.name],
  ["peso", 5, (row) => String(row.weight)],
  ["llamadas", 10, (row) => INTEGER.format(row.total)],
  ["ops/s", 10, (row) => row.opsPerSecond.toFixed(1)],
  ["err%", 8, (row) => row.errorRate.toFixed(2)],
  ["p50", 9, (row) => row.p50.toFixed(3)],
  ["p95", 9, (row) => row.p95.toFixed(3)],
  ["p99", 9, (row) => row.p99.toFixed(3)],
  ["p999", 9, (row) => row.p999.toFixed(3)],
  ["q/op", 8, (row) => row.queriesPerCall.toFixed(2)],
];

export function printTable(summary) {
  const header = COLUMNS.map(([title, width]) => title.padStart(width)).join("  ");
  const rule = COLUMNS.map(([, width]) => "-".repeat(width)).join("  ");

  console.log(header);
  console.log(rule);

  for (const row of [...summary.rows, summary.total]) {
    console.log(COLUMNS.map(([, width, value]) => value(row).padStart(width)).join("  "));
  }

  console.log("");
  console.log(
    `medido: ${(summary.elapsedMs / 1000).toFixed(2)} s  latencia en ms; percentiles sobre las ` +
      "llamadas que terminaron; q/op es el promedio de consultas SQL por llamada (0.00 en core)",
  );

  for (const row of [...summary.rows, summary.total].filter((entry) => entry.errors > 0)) {
    const first = row.firstError === undefined ? "" : ` — primera: ${row.firstError}`;
    console.log(`errores de ${row.name}: ${INTEGER.format(row.errors)}${first}`);
  }

  console.log("");
}

export function printResources(resources, extraLines = []) {
  const rss = (bytes) => `${(bytes / 1024 ** 2).toFixed(1)} MB`;

  console.log(
    `cpu: ${(resources.cpuUserMs / 1000).toFixed(2)} s usuario + ` +
      `${(resources.cpuSystemMs / 1000).toFixed(2)} s sistema = ` +
      `${resources.cpuPercent.toFixed(1)} % de un nucleo`,
  );
  console.log(
    `memoria: RSS ${rss(resources.rssBeforeBytes)} -> ${rss(resources.rssAfterBytes)}, ` +
      `pico del proceso ${rss(resources.maxRssBytes)}`,
  );

  for (const line of extraLines) {
    console.log(line);
  }

  console.log("");
}

export function megabytes(bytes) {
  return bytes === null ? "sin medir" : `${(bytes / 1024 ** 2).toFixed(2)} MB`;
}

export function count(n) {
  return INTEGER.format(n);
}
