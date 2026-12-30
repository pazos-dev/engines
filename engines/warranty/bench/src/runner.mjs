import { createAppPool, openBenchDatabase, readBenchDiskUsage } from "./database.mjs";
import { collectEnvironment } from "./environment.mjs";
import { aggregateRun } from "./metrics.mjs";
import { createLockMonitor } from "./monitor.mjs";
import { printConsoleReport } from "./console.mjs";
import { buildMarkdownReport } from "./markdown.mjs";
import { buildScenarioSummary, writeResultsFile } from "./report.mjs";
import { scenarioByName } from "./scenarios/index.mjs";

function errorMessage(error) {
  if (error instanceof AggregateError) {
    const details = error.errors.map((entry) => errorMessage(entry)).filter(Boolean);
    return details.length === 0 ? error.message : `${error.message}: ${details.join("; ")}`;
  }
  if (error instanceof Error) return error.message;
  return String(error);
}

function checkConcurrencyInvariants({ scenarioName, repLabel, raw, failures }) {
  for (const entry of raw.cases ?? []) {
    const requested = entry.requestedConcurrency ?? entry.concurrency;
    const workers = entry.workersStarted ?? entry.concurrency;
    const effective = entry.effectiveConcurrency ?? entry.concurrency;
    const operations = entry.operations ?? null;
    const expectedWorkers =
      operations === null ? requested : Math.max(1, Math.min(requested, operations));
    if (workers !== expectedWorkers) {
      failures.push(
        `${scenarioName} ${repLabel}: ${entry.name}: workers iniciados ${String(workers)} != ` +
          `min(solicitada ${String(requested)}, operaciones ${String(operations ?? requested)})`,
      );
    }
    if (effective < requested) {
      failures.push(
        `${scenarioName} ${repLabel}: ${entry.name}: concurrencia efectiva ` +
          `${String(effective)} < solicitada ${String(requested)}`,
      );
    }
    if (effective < workers) {
      failures.push(
        `${scenarioName} ${repLabel}: ${entry.name}: concurrencia efectiva ` +
          `${String(effective)} < workers iniciados ${String(workers)}`,
      );
    }
  }
}

export async function runBench(options) {
  const scenarios = options.scenarios.map((name) => {
    const scenario = scenarioByName(name);
    if (scenario === null) throw new Error(`unknown scenario ${name}`);
    return scenario;
  });
  const needsDb = scenarios.some((scenario) => scenario.needsDb);
  let database = null;
  let disposePromise = null;
  const disposeDatabase = () => {
    if (database === null) return Promise.resolve();
    if (disposePromise === null) {
      const current = database;
      disposePromise = current.dispose().finally(() => {
        if (database === current) database = null;
      });
    }
    return disposePromise;
  };
  const summaries = [];
  const failures = [];
  const signals = ["SIGINT", "SIGTERM"];
  let interrupted = false;
  const onSignal = (signal) => {
    if (interrupted) return;
    interrupted = true;
    const code = signal === "SIGINT" ? 130 : 143;
    console.error(`\nWarranty bench interrumpido por ${signal}; limpiando recursos...`);
    disposeDatabase()
      .catch((error) => {
        console.error(`error limpiando tras ${signal}: ${errorMessage(error)}`);
      })
      .finally(() => {
        process.exit(code);
      });
  };
  for (const signal of signals) process.once(signal, onSignal);
  try {
    if (needsDb) database = await openBenchDatabase({ durability: options.durability });
    const poolMax = Math.max(...options.concurrencies) + 2;
    for (const scenario of scenarios) {
      const runs = [];
      for (let runIndex = 0; runIndex < options.runs; runIndex += 1) {
        const repLabel = `repetición ${String(runIndex + 1)}`;
        const memoryBefore = process.memoryUsage();
        const cpuBefore = process.cpuUsage();
        const started = process.hrtime.bigint();
        let appPool = null;
        let raw;
        let runError = null;
        try {
          if (scenario.needsDb) {
            if (database === null) throw new Error("database is not available");
            appPool = createAppPool(database.appUrl, poolMax);
          }
          const monitor =
            scenario.needsDb && database !== null
              ? createLockMonitor(database.adminPool, database.databaseName)
              : null;
          raw = await scenario.run({ options, runIndex, pool: appPool, monitor, database });
        } catch (error) {
          runError = error;
          throw error;
        } finally {
          if (appPool !== null) {
            try {
              await appPool.end();
            } catch (error) {
              const message =
                `${scenario.name} ${repLabel}: error cerrando pool de aplicación: ` +
                errorMessage(error);
              if (runError !== null) console.error(message);
              else failures.push(message);
            }
          }
        }
        for (const failure of raw.sanityFailures ?? []) {
          failures.push(`${scenario.name} ${repLabel}: ${failure}`);
        }
        checkConcurrencyInvariants({
          scenarioName: scenario.name,
          repLabel,
          raw,
          failures,
        });
        const totalMs = Number(process.hrtime.bigint() - started) / 1e6;
        const memoryAfter = process.memoryUsage();
        const cpuAfter = process.cpuUsage(cpuBefore);
        const maxRss = process.resourceUsage().maxRSS * 1024;
        const aggregate = aggregateRun(raw.cases, {
          totalMs,
          memory: { before: memoryBefore, after: memoryAfter, maxRss },
          cpu: cpuAfter,
        });
        aggregate.explainSamples = raw.explainSamples ?? [];
        runs.push(aggregate);
      }
      const summary = buildScenarioSummary(scenario, runs);
      summaries.push(summary);
      for (const [index, run] of runs.entries()) {
        if (run.errors > 0) {
          failures.push(
            `${scenario.name} repetición ${String(index + 1)}: ` +
              `${String(run.errors)} errores inesperados` +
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
    const diskUsage = database === null ? null : await readBenchDiskUsage(database);
    const env = collectEnvironment({
      options,
      pgInfo: database?.pgInfo ?? null,
      tempDir: database?.tempDir ?? null,
      initialDisk: diskUsage,
    });
    try {
      await disposeDatabase();
    } catch (error) {
      failures.push(`limpieza de base: ${errorMessage(error)}`);
    }
    printConsoleReport({ env, summaries, failures });
    if (!options.noWrite) {
      const markdown = buildMarkdownReport({ env, summaries, failures });
      const path = writeResultsFile(markdown, env, options.output);
      console.log(`resultados escritos en ${path}`);
    }
    return failures.length === 0 ? 0 : 1;
  } finally {
    for (const signal of signals) process.off(signal, onSignal);
    if (database !== null) {
      try {
        await disposeDatabase();
      } catch (error) {
        console.error(`error limpiando recursos del bench: ${errorMessage(error)}`);
        process.exitCode = 1;
      }
    }
  }
}
