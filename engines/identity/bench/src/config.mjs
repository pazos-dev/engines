export const ALL_OPERATIONS = [
  "register",
  "login",
  "validate-session",
  "refresh",
  "effective-permissions",
  "create-company",
  "add-member",
  "assign-role",
  "invite-member",
  "accept-invitation",
  "seat-calculation",
  "revoke-session",
];

export const DEFAULTS = {
  users: 1000,
  companies: 10,
  shape: "spread",
  spares: 0,
  invitations: 0,
  revocations: 0,
  concurrency: 1,
  instances: 1,
  duration: 0,
  iterations: 100,
  ops: null,
  weights: null,
  seed: "identity-bench",
  help: false,
};

export class UsageError extends Error {}

export function parseArgs(argv) {
  const options = { ...DEFAULTS };

  for (const argument of argv) {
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
    const value = equals === -1 ? true : argument.slice(equals + 1);

    switch (name) {
      case "shape":
      case "ops":
      case "weights":
      case "seed":
        options[name] = text(name, value);
        break;
      case "users":
      case "companies":
      case "spares":
      case "invitations":
      case "revocations":
      case "concurrency":
      case "instances":
      case "duration":
      case "iterations":
        options[name] = integer(
          name,
          value,
          name === "duration" ||
            name === "iterations" ||
            name === "spares" ||
            name === "invitations" ||
            name === "revocations"
            ? 0
            : 1,
        );
        break;
      default:
        throw new UsageError(`flag desconocido: --${name}`);
    }
  }

  return options;
}

export function resolveOptions(options) {
  if (!["spread", "single"].includes(options.shape)) {
    throw new UsageError(`--shape tiene que ser spread o single, no ${options.shape}`);
  }

  if (options.duration === 0 && options.iterations === 0) {
    throw new UsageError("--duration=0 necesita --iterations para acotar la corrida");
  }

  if (options.users < 1) {
    throw new UsageError("--users tiene que ser al menos 1");
  }

  const companies = options.shape === "single" ? 1 : options.companies;

  if (companies > options.users) {
    throw new UsageError("--companies no puede superar --users: cada compania necesita un owner");
  }

  const names =
    options.ops === null
      ? ALL_OPERATIONS
      : options.ops
          .split(",")
          .map((name) => name.trim())
          .filter(Boolean);

  if (names.length === 0) {
    throw new UsageError(`--ops no puede quedar vacio: ${ALL_OPERATIONS.join(",")}`);
  }

  for (const name of names) {
    if (!ALL_OPERATIONS.includes(name)) {
      throw new UsageError(`--ops=${name} no existe: ${ALL_OPERATIONS.join(",")}`);
    }
  }

  return {
    users: options.users,
    companies,
    shape: options.shape,
    spares: options.spares > 0 ? options.spares : Math.min(options.users, 1000),
    invitations: options.invitations > 0 ? options.invitations : Math.min(options.users, 1000),
    revocations: options.revocations > 0 ? options.revocations : Math.min(options.users, 1000),
    concurrency: options.concurrency,
    instances: options.instances,
    durationSeconds: options.duration,
    iterations: options.iterations,
    seed: options.seed,
    operations: weightsOf(options.weights, names),
  };
}

function weightsOf(spec, names) {
  const weights = new Map(names.map((name) => [name, 1]));

  if (spec === null) {
    return names.map((name) => ({ name, weight: weights.get(name) }));
  }

  for (const entry of spec.split(",")) {
    const [name, rawWeight] = entry.split(":").map((part) => part.trim());

    if (!names.includes(name)) {
      throw new UsageError(`--weights nombra una operacion que no esta en --ops: ${name}`);
    }

    const weight = Number(rawWeight);

    if (!Number.isInteger(weight) || weight < 1) {
      throw new UsageError(`--weights=${entry} necesita un peso entero positivo`);
    }

    weights.set(name, weight);
  }

  return names.map((name) => ({ name, weight: weights.get(name) }));
}

function text(name, value) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new UsageError(`--${name} necesita un valor`);
  }

  return value;
}

function integer(name, value, minimum) {
  const parsed = Number(value);

  if (!Number.isInteger(parsed) || parsed < minimum) {
    throw new UsageError(`--${name} necesita un entero >= ${minimum}`);
  }

  return parsed;
}

export function helpText(mode) {
  return `Benchmark de identity (${mode})

Flags:
  --users=N          usuarios sembrados (1000)
  --companies=N      companias sembradas; con --shape=single se fuerza 1 (10)
  --shape=spread|single  usuarios repartidos entre companias o todos en una (spread)
  --spares=N         usuarios sin compania para add-member (min(users, 1000))
  --invitations=N    invitaciones pendientes sembradas para aceptar (min(users, 1000))
  --revocations=N    sesiones sembradas para revocar (min(users, 1000))
  --concurrency=N    trabajadores en vuelo por instancia (1)
  --instances=N      instancias del backend, cada una con su pool/engine (1)
  --duration=N       segundos de carga; 0 lo desactiva (0)
  --iterations=N     total de llamadas; 0 lo desactiva (100)
  --ops=a,b          operaciones separadas por coma (todas)
  --weights=a:3,b:1  peso relativo de cada operacion (1 por operacion)
  --seed=TEXT        prefijo de datos generados (identity-bench)
  --help             imprime esta ayuda

Operaciones: ${ALL_OPERATIONS.join(", ")}
`;
}
