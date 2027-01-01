// Mediana [minimo-maximo] entre repeticiones. Sin umbrales.
import { percentile } from "./measure.mjs";

const number = (value) =>
  value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2);

function summary(values) {
  const median = number(percentile(values, 0.5));
  if (values.length === 1) return median;
  return `${median} [${number(Math.min(...values))}–${number(Math.max(...values))}]`;
}

function table(headers, rows) {
  const line = (cells) => `| ${cells.join(" | ")} |`;
  return [line(headers), line(headers.map(() => "---")), ...rows.map(line)].join("\n");
}

/** Agrupa los resultados repetidos por las columnas `keys` y resume las columnas `metrics`. */
function grouped(results, keys, metrics) {
  const groups = Map.groupBy(results, (result) => keys.map(([, key]) => result[key]).join("|"));
  return table(
    [...keys, ...metrics].map(([title]) => title),
    [...groups.values()].map((group) => [
      ...keys.map(([, key]) => group[0][key]),
      ...metrics.map(([, key]) => summary(group.map((result) => result[key]))),
    ]),
  );
}

const CASE = [
  ["líneas", "lines"],
  ["operación", "name"],
];
const LATENCY = [
  ["p50 ms", "p50"],
  ["p95 ms", "p95"],
  ["p99 ms", "p99"],
  ["ops/s", "opsPerSecond"],
];

export function renderReport({ environment, options, results, contended }) {
  return `# WorkOrder benchmarks — ${environment.date.slice(0, 10)} (${environment.commit})

## Entorno

- Fecha (UTC): ${environment.date}
- Commit: \`${environment.commit}\` (rama \`${environment.branch}\`, cambios sin commit: ${environment.dirty})
- Comando: \`${environment.command}\`
- CPU: ${environment.cpu}
- RAM total: ${environment.memory}
- Node: ${environment.node}
- ${environment.postgres}
- Perfil: \`${options.profile}\`; tamaños: ${options.sizes.join("/")} líneas; muestras: ${options.samples}; warmup: ${options.warmup}; repeticiones: ${options.runs}; semilla: ${options.seed}
- Escritores concurrentes: ${options.writers.join("/")}; operaciones por caso de contención: ${options.samples}

Mediana y rango \`[mín–máx]\` entre repeticiones. No hay umbrales ni SLO: son observaciones de esta máquina.

## Latencia y throughput (un cliente, en serie)

${grouped(results, CASE, LATENCY)}

## Filas y WAL por operación

Filas = \`n_tup_ins + n_tup_upd + n_tup_del\` de \`pg_stat_user_tables\`. WAL total = diferencia de \`pg_current_wal_insert_lsn()\` tras un \`CHECKPOINT\`; el reparto por tabla sale de \`pg_walinspect\` e incluye índices y TOAST. Con checksums de página (defecto de PostgreSQL 18), leer tuplas recién reescritas también genera WAL (hint bits y poda): por eso una operación sin filas hijas puede tener WAL en esas tablas.

${grouped(results, CASE, [
  ["filas", "rows"],
  ["filas hijas de la orden", "childRows"],
  ["WAL bytes", "walBytes"],
  ["WAL tablas hijas", "walChildBytes"],
  ["WAL idempotency_keys", "walIdempotencyBytes"],
])}

## Reparto del tiempo (% del total medido)

Tiempo de cada sentencia visto desde el cliente. \`otro SQL\` incluye \`begin\` y \`set_config\`. El resto hasta 100 es trabajo en Node (rehidratar, validar, armar DTO y serializar filas, también las del upsert).

${grouped(results, CASE, [
  ["upsert de hijas %", "childUpsertShare"],
  ["leer la orden %", "orderReadShare"],
  ["idempotency %", "idempotencyShare"],
  ["commit %", "commitShare"],
  ["otro SQL %", "otherSqlShare"],
])}

## Contención (assignLine)

Latencia hasta confirmar, incluidas las relecturas y reintentos por \`StaleOrderRevisionError\`.

${grouped(
  contended,
  [
    ["líneas", "lines"],
    ["escritores", "writers"],
    ["órdenes", "target"],
  ],
  [...LATENCY, ["conflictos/op", "conflictsPerOp"]],
)}
`;
}
