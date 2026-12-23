import { appendCaseTable, appendScenarioSummary, appendScenarioTable } from "./report.mjs";

function environmentMarkdown(env) {
  const options = env.options;
  const pg =
    env.pg === null
      ? "no utilizado en esta corrida"
      : `${env.pg.version} (fsync=${env.pg.fsync}, synchronous_commit=${env.pg.synchronousCommit}, ` +
        `full_page_writes=${env.pg.fullPageWrites})`;
  return [
    "## Entorno",
    "",
    `- Fecha (UTC): ${env.date}`,
    `- Commit: \`${env.git.commit}\` (rama \`${env.git.branch}\`, cambios sin commit: ${
      env.git.dirty === null ? "desconocido" : env.git.dirty ? "sí" : "no"
    })`,
    `- CPU: ${String(env.cpuCount)} vCPU — ${env.cpuModel}`,
    `- RAM total: ${(env.totalMemBytes / 1024 ** 3).toFixed(1)} GB`,
    `- Node: ${env.node} (${env.platform}/${env.arch})`,
    `- PostgreSQL: ${pg}`,
    `- Perfil: \`${options.profile}\`; repeticiones: ${String(options.runs)}; semilla PRNG: ${String(options.seed)}`,
    `- Escenarios: ${options.scenarios.map((name) => `\`${name}\``).join(", ")}`,
    `- Líneas core: ${options.lines.join("/")}; líneas obligaciones: ${options.obligationLines.join("/")}; ` +
      `workers PostgreSQL: ${options.workers.join("/")}; datasets consultas: ${options.datasets.join("/")}`,
    `- Lote outbox: ${String(options.outboxBatch)}; límite consultas: ${String(options.queryLimit)}; ` +
      `concurrencia consultas: ${String(options.queryConcurrency)}; etapa stress: ` +
      `${String(options.stressSeconds)} s (warmup ${String(Math.min(1, options.stressSeconds))} s)`,
    `- Iteraciones/unidades por caso: core=${String(options.workloads.core)}, ` +
      `obligaciones=${String(options.workloads.obligations)}, issue=${String(options.workloads.issue)}, ` +
      `source=${String(options.workloads.source)}, outbox=${String(options.workloads.outbox)}, ` +
      `queries=${String(options.workloads.queries)}, idempotencia=${String(options.workloads.idempotency)}`,
    `- Warmup por caso: core=${String(options.workloads.coreWarmup)}, ` +
      `obligaciones=${String(options.workloads.obligationsWarmup)}, ` +
      `pg=${String(options.workloads.pgWarmup)}, outbox=${String(options.workloads.outboxWarmup)}, ` +
      `queries=${String(options.workloads.queryWarmup)}, ` +
      `idempotencia=${String(options.workloads.idempotencyWarmup)}`,
    "",
    "## Metodología y límites",
    "",
    "- Datos sintéticos generados con PRNG Mulberry32 y semilla documentada; la base es efímera por corrida " +
      "(o una base temporal creada sobre `BILLING_BENCH_DATABASE_URL`).",
    "- Cada caso ejecuta el warmup por separado y luego llama a la API pública; las latencias son " +
      "muestras exactas de `process.hrtime.bigint()` ordenadas y los percentiles son rango más cercano.",
    `- Se reportan ${String(env.options.runs)} repeticiones con mediana y rango; no se fijan umbrales ni SLO. El bench solo falla ` +
      "ante errores funcionales inesperados o fallas de sanity, nunca por latencia.",
    "- No hay reintentos automáticos en los escenarios: la contención se reporta con espera de locks, " +
      "conflictos esperados y errores funcionales; los lotes vacíos de outbox se cuentan como `empty`.",
    "- PostgreSQL real para persistencia/concurrencia; los puertos externos (Inventory, Contabilidad, " +
      "Treasury, Valuation, Warranty, DGI/CFE) no se ejecutan: el bench mide los efectos durables y " +
      "outbox de Billing, no integraciones externas reales.",
    "- El clúster descartable local usa `fsync=off`, `full_page_writes=off` y `synchronous_commit=off` " +
      "por heredar el bootstrap de tests; si se explicita `BILLING_BENCH_DATABASE_URL`, se reportan " +
      "los valores efectivos del servidor. Las cifras no durables no presupuestan producción.",
    "- Pool por repetición: `max = max(workers) + 2` con valores por defecto de `pg`; cada UoW fija " +
      "`app.company_id` transaccional y RLS forzada con rol de aplicación sin BYPASSRLS.",
    "",
  ];
}

export function buildMarkdownReport({ env, summaries, failures }) {
  const lines = [
    `# Billing benchmarks — ${env.date.slice(0, 10)} (${env.git.commit})`,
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
    lines.push("## Fallas funcionales o de sanity", "");
    for (const failure of failures) lines.push(`- ${failure}`);
    lines.push("");
  } else {
    lines.push("## Fallas funcionales o de sanity", "", "Ninguna en la corrida medida.", "");
  }
  lines.push(
    "## Sin verificar",
    "",
    "- Integraciones reales con otros motores o adaptadores fiscales externos (solo contrato/fake).",
    "- Servidores PostgreSQL separados, red real, procesos/hosts múltiples y presupuesto de producción.",
    "",
  );
  return lines.join("\n");
}
