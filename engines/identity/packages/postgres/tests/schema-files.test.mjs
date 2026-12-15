import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import {
  SCHEMA_DIRECTORY,
  SCHEMA_DOMAINS,
  SCHEMA_FUNCTIONS,
  SCHEMA_MIGRATION_TABLE,
  SCHEMA_TABLES,
  SchemaError,
  readSchema,
  teardownStatements,
} from "../dist/index.js";

// Contrato estatico del esquema: se lee el DDL publicado y se afirma lo que el archivo tiene que
// decir, sin base de datos. Lo que necesita al motor lo prueban `schema.test.mjs` y `tenancy.test.mjs`.

const FILES = readSchema();

/** Las tablas que crea cada archivo, en el orden en que los archivos se aplican. */
function createdTables() {
  return FILES.flatMap((file) =>
    [...file.sql.matchAll(/^create table "?(\w+)"? \(/gm)].map((match) => match[1]),
  );
}

/** El DDL sin comentarios: las afirmaciones miran codigo, no prosa. */
function codeOnly() {
  return FILES.map((file) => file.sql.replaceAll(/--.*$/gm, "")).join("\n");
}

function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);

    return entry.isDirectory() ? walk(path) : [path];
  });
}

/** Un esquema de mentira en un directorio temporal: el lector no depende del repositorio. */
function withScratchSchema(files, work) {
  const directory = mkdtempSync(join(tmpdir(), "identity-schema-"));

  try {
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(directory, name), content, "utf8");
    }

    return work(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("the schema is one file per concept, with the naming the creator accepts", () => {
  assert.deepEqual(
    FILES.map((file) => file.name),
    [
      "010-support.sql",
      "020-company.sql",
      "030-user.sql",
      "040-credential.sql",
      "050-permission.sql",
      "060-role.sql",
      "070-role-permission.sql",
      "080-company-disabled-permission.sql",
      "090-membership.sql",
      "100-membership-role.sql",
      "110-invitation.sql",
      "120-identity-challenge.sql",
      "130-session.sql",
      "135-session-ending.sql",
      "140-security-audit.sql",
    ],
    "los archivos, en orden de aplicacion",
  );
});

test("every file under schema/ is read by the entry point", () => {
  const onDisk = walk(SCHEMA_DIRECTORY)
    .map((file) => relative(SCHEMA_DIRECTORY, file))
    .toSorted();

  assert.ok(onDisk.length > 0, "schema/ no tiene archivos");
  assert.deepEqual(
    FILES.map((file) => file.name).toSorted(),
    onDisk,
    "hay un archivo de schema/ que la entrada no incluye",
  );
});

test("the thirteen tables of D11 are created in dependency order", () => {
  assert.deepEqual(
    createdTables(),
    [...SCHEMA_TABLES],
    "el orden de creacion es el de las dependencias, y la lista publicada dice lo mismo",
  );
  assert.equal(createdTables().length, 13, "las trece tablas de D11");
});

test("no table references a table that is not created before it", () => {
  const created = new Map();
  const references = [];
  let offset = 0;

  for (const file of FILES) {
    for (const match of file.sql.matchAll(/^create table "?(\w+)"? \(/gm)) {
      created.set(match[1], offset + match.index);
    }

    for (const match of file.sql.matchAll(/references "?(\w+)"? \(/g)) {
      references.push({ target: match[1], position: offset + match.index, file: file.name });
    }

    offset += file.sql.length + 1;
  }

  assert.ok(
    references.length >= 13,
    `pocas claves foraneas para trece tablas: ${references.length}`,
  );

  for (const reference of references) {
    assert.ok(created.has(reference.target), `${reference.file} referencia una tabla inexistente`);
    assert.ok(
      created.get(reference.target) < reference.position,
      `${reference.file} referencia ${reference.target}, que no se crea antes`,
    );
  }
});

test("the teardown drops every table in reverse creation order", () => {
  const statements = teardownStatements();
  const expected = [...SCHEMA_TABLES, "idempotency_key"].toReversed();

  assert.deepEqual(
    statements.slice(0, expected.length),
    expected.map((table) => `drop table if exists "${table}"`),
    "el teardown tira las tablas en el orden inverso al de creacion",
  );

  assert.deepEqual(
    statements.slice(expected.length),
    [
      ...SCHEMA_FUNCTIONS.map((name) => `drop function if exists ${name}()`),
      ...SCHEMA_DOMAINS.map((name) => `drop domain if exists ${name}`),
      `drop table if exists "${SCHEMA_MIGRATION_TABLE}"`,
    ],
    "y despues el resto de lo que crea el esquema, incluido el libro mayor de migraciones",
  );

  for (const table of createdTables()) {
    assert.ok(
      statements.includes(`drop table if exists "${table}"`),
      `${table} se crea y el teardown no la tira`,
    );
  }
});

test("the DDL keeps no psql meta-command", () => {
  for (const file of FILES) {
    assert.doesNotMatch(file.sql, /^\s*\\/m, `${file.name} tiene un meta-comando de psql`);
  }
});

test("a psql meta-command is rejected naming the file and the line", () => {
  withScratchSchema({ "010-bad.sql": "select 1;\n\\set quiet on\n" }, (directory) => {
    assert.throws(
      () => readSchema(directory),
      (error) =>
        error instanceof SchemaError &&
        error.code === "SCHEMA_FILE_INVALID" &&
        error.message.includes("010-bad.sql") &&
        error.message.includes("linea 2"),
      "un archivo con meta-comandos no llegaria al cliente de node-postgres",
    );
  });
});

test("a file whose name is not NNN-topic.sql is rejected", () => {
  withScratchSchema({ "0001-initial-schema.sql": "select 1;\n" }, (directory) => {
    assert.throws(
      () => readSchema(directory),
      (error) =>
        error.code === "SCHEMA_FILE_INVALID" && error.message.includes("0001-initial-schema.sql"),
      "el prefijo de cuatro digitos no es el formato de creacion del esquema",
    );
  });
});

test("a directory with no sql file fails instead of reporting an empty schema", () => {
  const directory = mkdtempSync(join(tmpdir(), "identity-schema-empty-"));

  try {
    mkdirSync(join(directory, "nested"), { recursive: true });

    assert.throws(
      () => readSchema(directory),
      (error) => error.code === "SCHEMA_FILE_INVALID",
      "crear nada mientras se informa exito deja una base que solo parece lista",
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("D35: the tenant boundary is declared with composite keys where it crosses a row", () => {
  const sql = codeOnly();

  const composite = [
    "foreign key (company_id, membership_id) references membership (company_id, id)",
    "foreign key (company_id, role_id) references role (company_id, id)",
    "unique (company_id, id)",
  ];

  for (const fragment of composite) {
    assert.ok(sql.includes(fragment), `falta la clave compuesta: ${fragment}`);
  }

  for (const table of ["membership", "role"]) {
    assert.match(
      sql,
      new RegExp(`${table}_company_id_uk unique \\(company_id, id\\)`),
      `${table} no expone (company_id, id) como destino de las claves compuestas`,
    );
  }

  // Las tablas que cruzan el limite de inquilino cuelgan de `company` por `company_id`.
  for (const file of ["060-role.sql", "090-membership.sql"]) {
    const fileSql = FILES.find((candidate) => candidate.name === file).sql;

    assert.ok(
      fileSql.includes("company_id uuid not null references company (id)"),
      `${file} no declara company_id como clave foranea de company`,
    );
  }
});

test("D35: the uniques that make a duplicate impossible are declared", () => {
  const sql = codeOnly().replaceAll(/\s+/g, " ");
  const uniques = [
    "user_email_normalized_uk unique (email_normalized)",
    "membership_company_user_uk unique (company_id, user_id)",
    "role_company_name_uk unique (company_id, name_normalized)",
    "role_permission_pk primary key (role_id, permission_key)",
    "company_disabled_permission_pk primary key (company_id, permission_key)",
    "membership_role_pk primary key (membership_id, role_id)",
  ];

  for (const unique of uniques) {
    assert.ok(sql.includes(unique), `falta el unico de D35: ${unique}`);
  }
});

test("the indexes the core's queries need are declared", () => {
  const sql = codeOnly().replaceAll(/\s+/g, " ");

  const indexes = [
    "session_token_hash_uk unique (token_hash)",
    "invitation_token_hash_uk unique (token_hash)",
    "identity_challenge_pk primary key (token_hash, purpose)",
    "session_single_live_uk on session (user_id) where revoked_at is null and closed_at is null",
    "invitation_pending_idx on invitation (company_id, expires_at) where status = 'pending'",
    "membership_company_status_idx on membership (company_id, status)",
    "membership_role_role_idx on membership_role (company_id, role_id)",
  ];

  for (const index of indexes) {
    assert.ok(sql.includes(index), `falta el acceso que el core usa: ${index}`);
  }
});

test("S7: the single-live slot is freed by both endings, revocation and close", () => {
  const sql = codeOnly().replaceAll(/\s+/g, " ");

  assert.ok(
    sql.includes("closed_at timestamptz"),
    "una sesion que vencio y se cerro necesita su propia columna: `revoked_at` no puede decir\n" +
      "      las dos cosas (L33)",
  );
  assert.ok(
    sql.includes("session_ending_ck check (revoked_at is null or closed_at is null)"),
    "una fila termina de una sola forma: revocada o cerrada, nunca las dos",
  );
  assert.ok(
    sql.includes(
      "session_single_live_uk on session (user_id) where revoked_at is null and closed_at is null",
    ),
    "el unico parcial de S7 tiene que mirar las dos columnas, no solo la revocacion",
  );
});

test("no identity foreign key cascades anything (D41)", () => {
  const sql = codeOnly();

  assert.doesNotMatch(sql, /on delete cascade/i, "D41 prohibe borrar en cascada la identidad");
  assert.doesNotMatch(sql, /on delete set null/i, "D41 conserva el historial, no lo vacia");
});

test("the settings of D14 are a closed jsonb and not an open column", () => {
  const sql = codeOnly();

  assert.match(sql, /create domain identity_settings as jsonb/, "las settings son un dominio");
  assert.match(sql, /jsonb_typeof\(value\) = 'object'/, "un jsonb abierto es dato sin validar");
  assert.match(sql, /value \? 'schemaVersion'/, "D42 exige schemaVersion en el jsonb");
  assert.match(sql, /octet_length\(value::text\) <= 4096/, "el tope de 4 KB del value object");
});
