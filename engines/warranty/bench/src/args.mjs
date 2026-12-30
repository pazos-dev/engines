const ALL_SCENARIO_NAMES = Object.freeze([
  "pg-register-grants",
  "pg-activate-grants",
  "pg-claims-executions",
  "pg-queries",
  "pg-read-models",
  "pg-inbox-consume",
  "pg-outbox-protocol",
]);

const FULL_PROFILE = {
  scenarios: ALL_SCENARIO_NAMES,
  runs: 3,
  concurrencies: [1, 8, 16, 32],
  datasets: [10000],
  outboxBatch: 1,
  workloads: {
    register: 128,
    activate: 128,
    claims: 32,
    query: 320,
    readModels: 128,
    inbox: 128,
    outboxGrants: 64,
  },
  warmups: {
    register: 8,
    activate: 4,
    claims: 4,
    query: 4,
    readModels: 4,
    inbox: 8,
    outbox: 8,
  },
};

const PROFILES = {
  full: FULL_PROFILE,
  quick: {
    scenarios: ALL_SCENARIO_NAMES,
    runs: 1,
    concurrencies: [1, 8],
    datasets: [1000],
    outboxBatch: 4,
    workloads: {
      register: 16,
      activate: 16,
      claims: 8,
      query: 32,
      readModels: 16,
      inbox: 16,
      outboxGrants: 32,
    },
    warmups: {
      register: 4,
      activate: 2,
      claims: 2,
      query: 2,
      readModels: 2,
      inbox: 4,
      outbox: 4,
    },
  },
  stress: {
    scenarios: ALL_SCENARIO_NAMES,
    runs: 2,
    concurrencies: [16, 32],
    datasets: [100000],
    outboxBatch: 1,
    workloads: {
      register: 160,
      activate: 128,
      claims: 32,
      query: 320,
      readModels: 128,
      inbox: 160,
      outboxGrants: 64,
    },
    warmups: {
      register: 8,
      activate: 4,
      claims: 4,
      query: 4,
      readModels: 4,
      inbox: 8,
      outbox: 8,
    },
  },
};

const INTEGER = /^\d+$/;

export const ALL_SCENARIOS = [...ALL_SCENARIO_NAMES];

export class UsageError extends Error {}

export function parseArgs(argv) {
  const raw = {
    profile: "full",
    scenarios: null,
    datasets: null,
    concurrencies: null,
    runs: null,
    seed: 42,
    iterations: null,
    warmup: null,
    outboxBatch: null,
    durability: "experimental",
    output: null,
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
      case "profile":
        raw.profile = text(name, value);
        break;
      case "scenarios":
        if (raw.scenarios !== null) {
          throw new UsageError("--scenarios esta repetido");
        }
        raw.scenarios = list(name, value, (entry) => entry);
        break;
      case "datasets":
        raw.datasets = list(name, value, positiveInteger);
        break;
      case "concurrencies":
        raw.concurrencies = list(name, value, positiveInteger);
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
      case "durability":
        raw.durability = durabilityMode(value);
        break;
      case "output":
        raw.output = text(name, value);
        break;
      default:
        throw new UsageError(`flag desconocido: --${name}`);
    }
  }

  return raw;
}

export function resolveOptions(raw) {
  if (!Object.hasOwn(PROFILES, raw.profile)) {
    throw new UsageError(`--profile tiene que ser quick, full o stress, no ${raw.profile}`);
  }
  const base = PROFILES[raw.profile];
  const scenarios =
    raw.scenarios === null ? [...base.scenarios] : raw.scenarios.map((name) => name.trim());
  if (scenarios.length === 0) {
    throw new UsageError(`--scenarios no puede quedar vacio: ${ALL_SCENARIOS.join(",")}`);
  }
  const seenScenarios = new Set();
  for (const name of scenarios) {
    if (!ALL_SCENARIOS.includes(name)) {
      throw new UsageError(`--scenarios=${name} no existe: ${ALL_SCENARIOS.join(",")}`);
    }
    if (seenScenarios.has(name)) {
      throw new UsageError(`--scenarios tiene el escenario duplicado: ${name}`);
    }
    seenScenarios.add(name);
  }
  const workloads = {
    register: raw.iterations ?? base.workloads.register,
    activate: raw.iterations ?? base.workloads.activate,
    claims: raw.iterations ?? base.workloads.claims,
    query: raw.iterations ?? base.workloads.query,
    readModels: raw.iterations ?? base.workloads.readModels,
    inbox: raw.iterations ?? base.workloads.inbox,
    outboxGrants: raw.iterations ?? base.workloads.outboxGrants,
  };
  const warmups =
    raw.warmup === null
      ? { ...base.warmups }
      : {
          register: raw.warmup,
          activate: raw.warmup,
          claims: raw.warmup,
          query: raw.warmup,
          readModels: raw.warmup,
          inbox: raw.warmup,
          outbox: raw.warmup,
        };
  return {
    profile: raw.profile,
    scenarios,
    runs: raw.runs ?? base.runs,
    seed: raw.seed,
    concurrencies: raw.concurrencies ?? [...base.concurrencies],
    datasets: raw.datasets ?? [...base.datasets],
    outboxBatch: raw.outboxBatch ?? base.outboxBatch,
    durability: raw.durability,
    workloads,
    warmups,
    output: raw.output,
    noWrite: raw.noWrite,
  };
}

export function helpText() {
  return `Benchmark de Warranty (${ALL_SCENARIO_NAMES.join(", ")})

Perfiles:
  full   los 7 escenarios, concurrencias 1/8/16/32, dataset 10k, 3 repeticiones
  quick  los 7 escenarios con menos iteraciones y dataset 1k, 1 repeticion
  stress los 7 escenarios, concurrencias 16/32, dataset 100k, 2 repeticiones

Flags:
  --scenarios=a,b           escenarios a correr (segun perfil)
  --profile=full|quick|stress perfil de parametros (full)
  --datasets=a,b            tamanos sembrados para pg-queries/pg-read-models (full 10000; quick 1000; stress 100000)
  --concurrencies=a,b       concurrencias de los escenarios PostgreSQL (full 1,8,16,32)
  --runs=N                  repeticiones medidas por escenario
  --seed=N                  semilla PRNG entera sin signo (42)
  --iterations=N            pisa llamadas/unidades/flujos por caso de todos los escenarios
  --warmup=N                pisa el warmup de todos los escenarios
  --outbox-batch=N          lote de claim de pg-outbox-protocol (full/stress 1; quick 4)
  --durability=experimental|durable
                            settings del cluster descartable local (experimental)
  --output=ruta             ruta del reporte Markdown (results/<fecha-utc>-<commit>.md)
  --no-write                no escribe reporte Markdown
  --help                    imprime esta ayuda

Variables: WARRANTY_BENCH_DATABASE_URL apunta a un servidor PostgreSQL administrativo
(se crea y borra warranty_bench_<hex> y un rol de aplicacion NOBYPASSRLS por corrida);
sin ella se levanta un cluster descartable local en tmpdir (TMPDIR lo controla) con
initdb/pg_ctl: --durability=experimental (defecto) usa
fsync=off/full_page_writes=off/synchronous_commit=off; --durability=durable usa
fsync=on/synchronous_commit=on/full_page_writes=on. Nunca se lee DATABASE_URL y
NODE_ENV=production se rechaza.
`;
}

function durabilityMode(value) {
  const mode = text("durability", value);
  if (mode !== "experimental" && mode !== "durable") {
    throw new UsageError(`--durability tiene que ser experimental o durable, no ${mode}`);
  }
  return mode;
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
