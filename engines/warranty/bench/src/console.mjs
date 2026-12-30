import {
  appendCaseTable,
  appendExplainTable,
  appendScenarioSummary,
  appendScenarioTable,
  exercisedDatasets,
  fmtMr,
} from "./report.mjs";

export function printConsoleReport({ env, summaries, failures }) {
  console.log(
    `Warranty bench fecha=${env.date} commit=${env.git.commit} rama=${env.git.branch} ` +
      `perfil=${env.options.profile} repeticiones=${String(env.options.runs)} ` +
      `semilla=${String(env.options.seed)}`,
  );
  console.log(
    `entorno: ${String(env.cpuCount)} vCPU ${env.cpuModel}; RAM ` +
      `${(env.totalMemBytes / 1024 ** 3).toFixed(1)} GB; Node ${env.node}`,
  );
  if (env.pg !== null) {
    console.log(
      `postgres: ${env.pg.version}; fsync=${env.pg.fsync} ` +
        `synchronous_commit=${env.pg.synchronousCommit} ` +
        `full_page_writes=${env.pg.fullPageWrites}; origen=${env.pg.source}; ` +
        `durabilidad=${env.pg.durabilityClass}`,
    );
  }
  if (env.initialDisk !== null && env.initialDisk !== undefined) {
    const dbMb =
      env.initialDisk.databaseBytes === null
        ? "—"
        : (env.initialDisk.databaseBytes / 1024 ** 2).toFixed(1);
    const dirMb =
      env.initialDisk.dataDirBytes === null
        ? "—"
        : (env.initialDisk.dataDirBytes / 1024 ** 2).toFixed(1);
    console.log(`disco benchmark: database=${dbMb} MB dataDir=${dirMb} MB`);
  }
  const datasets = exercisedDatasets(env.options);
  console.log(
    `concurrencias=${env.options.concurrencies.join("/")} ` +
      `datasets=${datasets.length === 0 ? "ninguno (pg-queries no seleccionado)" : datasets.join("/")}`,
  );
  for (const scenario of summaries) {
    console.log("");
    console.log(`=== ${scenario.name} ===`);
    console.log(scenario.description);
    const lines = [];
    appendScenarioTable(lines, scenario, true);
    console.log(lines.join("\n"));
    const summaryLines = [];
    appendScenarioSummary(summaryLines, scenario, false);
    for (const line of summaryLines) console.log(line);
    console.log(
      "warmup separado: " +
        `${fmtMr(scenario.summary.warmupCalls, 0)} llamadas, ` +
        `${fmtMr(scenario.summary.warmupMs, 1)} ms, ` +
        `${fmtMr(scenario.summary.warmupErrors, 0)} errores`,
    );
    const caseLines = [];
    appendCaseTable(caseLines, scenario, false);
    console.log(caseLines.join("\n"));
    const explainLines = [];
    appendExplainTable(explainLines, scenario, false);
    if (explainLines.length > 0) console.log(explainLines.join("\n"));
  }
  if (failures.length > 0) {
    console.log("");
    console.log(`FALLAS FUNCIONALES/INVARIANTES (${String(failures.length)}):`);
    for (const failure of failures) console.log(`- ${failure}`);
  }
}
