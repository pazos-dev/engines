import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Pool } from "pg";

import { ensureDatabase } from "./ensure-database.mjs";
import { readSchemaSql } from "./schema-sql.mjs";

// La correa de migraciones del adaptador.
//
// El libro mayor es `schema_migrations`: una fila por migracion aplicada, con su numero y su nombre.
// `schema.sql` sigue siendo el baseline —la fuente canonica de la creacion desde cero— y una base
// vacia lo aplica entero y registra que todas las migraciones ya estan adentro, porque el baseline
// las incluye. Una base que ya existe no se recrea: se le aplican solo las pendientes, en orden.
//
// Cada migracion y su fila del libro commitean juntos (S6): van adentro de la misma transaccion, asi
// que una migracion que falla a la mitad no deja ni el esquema a medio cambiar ni el registro que
// dice que se aplico. El `down` revierte en orden inverso y borra la fila en esa misma transaccion.
const MIGRATIONS = fileURLToPath(new URL("../migrations/", import.meta.url));
const FILE = /^(\d{3})-([a-z0-9]+(?:-[a-z0-9]+)*)\.(up|down)\.sql$/;

const CREATE_LEDGER = `create table if not exists schema_migrations (
  number     integer primary key,
  name       text not null,
  applied_at timestamptz not null default now()
)`;

/**
 * Las migraciones del directorio, en orden y con sus dos mitades.
 *
 * Un archivo que no siga `NNN-<topico>-{up,down}.sql` corta la corrida: una migracion que el motor no
 * reconoce se saltearia en silencio, que es peor que no tenerla.
 */
export function migrations(directory = MIGRATIONS) {
  const found = new Map();

  for (const file of readdirSync(directory).toSorted()) {
    if (!file.endsWith(".sql")) {
      continue;
    }

    const match = FILE.exec(file);

    if (match === null) {
      throw new Error(`${file} does not follow NNN-<topic>-{up,down}.sql`);
    }

    const [, digits, name, direction] = match;
    const number = Number(digits);
    const entry = found.get(number) ?? { number, name, up: null, down: null };

    if (entry.name !== name) {
      throw new Error(`migration ${digits} has two names: ${entry.name} and ${name}`);
    }

    entry[direction] = join(directory, file);
    found.set(number, entry);
  }

  return [...found.values()]
    .toSorted((left, right) => left.number - right.number)
    .map((entry) => {
      if (entry.up === null || entry.down === null) {
        throw new Error(`migration ${entry.number} needs both its up and its down`);
      }

      return entry;
    });
}

/**
 * Lleva la base al dia: baseline si esta vacia, y despues solo las migraciones pendientes.
 *
 * Devuelve lo que aplico. `baseline` dice si la base se creo desde `schema.sql`, que es el unico caso
 * en el que las migraciones entran registradas sin correrse.
 */
export async function migrateUp(client, options = {}) {
  const entries = options.entries ?? migrations();

  await client.query(CREATE_LEDGER);

  if (await isEmpty(client)) {
    await transaction(client, async () => {
      await client.query(readSchemaSql());

      for (const entry of entries) {
        await record(client, entry);
      }
    });

    return { baseline: true, applied: entries };
  }

  const done = new Set(await appliedNumbers(client));
  const pending = entries.filter((entry) => !done.has(entry.number));

  for (const entry of pending) {
    await transaction(client, async () => {
      await client.query(readFileSync(entry.up, "utf8"));
      await record(client, entry);
    });
  }

  return { baseline: false, applied: pending };
}

/** Revierte las migraciones aplicadas con numero `target` o mayor, de la ultima a la primera. */
export async function migrateDown(client, target, options = {}) {
  const entries = options.entries ?? migrations();

  await client.query(CREATE_LEDGER);

  const done = new Set(await appliedNumbers(client));
  const reverting = entries
    .filter((entry) => entry.number >= target && done.has(entry.number))
    .toReversed();

  for (const entry of reverting) {
    await transaction(client, async () => {
      await client.query(readFileSync(entry.down, "utf8"));
      await client.query("delete from schema_migrations where number = $1", [entry.number]);
    });
  }

  return reverting;
}

/** Una base vacia es una sin el baseline, y el baseline empieza por el almacen: la raiz del arbol. */
async function isEmpty(client) {
  const { rows } = await client.query("select to_regclass('warehouse') is null as empty");

  return rows[0]?.empty === true;
}

async function appliedNumbers(client) {
  const { rows } = await client.query("select number from schema_migrations");

  return rows.map((row) => row.number);
}

function record(client, entry) {
  return client.query("insert into schema_migrations (number, name) values ($1, $2)", [
    entry.number,
    entry.name,
  ]);
}

async function transaction(client, work) {
  await client.query("begin");

  try {
    const value = await work();
    await client.query("commit");
    return value;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  }
}

function label(entry) {
  return `${String(entry.number).padStart(3, "0")}-${entry.name}`;
}

function targetNumber(value) {
  const number = Number(value);

  if (!Number.isInteger(number) || number < 1) {
    throw new Error(`down needs the number of the migration to revert, for example: down 001`);
  }

  return number;
}

/**
 * El comando que pidio la linea de comandos, ya validado.
 *
 * Cualquier argumento que no sea el esperado por `up` o `down NNN` corta antes de abrir el pool: una
 * opcion ignorada en silencio como `--dry-run` convertiria un intento de vista previa en un rollback
 * destructivo.
 */
export function parseCommand(argv) {
  const [command = "up", ...rest] = argv;

  if (command === "up") {
    if (rest.length > 0) {
      throw new Error(`up takes no arguments: got ${rest.join(" ")}`);
    }

    return { command: "up" };
  }

  if (command === "down") {
    if (rest.length !== 1) {
      throw new Error(`down takes exactly one migration number, for example: down 001`);
    }

    return { command: "down", target: targetNumber(rest[0]) };
  }

  throw new Error(`unknown command ${command}: use up, or down NNN`);
}

async function main(argv) {
  const { command, target } = parseCommand(argv);
  const pool = new Pool({ connectionString: ensureDatabase() });
  const client = await pool.connect();

  try {
    if (command === "up") {
      const result = await migrateUp(client);

      if (result.baseline) {
        console.log(
          `baseline created from schema.sql (${result.applied.length} migrations inside)`,
        );
      } else if (result.applied.length === 0) {
        console.log("nothing pending");
      } else {
        for (const entry of result.applied) {
          console.log(`applied ${label(entry)}`);
        }
      }
    } else {
      const reverted = await migrateDown(client, target);

      console.log(
        reverted.length === 0
          ? "nothing to revert"
          : `reverted ${reverted.map((entry) => label(entry)).join(", ")}`,
      );
    }
  } finally {
    client.release();
    await pool.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
