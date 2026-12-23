const CORE_SCENARIOS = Object.freeze([
  "core-calculation",
  "core-obligations-posting",
  "pg-issue-series",
  "pg-source-consumption",
  "pg-outbox-claim",
  "pg-queries",
  "pg-idempotency-replay",
]);

export const ALL_SCENARIOS = [...CORE_SCENARIOS, "pg-stress-mixed"];

const FULL_PROFILE = {
  scenarios: CORE_SCENARIOS,
  runs: 3,
  workers: [1, 4, 16],
  stressSeconds: 5,
  coreIterations: 20,
  obligationsIterations: 10,
  pgIssueIterations: 48,
  pgSourceIterations: 48,
  outboxMessages: 200,
  queryIterations: 15,
  idempotencyIterations: 48,
  coreWarmup: 2,
  obligationsWarmup: 1,
  pgWarmup: 4,
  outboxWarmup: 20,
  queryWarmup: 2,
  idempotencyWarmup: 4,
  outboxBatch: 20,
  queryLimit: 50,
};

const PROFILES = {
  full: FULL_PROFILE,
  quick: {
    scenarios: CORE_SCENARIOS,
    runs: 3,
    workers: [1, 4, 16],
    stressSeconds: 2,
    coreIterations: 3,
    obligationsIterations: 2,
    pgIssueIterations: 8,
    pgSourceIterations: 8,
    outboxMessages: 40,
    queryIterations: 3,
    idempotencyIterations: 8,
    coreWarmup: 1,
    obligationsWarmup: 1,
    pgWarmup: 2,
    outboxWarmup: 4,
    queryWarmup: 1,
    idempotencyWarmup: 2,
    outboxBatch: 10,
    queryLimit: 50,
  },
  stress: {
    ...FULL_PROFILE,
    scenarios: Object.freeze(["pg-stress-mixed"]),
    runs: 2,
    workers: [4, 8, 16, 32],
    stressSeconds: 5,
  },
};

const INTEGER = /^\d+$/;

export class UsageError extends Error {}

export function parseArgs(argv) {
  const raw = {
    profile: "full",
    scenarios: null,
    runs: null,
    seed: 20261220,
    iterations: null,
    warmup: null,
    lines: null,
    obligationLines: null,
    workers: null,
    datasets: null,
    outboxBatch: null,
    queryLimit: null,
    queryConcurrency: 1,
    stressSeconds: null,
    noWrite: false,
    help: false,
  };

  for (const argument of argv) {
    if (argument === "--") continue;
    if (argument === "--help" || argument === "-h") {
      raw.help = true;
      continue;
    }
    if (argument === "--no-write") {
      raw.noWrite = true;
      continue;
    }
    if (!argument.startsWith("--")) {
      throw new UsageError(`argumento inesperado: ${argument}`);
    }
    const equals = argument.indexOf("=");
    const name = equals === -1 ? argument.slice(2) : argument.slice(2, equals);
    const value = equals === -1 ? true : argument.slice(equals + 1);
    switch (name) {
      case "scenarios":
        raw.scenarios = list(name, value, (entry) => entry);
        break;
      case "lines":
        raw.lines = list(name, value, positiveInteger);
        break;
      case "obligation-lines":
        raw.obligationLines = list(name, value, positiveInteger);
        break;
      case "workers":
        raw.workers = list(name, value, positiveInteger);
        break;
      case "datasets":
        raw.datasets = list(name, value, positiveInteger);
        break;
      case "profile":
        raw.profile = text(name, value);
        break;
      case "runs":
        raw.runs = positiveInteger(text(name, value));
        break;
      case "seed":
        raw.seed = uint32(name, value);
        break;
      case "iterations":
        raw.iterations = positiveInteger(text(name, value));
        break;
      case "warmup":
        raw.warmup = nonNegativeInteger(text(name, value));
        break;
      case "outbox-batch":
        raw.outboxBatch = positiveInteger(text(name, value));
        break;
      case "query-limit":
        raw.queryLimit = positiveInteger(text(name, value));
        break;
      case "query-concurrency":
        raw.queryConcurrency = positiveInteger(text(name, value));
        break;
      case "stress-seconds":
        raw.stressSeconds = positiveInteger(text(name, value));
        break;
      default:
        throw new UsageError(`flag desconocido: --${name}`);
    }
  }

  return raw;
}

export function resolveOptions(raw) {
  if (!Object.hasOwn(PROFILES, raw.profile)) {
    throw new UsageError(`--profile tiene que ser full, quick o stress, no ${raw.profile}`);
  }
  const base = PROFILES[raw.profile];
  if (raw.queryLimit !== null && (raw.queryLimit < 1 || raw.queryLimit > 100)) {
    throw new UsageError("--query-limit tiene que estar entre 1 y 100");
  }
  const scenarios =
    raw.scenarios === null
      ? [...base.scenarios]
      : raw.scenarios.map((name) => (name === "" ? "" : name.trim()));
  if (scenarios.length === 0) {
    throw new UsageError(`--scenarios no puede quedar vacio: ${ALL_SCENARIOS.join(",")}`);
  }
  for (const name of scenarios) {
    if (!ALL_SCENARIOS.includes(name)) {
      throw new UsageError(`--scenarios=${name} no existe: ${ALL_SCENARIOS.join(",")}`);
    }
  }
  const workloads = {
    core: raw.iterations ?? base.coreIterations,
    obligations: raw.iterations ?? base.obligationsIterations,
    issue: raw.iterations ?? base.pgIssueIterations,
    source: raw.iterations ?? base.pgSourceIterations,
    outbox: raw.iterations ?? base.outboxMessages,
    queries: raw.iterations ?? base.queryIterations,
    idempotency: raw.iterations ?? base.idempotencyIterations,
    coreWarmup: raw.warmup ?? base.coreWarmup,
    obligationsWarmup: raw.warmup ?? base.obligationsWarmup,
    pgWarmup: raw.warmup ?? base.pgWarmup,
    outboxWarmup: raw.warmup ?? base.outboxWarmup,
    queryWarmup: raw.warmup ?? base.queryWarmup,
    idempotencyWarmup: raw.warmup ?? base.idempotencyWarmup,
  };
  return {
    profile: raw.profile,
    scenarios,
    runs: raw.runs ?? base.runs,
    seed: raw.seed,
    lines: raw.lines ?? [10, 100, 500],
    obligationLines: raw.obligationLines ?? [100, 1000],
    workers: raw.workers ?? [...base.workers],
    datasets: raw.datasets ?? [1000, 10000],
    outboxBatch: raw.outboxBatch ?? base.outboxBatch,
    queryLimit: raw.queryLimit ?? base.queryLimit,
    queryConcurrency: raw.queryConcurrency,
    stressSeconds: raw.stressSeconds ?? base.stressSeconds,
    noWrite: raw.noWrite,
    workloads,
  };
}

export function helpText() {
  return `Benchmark de Billing (${ALL_SCENARIOS.join(", ")})

Perfiles:
  full   los 7 escenarios base, 3 repeticiones
  quick  los 7 escenarios base con menos iteraciones, 3 repeticiones
  stress solo pg-stress-mixed: workers 4/8/16/32, 5 s por etapa, 2 repeticiones

Flags:
  --scenarios=a,b          escenarios a correr (segun perfil; pg-stress-mixed siempre seleccionable)
  --profile=full|quick|stress perfil de parametros (full)
  --runs=N                 repeticiones medidas por escenario (full/quick 3, stress 2)
  --seed=N                 semilla PRNG entera sin signo (20261220)
  --iterations=N           pisa las llamadas/unidades por caso de todos los escenarios
  --warmup=N               pisa el warmup de todos los escenarios
  --lines=a,b,c            lineas de core-calculation (10,100,500)
  --obligation-lines=a,b   lineas de core-obligations-posting (100,1000)
  --workers=a,b,c          trabajadores de escenarios PostgreSQL (1,4,16; stress 4,8,16,32)
  --datasets=a,b           facturas sembradas para pg-queries (1000,10000)
  --outbox-batch=N         lote de claim de outbox (20 en full; 10 en quick)
  --query-limit=N          limite keyset de consultas, 1..100 (50)
  --query-concurrency=N    trabajadores concurrentes de pg-queries (1)
  --stress-seconds=N       segundos por etapa de pg-stress-mixed (full/stress 5; quick 2)
  --no-write               no escribe results/<fecha>-<commit>.md
  --help                   imprime esta ayuda

Variables: BILLING_BENCH_DATABASE_URL apunta a un servidor PostgreSQL administrativo
(se crea y borra una base billing_bench_<hex> por corrida); sin ella se levanta un cluster
descartable local en tmpdir con initdb/pg_ctl.
`;
}

function text(name, value) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new UsageError(`--${name} necesita un valor`);
  }
  return value;
}

function list(name, value, parseEntry) {
  const raw = text(name, value);
  const entries = raw.split(",").map((entry) => parseEntry(entry.trim()));
  if (entries.length === 0) {
    throw new UsageError(`--${name} necesita al menos un valor`);
  }
  return entries;
}

function uint32(name, value) {
  if (typeof value !== "string" || !INTEGER.test(value)) {
    throw new UsageError(`--${name} necesita un entero sin signo`);
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 0xffffffff) {
    throw new UsageError(`--${name} tiene que estar entre 0 y 4294967295`);
  }
  return parsed;
}

function positiveInteger(value) {
  const raw = String(value).trim();
  const parsed = Number(raw);
  if (!INTEGER.test(raw) || !Number.isInteger(parsed) || parsed < 1) {
    throw new UsageError(`entero positivo invalido: ${raw}`);
  }
  return parsed;
}

function nonNegativeInteger(value) {
  const raw = String(value).trim();
  const parsed = Number(raw);
  if (!INTEGER.test(raw) || !Number.isInteger(parsed)) {
    throw new UsageError(`entero no negativo invalido: ${raw}`);
  }
  return parsed;
}
