import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Pool, PoolClient } from "pg";

/**
 * Donde vive el DDL dentro del paquete publicado.
 *
 * El SQL se queda en `src/schema/` y no se compila: `tsc` solo copia `.ts`, y duplicar los archivos
 * en `dist` obligaria a un paso de build que puede quedar desactualizado. El paquete publica
 * `src/schema` en `files`, asi que la ruta resuelve igual desde el repo y desde el tarball.
 */
export const SCHEMA_DIRECTORY = fileURLToPath(new URL("../src/schema/", import.meta.url));

/**
 * Los nombres que el creador acepta: un prefijo numerico de tres digitos y un slug en minusculas.
 *
 * Tres digitos fijos, a diferencia de los dos o tres del motor contable: aca el orden es una cadena
 * de dependencias de trece tablas y una ampliacion que necesite un archivo intermedio tiene sitio de
 * sobra. El prefijo es orden de aplicacion, no version.
 */
export const SCHEMA_FILE_PATTERN = /^\d{3}-[a-z0-9-]+\.sql$/;

/**
 * Las trece tablas de D11, en orden de creacion.
 *
 * El orden no es alfabetico: es el de las dependencias. `company`, `"user"` y `permission` no
 * dependen de nada; `membership_role` necesita a `membership` y a `role` para poder declarar sus dos
 * claves foraneas compuestas. La guarda de "el esquema ya existe", el teardown y las pruebas leen
 * esta lista, asi que no puede separarse de los archivos.
 */
export const SCHEMA_TABLES = [
  "company",
  "user",
  "credential",
  "permission",
  "role",
  "role_permission",
  "company_disabled_permission",
  "membership",
  "membership_role",
  "invitation",
  "identity_challenge",
  "session",
  "security_audit",
] as const;

/** Las tablas que agregan las migraciones versionadas despues del baseline (S14, T23/JD-B-005). */
const MIGRATION_TABLES = ["idempotency_key"] as const;

/** El resto de lo que crea el esquema, en el orden en que hay que tirarlo: despues de las tablas. */
export const SCHEMA_FUNCTIONS = ["identity_touch_updated_at"] as const;

export const SCHEMA_DOMAINS = ["identity_settings"] as const;

/** La tabla del libro mayor de migraciones versionadas (S14, A10). */
export const SCHEMA_MIGRATION_TABLE = "schema_migration";

/** Un meta-comando de psql empieza con barra invertida y no llega al cliente de node-postgres. */
const META_COMMAND = /^\s*\\/;

export type SchemaErrorCode = "SCHEMA_FILE_INVALID" | "SCHEMA_ALREADY_PRESENT";

export class SchemaError extends Error {
  readonly code: SchemaErrorCode;

  constructor(code: SchemaErrorCode, message: string) {
    super(message);
    this.name = "SchemaError";
    this.code = code;
  }
}

export interface SchemaFile {
  readonly name: string;
  readonly sql: string;
}

export interface CreateSchemaOptions {
  /** Reemplaza el directorio publicado; las pruebas lo usan para probar el lector, nunca para saltar archivos. */
  readonly directory?: string;
}

/** Cualquier cosa que pueda correr una sentencia: un `Pool`, un `PoolClient` o un cliente de las pruebas. */
export type Queryable = Pick<PoolClient, "query">;

/** Crear el esquema toma un pool y fija una conexion, o usa la conexion que el llamador ya tiene. */
export type SchemaTarget = Queryable | Pool;

interface ExistingTable {
  readonly name: string;
}

/**
 * Lee los archivos del esquema en orden de aplicacion.
 *
 * Los archivos siguen siendo la fuente de verdad del SQL: el modulo de migraciones los agrupa en
 * versiones con checksum y createSchema los aplica como creacion. Un directorio sin archivos tira
 * en vez de devolver una lista vacia, porque crear nada mientras se informa exito deja una base que
 * solo parece lista.
 */
export function readSchema(directory: string = SCHEMA_DIRECTORY): readonly SchemaFile[] {
  const files = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => entry.name)
    .toSorted();

  if (files.length === 0) {
    throw new SchemaError(
      "SCHEMA_FILE_INVALID",
      `El directorio ${directory} no contiene archivos .sql para crear el esquema.`,
    );
  }

  return files.map((name) => {
    if (!SCHEMA_FILE_PATTERN.test(name)) {
      throw new SchemaError(
        "SCHEMA_FILE_INVALID",
        `El archivo ${name} no respeta el formato NNN-nombre.sql del directorio de creacion del esquema.`,
      );
    }

    const sql = readFileSync(join(directory, name), "utf8");
    rejectMetaCommands(name, sql);

    return { name, sql };
  });
}

/**
 * El teardown, en el orden exacto en que se ejecuta.
 *
 * Tira las tablas en orden inverso al de creacion —asi ninguna clave foranea queda apuntando a una
 * tabla que ya no esta— y despues el resto de lo que crea el esquema. Es idempotente: un teardown
 * que falla porque la base ya estaba limpia no sirve para reconstruir nada.
 */
export function teardownStatements(): readonly string[] {
  const allTables = [...SCHEMA_TABLES, ...MIGRATION_TABLES];
  const tables = allTables.toReversed().map((table) => `drop table if exists "${table}"`);

  return [
    ...tables,
    ...SCHEMA_FUNCTIONS.map((name) => `drop function if exists ${name}()`),
    ...SCHEMA_DOMAINS.map((name) => `drop domain if exists ${name}`),
    `drop table if exists "${SCHEMA_MIGRATION_TABLE}"`,
  ];
}

/**
 * Crea el esquema desde cero, en una transaccion, y devuelve los nombres de los archivos aplicados.
 *
 * Se niega a correr en una base donde ya este alguna de las trece tablas: crear un esquema sobre
 * otro no es un no-op que se pueda distinguir de una base a medio crear, asi que falla en voz alta en
 * vez de adivinar. No escribe nada mas: ni tabla de versiones, ni checksums, ni bookkeeping; eso lo
 * hace `migrateSchema`, que adopta lo creado aca sin volver a aplicar el esquema.
 *
 * Acepta un `Pool` y toma una conexion para toda la corrida, porque `begin` y `commit` enviados a un
 * pool pueden caer en dos conexiones distintas y convertir la transaccion en una secuencia de
 * autocommits.
 */
export async function createSchema(
  target: SchemaTarget,
  options: CreateSchemaOptions = {},
): Promise<readonly string[]> {
  if (!isPool(target)) return runCreate(target, options);

  const client = await target.connect();
  try {
    return await runCreate(client, options);
  } finally {
    client.release();
  }
}

/**
 * Tira lo que crea el esquema, en orden inverso, y devuelve las tablas tiradas en ese orden.
 *
 * Es lo que necesita una prueba de integracion para limpiar su base descartable y lo que necesita un
 * host que reconstruye desde cero. No lleva opciones: el teardown no depende de los archivos, sino
 * de lo que el esquema crea, y esa lista es la misma que usa `createSchema`.
 */
export async function dropSchema(target: SchemaTarget): Promise<readonly string[]> {
  if (!isPool(target)) return runDrop(target);

  const client = await target.connect();
  try {
    return await runDrop(client);
  } finally {
    client.release();
  }
}

// Un pool es lo unico de por aca que cuenta sus conexiones: un `Client` y un `PoolClient` tambien
// tienen `connect`, asi que ese marcador no los distingue de un pool.
function isPool(target: SchemaTarget): target is Pool {
  return "totalCount" in target;
}

function rejectMetaCommands(name: string, sql: string): void {
  const lines = sql.split("\n");

  for (const [index, line] of lines.entries()) {
    if (!META_COMMAND.test(line)) continue;

    throw new SchemaError(
      "SCHEMA_FILE_INVALID",
      `El archivo ${name} usa '${line.trim()}' en la linea ${index + 1}: el cliente de node-postgres ` +
        "no ejecuta meta-comandos de psql, asi que un archivo con ellos no crearia el esquema.",
    );
  }
}

async function runCreate(
  client: Queryable,
  options: CreateSchemaOptions,
): Promise<readonly string[]> {
  const files = readSchema(options.directory);

  await client.query("begin");
  try {
    const existing = await client.query<ExistingTable>(
      `select table_name as name
       from information_schema.tables
       where table_schema = current_schema() and table_name = any($1::text[])
       order by array_position($1::text[], table_name)
       limit 1`,
      [[...SCHEMA_TABLES]],
    );

    const found = existing.rows[0];
    if (found !== undefined) {
      throw new SchemaError(
        "SCHEMA_ALREADY_PRESENT",
        `El esquema ya existe: la tabla ${found.name} esta presente. createSchema solo crea un esquema vacio.`,
      );
    }

    for (const file of files) {
      await client.query(file.sql);
    }

    await client.query("commit");

    return files.map((file) => file.name);
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  }
}

async function runDrop(client: Queryable): Promise<readonly string[]> {
  await client.query("begin");
  try {
    for (const statement of teardownStatements()) {
      await client.query(statement);
    }

    await client.query("commit");

    return [...SCHEMA_TABLES, ...MIGRATION_TABLES].toReversed();
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  }
}
