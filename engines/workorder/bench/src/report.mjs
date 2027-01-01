// Mediana [minimo-maximo] entre repeticiones. Sin umbrales.
/** Mediana convencional: con una cantidad par promedia los dos centrales. */
function medianOf(values) {
  const sorted = values.toSorted((left, right) => left - right);
  const half = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

const number = (value) =>
  value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2);

function summary(values) {
  const median = number(medianOf(values));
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

Mediana (con repeticiones pares, promedio de las dos centrales) y rango \`[mín–máx]\` entre repeticiones; los percentiles de cada repetición son de rango más cercano. Cada caso usa una base recién sembrada. No hay umbrales ni SLO: son observaciones de esta máquina.

## Latencia y throughput (un cliente, en serie)

${grouped(results, CASE, LATENCY)}

## Filas y WAL por operación

Filas = \`n_tup_ins + n_tup_upd + n_tup_del\` de \`pg_stat_user_tables\`. WAL total = diferencia de \`pg_current_wal_insert_lsn()\` tras un \`CHECKPOINT\`; el reparto por tabla sale de \`pg_walinspect\` e incluye índices y TOAST. Una operación sin filas hijas escritas puede tener WAL en esas tablas (bloqueos de fila, hint bits o poda): el reparto no distingue la causa.

${grouped(results, CASE, [
  ["filas", "rows"],
  ["filas hijas de la orden", "childRows"],
  ["WAL bytes", "walBytes"],
  ["WAL tablas hijas", "walChildBytes"],
  ["WAL idempotency_keys", "walIdempotencyBytes"],
])}

## Tiempo de SQL

Medias por operación. El upsert es el tiempo de sus sentencias visto desde el cliente: no incluye la serialización de las filas en Node.

${grouped(results, CASE, [
  ["operación, media ms", "meanMs"],
  ["upsert de hijas, media ms", "childUpsertMs"],
])}

## Reparto del tiempo (% acumulado)

Suma del tiempo de cada clase de sentencia sobre la suma del tiempo de las operaciones medidas; no describe la operación mediana.

\`otro SQL\` incluye \`begin\` y \`set_config\`. El resto hasta 100 es trabajo en Node (rehidratar, validar, armar DTO y serializar filas, también las del upsert).

${grouped(results, CASE, [
  ["upsert de hijas %", "childUpsertShare"],
  ["leer la orden %", "orderReadShare"],
  ["idempotency %", "idempotencyShare"],
  ["commit %", "commitShare"],
  ["otro SQL %", "otherSqlShare"],
])}

## Contención (assignLine)

Cada comando bloquea la orden (\`FOR NO KEY UPDATE\`) y recién después compara \`expectedRevision\`. La latencia es hasta confirmar: incluye la espera del bloqueo, las relecturas y los reintentos por \`StaleOrderRevisionError\`, sin separar cuánto aporta cada uno.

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
