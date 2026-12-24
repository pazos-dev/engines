import { BillingDb } from "@pazos-dev/billing-postgres";

import { openBenchDatabase } from "./database.mjs";
import { collectEnvironment } from "./environment.mjs";
import { aggregateRun } from "./metrics.mjs";
import { createLockMonitor } from "./monitor.mjs";
import { printConsoleReport } from "./console.mjs";
import { buildMarkdownReport } from "./markdown.mjs";
import { buildScenarioSummary, writeResultsFile } from "./report.mjs";
import { scenarioByName } from "./scenarios/index.mjs";

export async function runBench(options) {
  const scenarios = options.scenarios.map((name) => {
    const scenario = scenarioByName(name);
    if (scenario === null) throw new Error(`unknown scenario ${name}`);
    return scenario;
  });
  const needsDb = scenarios.some((scenario) => scenario.needsDb);
  let database = null;
  const summaries = [];
  const failures = [];
  try {
    if (needsDb) database = await openBenchDatabase();
    const poolMax = Math.max(...options.workers, options.queryConcurrency) + 2;
    for (const scenario of scenarios) {
      const runs = [];
      for (let runIndex = 0; runIndex < options.runs; runIndex += 1) {
        const memoryBefore = process.memoryUsage();
        const cpuBefore = process.cpuUsage();
        const started = process.hrtime.bigint();
        let db = null;
        let raw;
        try {
          if (scenario.needsDb) {
            if (database === null) throw new Error("database is not available");
            db = BillingDb.connect({ connectionString: database.appUrl, max: poolMax });
          }
          const monitor =
            scenario.needsDb && database !== null
              ? createLockMonitor(database.adminPool, database.databaseName)
              : null;
          raw = await scenario.run({ options, runIndex, db, monitor });
        } finally {
          if (db !== null) await db.close().catch(() => {});
        }
        const totalMs = Number(process.hrtime.bigint() - started) / 1e6;
        const memoryAfter = process.memoryUsage();
        const cpuAfter = process.cpuUsage(cpuBefore);
        const maxRss = process.resourceUsage().maxRSS * 1024;
        runs.push(
          aggregateRun(raw.cases, {
            totalMs,
            memory: { before: memoryBefore, after: memoryAfter, maxRss },
            cpu: cpuAfter,
          }),
        );
        for (const failure of raw.sanityFailures ?? []) {
          failures.push(`${scenario.name} repetición ${String(runIndex + 1)}: ${failure}`);
        }
      }
      const summary = buildScenarioSummary(scenario, runs);
      summaries.push(summary);
      for (const [index, run] of runs.entries()) {
        if (run.errors > 0) {
          failures.push(
            `${scenario.name} repetición ${String(index + 1)}: ` +
              `${String(run.errors)} errores funcionales` +
              (run.cases.find((entry) => entry.firstError)?.firstError
                ? ` — ${run.cases.find((entry) => entry.firstError).firstError}`
                : ""),
          );
        }
        if (run.warmup.errors > 0) {
          failures.push(
            `${scenario.name} repetición ${String(index + 1)}: ` +
              `${String(run.warmup.errors)} errores de warmup` +
              (run.warmup.firstError ? ` — ${run.warmup.firstError}` : ""),
          );
        }
      }
    }
    const env = collectEnvironment({ options, pgInfo: database?.pgInfo ?? null });
    printConsoleReport({ env, summaries, failures });
    if (!options.noWrite) {
      const markdown = buildMarkdownReport({ env, summaries, failures });
      const path = writeResultsFile(markdown, env);
      console.log(`resultados escritos en ${path}`);
    }
    return failures.length === 0 ? 0 : 1;
  } finally {
    if (database !== null) await database.dispose().catch(() => {});
  }
}
