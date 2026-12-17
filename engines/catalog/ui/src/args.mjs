// Flags del servidor de la UI local: puerto y backend inicial.

export const TARGETS = Object.freeze(["memory", "postgres"]);
export const DEFAULT_COMPANY = "empresa-demo";

export const DEFAULTS = Object.freeze({
  port: 4173,
  target: "memory",
  company: DEFAULT_COMPANY,
  help: false,
});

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

    if (name !== "port" && name !== "target" && name !== "company") {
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

    if (name === "port") {
      if (!/^\d+$/.test(value)) {
        throw new UsageError(`--port necesita un entero, no ${value}`);
      }
      const port = Number(value);
      if (port < 1 || port > 65535) {
        throw new UsageError(`--port tiene que estar entre 1 y 65535, no ${port}`);
      }
      options.port = port;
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

    if (!TARGETS.includes(value)) {
      throw new UsageError(`--target tiene que ser ${TARGETS.join("|")}, no ${value}`);
    }
    options.target = value;
  }

  return options;
}

export function help() {
  return [
    "Uso: pnpm ui -- [flags]",
    "     node ui/server.mjs [flags]",
    "",
    "Flags (entre parentesis el valor por defecto):",
    `  --port <n>                 puerto local en 127.0.0.1 (${DEFAULTS.port})`,
    `  --target memory|postgres   backend inicial (${DEFAULTS.target})`,
    `  --company <texto>          compañía del catálogo (${DEFAULTS.company})`,
    "  --help                     muestra esta ayuda",
    "",
    "Requiere `pnpm build` en engines/catalog antes de levantar la UI.",
    "Postgres local: CATALOG_PG_URL o postgresql://postgres:postgres@127.0.0.1:5432/postgres",
    "",
    "Ejemplos:",
    "  pnpm ui",
    "  node ui/server.mjs --port 4190 --target memory",
    "  node ui/server.mjs --port 4191 --target postgres --company alfa",
  ].join("\n");
}
