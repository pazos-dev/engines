import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pool } from "pg";
import { SCHEMA_TABLES, createSchema, dropSchema, readSchema } from "../dist/index.js";
import { connectionStringFor, integrationTest, withDatabase } from "./helpers/database.mjs";

// El contrato vivo del esquema: se crea sobre una base descartable y se mira lo que quedo. Lo que es
// texto del archivo lo prueba `schema-files.test.mjs`; aca se prueba el motor de verdad.

async function created(work) {
  return withDatabase(async (client, name) => {
    await createSchema(client);
    return work(client, name);
  });
}

async function tableNames(client) {
  const tables = await client.query(
    `select table_name as name from information_schema.tables
     where table_schema = 'public' and table_type = 'BASE TABLE'
     order by table_name`,
  );

  return tables.rows.map((row) => row.name);
}

integrationTest("creates the schema in order and the thirteen tables exist", async () => {
  await withDatabase(async (client) => {
    const files = readSchema();

    assert.equal(files.length, 15, "el esquema se crea con quince archivos");
    assert.deepEqual(
      files.map((file) => file.name),
      [...files.map((file) => file.name)].toSorted(),
      "los archivos se leen en orden lexico, que es el orden de aplicacion",
    );
    assert.ok(
      files.every((file) => Object.keys(file).toSorted().join(",") === "name,sql"),
      "un archivo de creacion solo tiene nombre y SQL: sin checksum ni version",
    );

    const applied = await createSchema(client);

    assert.deepEqual(
      [...applied],
      files.map((file) => file.name),
      "se aplican todos los archivos en orden",
    );
    assert.deepEqual(
      await tableNames(client),
      [...SCHEMA_TABLES].toSorted(),
      "las trece tablas del esquema, y ninguna otra",
    );
  });
});

integrationTest("a second run on the same database is rejected and names a table", async () => {
  await created(async (client) => {
    await assert.rejects(
      () => createSchema(client),
      (error) => {
        assert.equal(error.code, "SCHEMA_ALREADY_PRESENT", "el codigo dice que el esquema ya esta");
        assert.ok(
          SCHEMA_TABLES.some((table) => error.message.includes(table)),
          `el mensaje nombra la primera tabla encontrada: ${error.message}`,
        );
        return true;
      },
      "crear el esquema sobre uno existente no puede pasar en silencio",
    );
  });
});

integrationTest("the teardown empties the database and a rebuild starts clean", async () => {
  await created(async (client) => {
    const dropped = await dropSchema(client);

    assert.deepEqual(
      [...dropped],
      [...SCHEMA_TABLES, "idempotency_key"].toReversed(),
      "el teardown devuelve las tablas tiradas en orden inverso",
    );
    assert.deepEqual(await tableNames(client), [], "no queda ninguna tabla");

    const leftovers = await client.query(
      `select count(*)::int as total from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'identity_touch_updated_at'`,
    );
    assert.equal(leftovers.rows[0].total, 0, "la funcion del trigger tambien se va");

    const rebuilt = await createSchema(client);

    assert.deepEqual(
      [...rebuilt],
      readSchema().map((file) => file.name),
      "despues del teardown el esquema se puede volver a crear",
    );
    assert.equal((await tableNames(client)).length, 13, "y queda completo otra vez");
  });
});

integrationTest("the teardown of a clean database is a no-op", async () => {
  await withDatabase(async (client) => {
    await dropSchema(client);

    assert.deepEqual(await tableNames(client), [], "la base sigue vacia");
  });
});

integrationTest("createSchema with a Pool takes its own connection and returns it", async () => {
  await withDatabase(async (_client, name) => {
    const pool = new Pool({ connectionString: connectionStringFor(name), max: 2 });

    try {
      const applied = await createSchema(pool);

      assert.ok(applied.length > 0, "creo el esquema");
      assert.equal(pool.idleCount, 1, "la conexion volvio al pool");
      assert.equal(pool.totalCount, 1, "no abrio una conexion por sentencia");
    } finally {
      await pool.end();
    }
  });
});

integrationTest("createSchema returns the connection to the Pool even when it fails", async () => {
  await created(async (_client, name) => {
    const pool = new Pool({ connectionString: connectionStringFor(name), max: 2 });

    try {
      await assert.rejects(
        () => createSchema(pool),
        (error) => error.code === "SCHEMA_ALREADY_PRESENT",
      );
      assert.equal(pool.idleCount, 1, "una corrida fallida no filtra la conexion");
    } finally {
      await pool.end();
    }
  });
});

integrationTest("dropSchema with a Pool takes its own connection and returns it", async () => {
  await created(async (_client, name) => {
    const pool = new Pool({ connectionString: connectionStringFor(name), max: 2 });

    try {
      await dropSchema(pool);
      assert.equal(pool.idleCount, 1, "la conexion volvio al pool");
      assert.equal(pool.totalCount, 1, "no abrio una conexion por sentencia");
    } finally {
      await pool.end();
    }
  });
});

integrationTest("an invalid file name is rejected before touching the database", async () => {
  const directory = mkdtempSync(join(tmpdir(), "identity-schema-"));

  try {
    writeFileSync(join(directory, "0001-initial-schema.sql"), "select 1;\n", "utf8");

    await withDatabase(async (client) => {
      await assert.rejects(
        () => createSchema(client, { directory }),
        (error) => error.code === "SCHEMA_FILE_INVALID",
        "el runner no aplica medio esquema cuando un archivo no es valido",
      );
      assert.deepEqual(await tableNames(client), [], "la base quedo vacia tras el rechazo");
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

integrationTest("a meta-command is rejected before touching the database", async () => {
  const directory = mkdtempSync(join(tmpdir(), "identity-schema-"));

  try {
    writeFileSync(join(directory, "010-bad.sql"), "select 1;\n\\ir otra.sql\n", "utf8");

    await withDatabase(async (client) => {
      await assert.rejects(
        () => createSchema(client, { directory }),
        (error) => error.code === "SCHEMA_FILE_INVALID" && error.message.includes("010-bad.sql"),
        "un meta-comando de psql no llega al cliente de node-postgres",
      );
      assert.deepEqual(await tableNames(client), [], "y no se aplico nada");
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
