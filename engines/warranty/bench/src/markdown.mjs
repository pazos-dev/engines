import {
  appendCaseTable,
  appendScenarioSummary,
  appendScenarioTable,
  exercisedDatasets,
  pendingDatasets,
} from "./report.mjs";

function durabilityText(pg) {
  if (pg === null) return "no utilizado en esta corrida";
  const label =
    pg.durabilityClass === "production-like"
      ? "production-like (settings durables; no es presupuesto de producción)"
      : "experimental (no durable)";
  return (
    `${pg.version} ` +
    `(fsync=${pg.fsync}, synchronous_commit=${pg.synchronousCommit}, ` +
    `full_page_writes=${pg.fullPageWrites}); origen=${pg.source}; clasificación=${label}`
  );
}

function environmentMarkdown(env) {
  const options = env.options;
  const datasetsExecuted = exercisedDatasets(options);
  const pendingDatasetSizes = pendingDatasets(options);
  const datasetsRun =
    datasetsExecuted.length === 0
      ? "ninguno (pg-queries no seleccionado)"
      : datasetsExecuted.join("/");
  const pendingDatasetsText =
    pendingDatasetSizes.length === 0 ? "ninguno" : pendingDatasetSizes.join("/");
  return [
    "## Entorno",
    "",
    `- Fecha (UTC): ${env.date}`,
    `- Commit: \`${env.git.commit}\` (rama \`${env.git.branch}\`, cambios sin commit: ${
      env.git.dirty === null ? "desconocido" : env.git.dirty ? "sí" : "no"
    })`,
    `- Comando: \`${env.command}\``,
    `- CPU: ${String(env.cpuCount)} vCPU — ${env.cpuModel}`,
    `- RAM total: ${(env.totalMemBytes / 1024 ** 3).toFixed(1)} GB`,
    `- Node: ${env.node} (${env.platform}/${env.arch})`,
    `- PostgreSQL: ${durabilityText(env.pg)}`,
    `- Perfil: \`${options.profile}\`; repeticiones: ${String(options.runs)}; semilla PRNG: ${String(options.seed)}`,
    `- Escenarios: ${options.scenarios.map((name) => `\`${name}\``).join(", ")}`,
    `- Concurrencias: ${options.concurrencies.join("/")}; datasets ejecutados: ${datasetsRun}` +
      `; datasets no ejecutados: ${pendingDatasetsText}`,
    `- Lote outbox: ${String(options.outboxBatch)} (en full/stress 1 mensaje por claim medido ` +
      "para obtener muestras por caso >=128; --outbox-batch=N permite agrupar)",
    `- Iteraciones/unidades por caso: register=${String(options.workloads.register)}, ` +
      `activate=${String(options.workloads.activate)}, queries=${String(options.workloads.query)}, ` +
      `inbox=${String(options.workloads.inbox)}, outboxGrants=${String(options.workloads.outboxGrants)} ` +
      `(cada grant produce 2 mensajes outbox; en requeue se usan la mitad de grants porque cada ` +
      `mensaje se procesa 2 veces)`,
    `- Warmup por caso: register=${String(options.warmups.register)}, ` +
      `activate=${String(options.warmups.activate)}, queries=${String(options.warmups.query)}, ` +
      `inbox=${String(options.warmups.inbox)}, outbox=${String(options.warmups.outbox)} ` +
      "(se escala a max(configurado, concurrencia) por worker)",
    "",
    "## Metodología y límites",
    "",
    "- Datos sintéticos generados con PRNG Mulberry32 y semilla documentada; la base es efímera por corrida " +
      "(o una base temporal creada sobre `WARRANTY_BENCH_DATABASE_URL`, nunca sobre `DATABASE_URL`).",
    "- Cada caso ejecuta el warmup por separado y luego llama a la API pública de core/postgres; las " +
      "latencias son muestras exactas de `process.hrtime.bigint()` ordenadas y los percentiles son rango " +
      "más cercano. No se aproximan con histogramas.",
    "- Cada caso reporta `muestras` (llamadas medidas) y `conc efectiva/workers`: el runner crea " +
      "exactamente `min(concurrencia solicitada, operaciones)` workers y registra el pico de operaciones " +
      "simultáneas en vuelo. Si la concurrencia efectiva no alcanza la solicitada o los workers iniciados, " +
      "se reporta como falla funcional/invariante; no se etiqueta como esa concurrencia. `full` apunta a " +
      ">=320 muestras por caso en `pg-queries` y >=128 en los demás escenarios; `quick` es sanity con menos " +
      "muestras y `stress` usa los conteos declarados arriba.",
    "- El warmup separado se escala a `max(configurado, concurrencia)` para cubrir a todos los workers y " +
      "conexiones del pool; no entra en percentiles ni ops/s medidos. Las muestras que agotan la cola " +
      "(claims vacíos de outbox) se cuentan como llamadas medidas del caso y se reflejan en `muestras`.",
    `- Se reportan ${String(options.runs)} repeticiones con mediana y rango; no se fijan umbrales ni SLO. ` +
      "El bench solo falla ante errores inesperados, conflictos no previstos o fallas de invariantes, nunca " +
      "por latencia. Los conflictos esperados se cuentan por separado.",
    "- Los escenarios usan PostgreSQL real con todas las migraciones 0001–0009, rol de aplicación sin " +
      "BYPASSRLS, RLS forzada y `app.company_id` fijado por transacción. No hay reintentos automáticos.",
    "- El clúster descartable local usa `fsync=off`, `full_page_writes=off` y `synchronous_commit=off` " +
      "por heredar el bootstrap de tests y se marca como experimental/no durable. Si se explicita " +
      "`WARRANTY_BENCH_DATABASE_URL`, se reportan los valores efectivos del servidor y su clasificación. " +
      "Las cifras no durables no presupuestan producción.",
    "- Pools separados: un pool administrativo para bootstrap/monitor y un pool de aplicación nuevo por " +
      "repetición con `max = max(concurrencias) + 2`; el rol de aplicación es NOBYPASSRLS.",
    "- `pg-queries` siembra el dataset por lotes SQL con snapshots construidos por la API pública de core " +
      "para poder escalar a 10k/100k/1M; las lecturas medidas usadas son `GrantQueries` públicas. No hay " +
      "cursor/paginación todavía en listados, así que se usan filtros selectivos acotados y se documenta " +
      "la limitación (deuda N+1 de cobertura/listados para T10.15).",
    "- Los escenarios de activación/inbox/outbox usan comandos, queries, eventos y stores públicos; los " +
      "fixtures v1 de Billing replican la forma del mensaje real sin importar el motor Billing.",
    "- Fase 5 (reclamos, resoluciones, ejecuciones, transferencias y WorkOrder) no está implementada y " +
      "queda fuera de este baseline; no se declaran integraciones reales externas ni presupuesto de producción.",
    "",
  ];
}

export function buildMarkdownReport({ env, summaries, failures }) {
  const lines = [
    `# Warranty benchmarks — ${env.date.slice(0, 10)} (${env.git.commit})`,
    "",
    ...environmentMarkdown(env),
    "## Resultados",
    "",
  ];
  for (const scenario of summaries) {
    lines.push(`### \`${scenario.name}\``, "", scenario.description, "");
    appendScenarioTable(lines, scenario, true);
    lines.push("");
    appendScenarioSummary(lines, scenario, true);
    lines.push("");
    appendCaseTable(lines, scenario, true);
    lines.push("");
  }
  if (failures.length > 0) {
    lines.push("## Fallas funcionales o de invariantes", "");
    for (const failure of failures) lines.push(`- ${failure}`);
    lines.push("");
  } else {
    lines.push("## Fallas funcionales o de invariantes", "", "Ninguna en la corrida medida.", "");
  }
  const pendingDatasetSizes = pendingDatasets(env.options);
  const datasetsNote = env.options.scenarios.includes("pg-queries")
    ? " (configurables con `--datasets`)."
    : " (`pg-queries` no seleccionado; `--datasets` solo aplica a ese escenario).";
  lines.push(
    "## Sin verificar",
    "",
    `- Datasets no ejecutados en esta corrida: ${
      pendingDatasetSizes.length === 0 ? "ninguno" : pendingDatasetSizes.join(", ")
    }${datasetsNote}`,
    "- Tamaños, concurrencias o repeticiones no listados arriba.",
    "- Cursor/paginación de listados y optimización N+1 de cobertura/listados (deuda registrada para T10.15).",
    "- Fase 5: reclamos, resoluciones, ejecuciones, transferencias y WorkOrder.",
    "- Integraciones reales con otros motores, broker o red; servidores PostgreSQL separados, procesos/hosts " +
      "múltiples y presupuesto de producción.",
    "",
  );
  return lines.join("\n");
}
