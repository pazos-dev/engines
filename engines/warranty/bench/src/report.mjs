import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RESULTS_DIR = fileURLToPath(new URL("../results/", import.meta.url));
const KNOWN_DATASETS = [10000, 100000, 1000000];

export function exercisedDatasets(options) {
  const usesDatasets =
    options.scenarios.includes("pg-queries") || options.scenarios.includes("pg-read-models");
  return usesDatasets ? [...options.datasets] : [];
}

export function pendingDatasets(options) {
  const exercised = exercisedDatasets(options);
  return KNOWN_DATASETS.filter((size) => !exercised.includes(size));
}

export function medianRange(values) {
  const present = values.filter((value) => typeof value === "number" && Number.isFinite(value));
  if (present.length === 0) return null;
  const sorted = [...present].toSorted((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
  return { median, min: sorted[0], max: sorted[sorted.length - 1] };
}

function runMetric(run, key) {
  switch (key) {
    case "totalMs":
      return run.totalMs;
    case "measuredMs":
      return run.measuredMs;
    case "warmupMs":
      return run.warmup.elapsedMs;
    case "warmupCalls":
      return run.warmup.calls;
    case "warmupErrors":
      return run.warmup.errors;
    case "rssBefore":
      return run.memory.before.rss;
    case "rssAfter":
      return run.memory.after.rss;
    case "heapBefore":
      return run.memory.before.heapUsed;
    case "heapAfter":
      return run.memory.after.heapUsed;
    case "maxRss":
      return run.memory.maxRss;
    case "cpuUserMs":
      return run.cpu?.user !== undefined ? run.cpu.user / 1000 : null;
    case "cpuSystemMs":
      return run.cpu?.system !== undefined ? run.cpu.system / 1000 : null;
    case "lockSamples":
      return run.contention?.samples ?? null;
    case "lockWaitSamples":
      return run.contention?.lockWaitSamples ?? null;
    case "maxWaitingSessions":
      return run.contention?.maxWaitingSessions ?? null;
    case "maxUngrantedLocks":
      return run.contention?.maxUngrantedLocks ?? null;
    default:
      return run[key];
  }
}

const AGGREGATE_KEYS = [
  "calls",
  "opsPerSecond",
  "p50",
  "p95",
  "p99",
  "errors",
  "conflicts",
  "errorRate",
  "conflictRate",
  "totalMs",
  "measuredMs",
  "warmupMs",
  "warmupCalls",
  "warmupErrors",
  "rssBefore",
  "rssAfter",
  "heapBefore",
  "heapAfter",
  "maxRss",
  "cpuUserMs",
  "cpuSystemMs",
  "lockSamples",
  "lockWaitSamples",
  "maxWaitingSessions",
  "maxUngrantedLocks",
];

const CASE_KEYS = [
  "calls",
  "opsPerSecond",
  "requestedConcurrency",
  "workersStarted",
  "effectiveConcurrency",
  "p50",
  "p95",
  "p99",
  "errors",
  "conflicts",
  "errorRate",
  "conflictRate",
  "elapsedMs",
];

export function buildScenarioSummary(scenario, runs) {
  const summary = {};
  for (const key of AGGREGATE_KEYS) {
    summary[key] = medianRange(runs.map((run) => runMetric(run, key)));
  }
  const caseMap = new Map();
  for (const run of runs) {
    for (const entry of run.cases) {
      const list = caseMap.get(entry.name) ?? [];
      list.push(entry);
      caseMap.set(entry.name, list);
    }
  }
  const cases = [...caseMap.entries()].map(([name, entries]) => {
    const metrics = {};
    for (const key of CASE_KEYS) {
      metrics[key] = medianRange(entries.map((entry) => entry[key]));
    }
    return {
      name,
      params: entries[0].params,
      concurrency: entries[0].concurrency,
      requestedConcurrency: entries[0].requestedConcurrency,
      workersStarted: entries[0].workersStarted,
      effectiveConcurrency: entries[0].effectiveConcurrency,
      counters: entries[0].counters,
      warmupErrors: medianRange(entries.map((entry) => entry.warmup.errors)),
      metrics,
    };
  });
  const explainMap = new Map();
  for (const run of runs) {
    for (const sample of run.explainSamples ?? []) {
      const key = `${sample.label}@${String(sample.datasetSize)}`;
      if (!explainMap.has(key)) explainMap.set(key, sample);
    }
  }
  return {
    name: scenario.name,
    description: scenario.description,
    runs,
    summary,
    cases,
    explainSamples: [...explainMap.values()],
  };
}

export function appendExplainTable(lines, scenario, markdown) {
  const samples = scenario.explainSamples ?? [];
  if (samples.length === 0) return;
  if (markdown) {
    lines.push(
      "",
      "**EXPLAIN ANALYZE (SQL representativo emitido por la fachada sobre el dataset):**",
      "",
      "| etiqueta | dataset | planning ms | execution ms | top node |",
      "| --- | ---: | ---: | ---: | --- |",
    );
    for (const sample of samples) {
      lines.push(
        `| ${sample.label} | ${String(sample.datasetSize)} | ` +
          `${fmtFixed(sample.planningTimeMs, 3)} | ${fmtFixed(sample.executionTimeMs, 3)} | ` +
          `${sample.topNode} |`,
      );
    }
    for (const sample of samples) {
      lines.push(
        "",
        `**\`${sample.label}\` (dataset ${String(sample.datasetSize)})**`,
        "",
        "```text",
        ...sample.planLines,
        "```",
      );
      if (sample.sqlSummary) lines.push(`SQL: \`${sample.sqlSummary}\``);
    }
  } else {
    lines.push("EXPLAIN ANALYZE (SQL representativo):");
    for (const sample of samples) {
      lines.push(
        `- ${sample.label} dataset=${String(sample.datasetSize)} ` +
          `planning=${fmtFixed(sample.planningTimeMs, 3)}ms ` +
          `execution=${fmtFixed(sample.executionTimeMs, 3)}ms top=${sample.topNode}`,
      );
    }
  }
}

export function fmtInt(value) {
  return Math.round(value).toLocaleString("es-ES", { maximumFractionDigits: 0 });
}

export function fmtFixed(value, digits) {
  return value === null || value === undefined ? "—" : value.toFixed(digits);
}

function fmtOps(value) {
  return fmtFixed(value, 1);
}

function fmtMs(value) {
  return fmtFixed(value, 3);
}

function fmtMb(bytes) {
  return bytes === null || bytes === undefined ? "—" : (bytes / 1024 ** 2).toFixed(1);
}

function fmtMrMb(entry) {
  if (entry === null || entry === undefined) return "—";
  const median = (entry.median / 1024 ** 2).toFixed(1);
  const min = (entry.min / 1024 ** 2).toFixed(1);
  const max = (entry.max / 1024 ** 2).toFixed(1);
  return `${median} [${min}–${max}] MB`;
}

export function fmtMr(entry, digits) {
  if (entry === null || entry === undefined) return "—";
  const format = digits === 0 ? (value) => fmtInt(value) : (value) => value.toFixed(digits);
  return `${format(entry.median)} [${format(entry.min)}–${format(entry.max)}]`;
}

function fmtCounters(counters) {
  const entries = Object.entries(counters ?? {});
  if (entries.length === 0) return "—";
  return entries.map(([key, value]) => `${key}=${fmtInt(value)}`).join(", ");
}

function uniqueNumbers(values) {
  return [...new Set(values.filter((value) => Number.isFinite(value)))].toSorted(
    (left, right) => left - right,
  );
}

function formatConcurrencyList(values) {
  const unique = uniqueNumbers(values);
  return unique.length === 0 ? "—" : unique.join("/");
}

function runRequestedConcurrency(run) {
  return formatConcurrencyList(
    run.cases.map((entry) => entry.requestedConcurrency ?? entry.concurrency),
  );
}

function runEffectiveWorkers(run) {
  const effective = formatConcurrencyList(
    run.cases.map((entry) => entry.effectiveConcurrency ?? entry.concurrency),
  );
  const workers = formatConcurrencyList(
    run.cases.map((entry) => entry.workersStarted ?? entry.concurrency),
  );
  return `${effective} / ${workers}`;
}

function runTableHeader(includeContention) {
  return (
    "| repetición | conc solicitada | conc efectiva/workers | llamadas | ops/s | p50 ms | " +
    "p95 ms | p99 ms | errores inesperados | conflictos esperados | warmup ms | medido ms | " +
    "total ms | CPU user/sys ms | RSS MB | heap MB | maxRSS MB |" +
    (includeContention ? " locks espera/muestras (pico) |" : "")
  );
}

function runTableRule(includeContention) {
  const base =
    "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |";
  return includeContention ? `${base} --- |` : base;
}

function runTableRow(run, index, includeContention) {
  const lock =
    run.contention === null || run.contention === undefined
      ? "—"
      : `${fmtInt(run.contention.lockWaitSamples)}/${fmtInt(run.contention.samples)} ` +
        `(${fmtInt(run.contention.maxWaitingSessions)})`;
  return (
    `| ${String(index + 1)} | ${runRequestedConcurrency(run)} | ${runEffectiveWorkers(run)} | ` +
    `${fmtInt(run.calls)} | ${fmtOps(run.opsPerSecond)} | ` +
    `${fmtMs(run.p50)} | ${fmtMs(run.p95)} | ${fmtMs(run.p99)} | ${fmtInt(run.errors)} | ` +
    `${fmtInt(run.conflicts)} | ${fmtFixed(run.warmup.elapsedMs, 1)} | ` +
    `${fmtFixed(run.measuredMs, 1)} | ${fmtFixed(run.totalMs, 1)} | ` +
    `${fmtFixed(run.cpu?.user !== undefined ? run.cpu.user / 1000 : null, 1)}/` +
    `${fmtFixed(run.cpu?.system !== undefined ? run.cpu.system / 1000 : null, 1)} | ` +
    `${fmtMb(run.memory.before.rss)}→${fmtMb(run.memory.after.rss)} | ` +
    `${fmtMb(run.memory.before.heapUsed)}→${fmtMb(run.memory.after.heapUsed)} | ` +
    `${fmtMb(run.memory.maxRss)} |` +
    (includeContention ? ` ${lock} |` : "")
  );
}

export function appendScenarioTable(lines, scenario, includeHeader) {
  const includeContention = scenario.runs.some((run) => run.contention !== null);
  if (includeHeader) lines.push(runTableHeader(includeContention));
  lines.push(runTableRule(includeContention));
  scenario.runs.forEach((run, index) => {
    lines.push(runTableRow(run, index, includeContention));
  });
}

export function appendScenarioSummary(lines, scenario, markdown) {
  const summary = scenario.summary;
  const line =
    `resumen (${String(scenario.runs.length)} repeticiones, mediana [rango]): ` +
    `ops/s ${fmtMr(summary.opsPerSecond, 1)}; p50 ${fmtMr(summary.p50, 3)} ms; ` +
    `p95 ${fmtMr(summary.p95, 3)} ms; p99 ${fmtMr(summary.p99, 3)} ms; ` +
    `errores inesperados ${fmtMr(summary.errors, 0)}; ` +
    `conflictos esperados ${fmtMr(summary.conflicts, 0)}; ` +
    `warmup ${fmtMr(summary.warmupMs, 1)} ms; medido ${fmtMr(summary.measuredMs, 1)} ms; ` +
    `total ${fmtMr(summary.totalMs, 1)} ms; ` +
    `RSS ${fmtMrMb(summary.rssBefore)} → ${fmtMrMb(summary.rssAfter)}; ` +
    `heap ${fmtMrMb(summary.heapBefore)} → ${fmtMrMb(summary.heapAfter)}; ` +
    `maxRSS ${fmtMrMb(summary.maxRss)}; ` +
    `CPU user/sys ${fmtMr(summary.cpuUserMs, 1)}/${fmtMr(summary.cpuSystemMs, 1)} ms.`;
  lines.push(markdown ? `**${line}**` : line);
  const concurrencyLine = scenario.runs
    .map(
      (run, index) =>
        `r${String(index + 1)} solicitada ${runRequestedConcurrency(run)} → ` +
        `efectiva/workers ${runEffectiveWorkers(run)}`,
    )
    .join("; ");
  lines.push(`concurrencia por repetición: ${concurrencyLine}.`);
  if (summary.lockSamples !== null) {
    lines.push(
      `contención PostgreSQL (muestreo): locks con espera ${fmtMr(summary.lockWaitSamples, 0)} ` +
        `de ${fmtMr(summary.lockSamples, 0)} muestras; pico sesiones esperando ` +
        `${fmtMr(summary.maxWaitingSessions, 0)}; pico locks no concedidos ` +
        `${fmtMr(summary.maxUngrantedLocks, 0)}.`,
    );
  }
}

export function appendCaseTable(lines, scenario, markdown) {
  const header =
    "| caso | parámetros | muestras | conc solicitada | conc efectiva/workers | " +
    "ops/s mediana [rango] | p50 ms | p95 ms | p99 ms | errores inesperados | " +
    "conflictos esperados | contadores |";
  const rule = "| --- | --- | ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |";
  if (markdown) {
    lines.push("", "**Casos (mediana y rango entre repeticiones):**", "", header, rule);
  } else {
    lines.push("casos (mediana [rango]):", header, rule);
  }
  for (const entry of scenario.cases) {
    const params = JSON.stringify(entry.params);
    lines.push(
      `| ${entry.name} | ${markdown ? "`" + params + "`" : params} | ` +
        `${fmtMr(entry.metrics.calls, 0)} | ${fmtMr(entry.metrics.requestedConcurrency, 0)} | ` +
        `${fmtMr(entry.metrics.effectiveConcurrency, 0)}/` +
        `${fmtMr(entry.metrics.workersStarted, 0)} | ` +
        `${fmtMr(entry.metrics.opsPerSecond, 1)} | ${fmtMr(entry.metrics.p50, 3)} | ` +
        `${fmtMr(entry.metrics.p95, 3)} | ${fmtMr(entry.metrics.p99, 3)} | ` +
        `${fmtMr(entry.metrics.errors, 0)} | ${fmtMr(entry.metrics.conflicts, 0)} | ` +
        `${fmtCounters(entry.counters)} |`,
    );
  }
}

export function writeResultsFile(markdown, env, outputPath = null) {
  const path =
    outputPath === null || outputPath === undefined
      ? join(RESULTS_DIR, `${env.date.slice(0, 10)}-${env.git.commit}.md`)
      : resolve(process.cwd(), outputPath);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, markdown, "utf8");
  return path;
}
