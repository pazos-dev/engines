// Flags del bench de servicios. Valores por defecto entre parentesis en `--help`.
import { BENCH_COMPANY } from "./data.mjs";

export const TARGETS = Object.freeze(["memory", "postgres", "both"]);

export const DEFAULT_IDEMPOTENCY_ITERATIONS = 50;
export const DEFAULT_CONCURRENCY_ITERATIONS = 5;

export const DEFAULTS = Object.freeze({
  target: "both",
  company: BENCH_COMPANY,
  rows: 500,
  iterations: null,
  concurrency: 16,
  duration: 3,
  seed: 42,
  help: false,
});

const INTEGER_FLAGS = new Set(["rows", "iterations", "concurrency", "duration", "seed"]);

export class UsageError extends Error {}

export function parseArgs(argv) {
  const options = { ...DEFAULTS };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];

    if (argument === "--") {
      continue;
    }

    if (argument === "--help" || argument === "-h") {
      options.help = true;
      continue;
    }

    if (!argument.startsWith("--")) {
      throw new UsageError(`argumento inesperado: ${argument}`);
    }

    const equals = argument.indexOf("=");
    const name = equals === -1 ? argument.slice(2) : argument.slice(2, equals);

    if (name === "help") {
      options.help = true;
      continue;
    }

    if (name !== "target" && name !== "company" && !INTEGER_FLAGS.has(name)) {
      throw new UsageError(`flag desconocido: --${name}`);
    }

    let value = equals === -1 ? undefined : argument.slice(equals + 1);

    if (value === undefined) {
      value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new UsageError(`--${name} necesita un valor`);
      }
      index += 1;
    }

    if (name === "target") {
      if (!TARGETS.includes(value)) {
        throw new UsageError(`--target tiene que ser ${TARGETS.join("|")}, no ${value}`);
      }
      options.target = value;
      continue;
    }

    if (name === "company") {
      const company = value.trim();
      if (company === "") {
        throw new UsageError("--company necesita un texto no vacío");
      }
      options.company = company;
      continue;
    }

    options[name] = integer(name, value, name === "seed" ? 0 : 1);
  }

  return options;
}

function integer(name, value, minimum) {
  if (!/^\d+$/.test(value)) {
    throw new UsageError(`--${name} necesita un entero, no ${String(value)}`);
  }

  const parsed = Number(value);

  if (parsed < minimum) {
    throw new UsageError(`--${name} tiene que ser ${minimum} o mas, no ${parsed}`);
  }

  return parsed;
}

const HELP_FLAGS = [
  ["--target=memory|postgres|both", DEFAULTS.target, "adaptadores a medir"],
  ["--company", DEFAULTS.company, "compañía del catálogo (alcance de la instancia)"],
  ["--rows", DEFAULTS.rows, "servicios sembrados para la prueba de carga"],
  [
    "--iterations",
    `${DEFAULT_IDEMPOTENCY_ITERATIONS} / ${DEFAULT_CONCURRENCY_ITERATIONS}`,
    "repeticiones de idempotencia / escrituras por trabajador en el contador CAS",
  ],
  ["--concurrency", DEFAULTS.concurrency, "trabajadores concurrentes"],
  ["--duration", DEFAULTS.duration, "segundos de la prueba de carga"],
  ["--seed", DEFAULTS.seed, "semilla del generador de datos coherentes"],
  ["--help", "false", "muestra esta ayuda"],
];

export function help() {
  return [
    "Uso: pnpm bench -- [flags]",
    "     node bench/scripts/run.mjs [flags]",
    "",
    "Flags (entre parentesis el valor por defecto):",
    ...HELP_FLAGS.map(
      ([flag, fallback, description]) => `  ${flag.padEnd(30)} ${description} (${fallback})`,
    ),
    "",
    "Requiere `pnpm build` en engines/catalog antes de correr el bench.",
    "Postgres local: CATALOG_PG_URL o postgresql://postgres:postgres@127.0.0.1:5432/postgres",
    "",
    "Escenarios:",
    "  idempotencia  alta idempotente, conflicto de contenido, reintento de update y stale",
    "  concurrencia  carreras de alta y update, y contador CAS con reintentos",
    "  carga         siembra de --rows y mezcla balanceada durante --duration segundos",
    "",
    "Ejemplos:",
    "  pnpm bench",
    "  pnpm bench -- --target memory --rows 50 --iterations 5 --concurrency 4 --duration 1",
    "  pnpm bench -- --target postgres --seed 7 --company alfa",
  ].join("\n");
}
