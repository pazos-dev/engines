import {
  appendCaseTable,
  appendExplainTable,
  appendScenarioSummary,
  appendScenarioTable,
  exercisedDatasets,
  pendingDatasets,
} from "./report.mjs";

function durabilityText(pg) {
  if (pg === null) return "no utilizado en esta corrida";
  const label =
    pg.durabilityClass === "durable-settings"
      ? "durable-settings (fsync/synchronous_commit/full_page_writes activos; no certifica hardware de producción)"
      : "experimental (no durable)";
  return (
    `${pg.version} ` +
    `(fsync=${pg.fsync}, synchronous_commit=${pg.synchronousCommit}, ` +
    `full_page_writes=${pg.fullPageWrites}); origen=${pg.source}; clasificación=${label}`
  );
}

function diskText(env) {
  const disk = env.initialDisk;
  if (disk === null || disk === undefined) return "no disponible";
  const dbMb = disk.databaseBytes === null ? "—" : (disk.databaseBytes / 1024 ** 2).toFixed(1);
  const dirMb = disk.dataDirBytes === null ? "—" : (disk.dataDirBytes / 1024 ** 2).toFixed(1);
  const fs =
    env.tempDir?.tmpfs === true
      ? "tmpfs (no durable)"
      : env.tempDir?.tmpfs === false
        ? "disco"
        : "desconocido";
  return `database ${dbMb} MB; data dir ${dirMb} MB; filesystem temporal=${fs}`;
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
    `- Disco benchmark: ${diskText(env)}`,
    `- Perfil: \`${options.profile}\`; repeticiones: ${String(options.runs)}; semilla PRNG: ${String(options.seed)}`,
    `- Escenarios: ${options.scenarios.map((name) => `\`${name}\``).join(", ")}`,
    `- Concurrencias: ${options.concurrencies.join("/")}; datasets ejecutados: ${datasetsRun}` +
      `; datasets no ejecutados: ${pendingDatasetsText}`,
    `- Lote outbox: ${String(options.outboxBatch)} (en full/stress 1 mensaje por claim medido ` +
      "para obtener muestras por caso >=128; --outbox-batch=N permite agrupar)",
    `- Iteraciones/unidades por caso: register=${String(options.workloads.register)}, ` +
      `activate=${String(options.workloads.activate)}, claimsFlows=${String(options.workloads.claims)}, ` +
      `queries=${String(options.workloads.query)}, readModels=${String(options.workloads.readModels)}, ` +
      `inbox=${String(options.workloads.inbox)}, outboxGrants=${String(options.workloads.outboxGrants)} ` +
      `(cada grant produce 2 mensajes outbox; en requeue se usan la mitad de grants porque cada ` +
      `mensaje se procesa 2 veces)`,
    `- Warmup por caso: register=${String(options.warmups.register)}, ` +
      `activate=${String(options.warmups.activate)}, claims=${String(options.warmups.claims)}, ` +
      `queries=${String(options.warmups.query)}, readModels=${String(options.warmups.readModels)}, ` +
      `inbox=${String(options.warmups.inbox)}, outbox=${String(options.warmups.outbox)} ` +
      "(se escala a max(configurado, concurrencia); en casos worst-case acotados se acota a " +
      "min(muestras, max(configurado, concurrencia efectiva)))",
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
      "conexiones del pool; en los casos worst-case acotados se acota a " +
      "`min(muestras, max(configurado, concurrencia efectiva))` y el parámetro `warmupCalls` declara cuántas " +
      "tareas de warmup se ejecutaron. No entra en percentiles ni ops/s medidos. Las muestras que agotan la cola " +
      "(claims vacíos de outbox) se cuentan como llamadas medidas del caso y se reflejan en `muestras`.",
    `- Se reportan ${String(options.runs)} repeticiones con mediana y rango; no se fijan umbrales ni SLO. ` +
      "El bench solo falla ante errores inesperados, conflictos no previstos o fallas de invariantes, nunca " +
      "por latencia. Los conflictos esperados se cuentan por separado.",
    "- Los escenarios usan PostgreSQL real con todas las migraciones 0001–0017, rol de aplicación sin " +
      "BYPASSRLS, RLS forzada y `app.company_id` fijado por transacción. No hay reintentos automáticos.",
    "- El clúster descartable local usa `fsync=off`, `full_page_writes=off` y `synchronous_commit=off` " +
      "por heredar el bootstrap de tests y se marca como experimental/no durable. Si se explicita " +
      "`WARRANTY_BENCH_DATABASE_URL`, se reportan los valores efectivos del servidor y su clasificación. " +
      "Las cifras no durables no presupuestan producción.",
    "- Pools separados: un pool administrativo para bootstrap/monitor y un pool de aplicación nuevo por " +
      "repetición con `max = max(concurrencias) + 2`; el rol de aplicación es NOBYPASSRLS.",
    "- `pg-queries` conserva el baseline de `GrantQueries` interno con filtros selectivos; `pg-read-models` " +
      "mide la fachada pública con cursor opaco v1, `total` opt-in, filtros `status`/`at`, " +
      "`listExpiringGrants` con `at` obligatorio, `listClaims` y políticas aplicables. Ambos siembran grants " +
      "por lotes SQL con snapshots construidos por la API pública de core para escalar a 10k/100k/1M; " +
      "`pg-read-models` agrega políticas/asignaciones, claims (acotados a 100k) e historias hijas " +
      "deterministas por módulo (activaciones, slices de factura, reservas activas/consumidas, ejecuciones " +
      "repair/refund-terminate/replacement-transfer, cancelaciones y grants replacement) para proyectar " +
      "tablas hijas no vacías. Los casos worst-case de empresa completa (status/coverage/expiring sin " +
      "counterparty/direction, `total: true`, ventana normal y ventana estrecha con pocos resultados) y la " +
      "paginación profunda (cursor desde offset profundo verificando continuidad sin duplicados/huecos) usan " +
      "un tope de 4 muestras por caso y se ejecutan como **sustitutos acotados** de la concurrencia del " +
      "perfil: la concurrencia efectiva solicitada es `min(concurrencia_perfil, maxCalls)` (máximo 4), no la " +
      "concurrencia nominal del perfil. El nombre del caso usa `profile-N/effective-M`, y los parámetros " +
      "declaran `concurrency` (efectiva), `profileConcurrency` (nominal cuando se acota), `maxCalls`, " +
      '`warmupCalls`, `sampleMode: "capped-worst-case"` y `calls`; no debe leerse como una medición real a ' +
      "N conexiones. El warmup de esos casos también se acota (ver arriba).",
    "- `pg-read-models` captura `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` del SQL realmente emitido por la " +
      "fachada para aplicables, orden de grants sin filtro y con filtro, SQL de estado pushdown para " +
      "status/coverage/expiring (incluida la ventana estrecha), carga de reservas hijas, cursor de claims con y " +
      "sin filtro y count de `listClaims` con `total`; el estado/vigencia se empuja a PostgreSQL con las reglas " +
      "de dominio replicadas en la consulta y verificadas por tests de paridad memoria/PostgreSQL. Los planes " +
      "son evidencia de la corrida, no reglas de negocio duplicadas fuera de ese pushdown.",
    "- Los escenarios de activación/inbox/outbox y `pg-claims-executions` usan comandos, queries, fachada, " +
      "eventos y stores públicos sobre PostgreSQL real; los fixtures v1 de Billing replican la forma del " +
      "mensaje real sin importar el motor Billing. `pg-claims-executions` mide flujos completos " +
      "(open/review/revise/approve/executions/replacement) con verificaciones de invariantes y outbox.",
    "- WorkOrder/Billing/Inventory/Documents reales, broker, consumidores externos y workers de entrega no " +
      "existen en este monorepo: los contratos se prueban con fixtures/fakes locales. No hay SLO ni " +
      "presupuesto de producción; la retención/purge TTL es responsabilidad del host (no implementada en Warranty, " +
      "identidad durable post-purga verificada en tests).",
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
    appendExplainTable(lines, scenario, true);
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
  const usesDatasets = exercisedDatasets(env.options);
  const datasetsNote =
    usesDatasets.length > 0 ||
    env.options.scenarios.includes("pg-queries") ||
    env.options.scenarios.includes("pg-read-models")
      ? " (configurables con `--datasets`)."
      : " (`pg-queries`/`pg-read-models` no seleccionados; `--datasets` solo aplica a esos escenarios).";
  lines.push(
    "## Sin verificar",
    "",
    `- Datasets no ejecutados en esta corrida: ${
      pendingDatasetSizes.length === 0 ? "ninguno" : pendingDatasetSizes.join(", ")
    }${datasetsNote}`,
    "- Tamaños, concurrencias o repeticiones no listados arriba.",
    "- Planes `EXPLAIN ANALYZE` de cada combinación de filtro/cursor fuera de las muestras representativas.",
    "- Purga/retensión TTL de claves de idempotencia: el job sigue siendo del host y no existe en Warranty; " +
      "la idempotencia durable post-TTL (source fact/inbox/slices) se verifica con PostgreSQL real en " +
      "`ttl-idempotency.test.mjs` y no es una métrica de este bench.",
    "- Integraciones reales con otros motores, broker o red; servidores PostgreSQL separados, procesos/hosts " +
      "múltiples, presupuesto de producción y SLO (no definidos).",
    "",
  );
  return lines.join("\n");
}
