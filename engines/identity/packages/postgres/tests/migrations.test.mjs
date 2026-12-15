import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { Pool, Client } from "pg";

import {
  SCHEMA_MIGRATIONS,
  SCHEMA_TABLES,
  SchemaMigrationError,
  createSchema,
  migrateSchema,
  readSchema,
} from "../dist/index.js";
import { connectionStringFor, integrationTest, withDatabase } from "./helpers/database.mjs";

// Las migraciones versionadas de S14/A10: el libro mayor, el lock de ejecucion, la actualizacion con
// datos y el rechazo de estados que no se pueden reconocer. Todo contra PostgreSQL real porque el
// advisory lock y las transacciones por migracion son garantias del motor.

const COMPANY = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-000000000010";
const MEMBERSHIP = "00000000-0000-4000-8000-000000000020";
const SESSION = "00000000-0000-4000-8000-000000000030";

function ledger(client) {
  return client
    .query("select version, name, checksum, applied_at from schema_migration order by version")
    .then((result) => result.rows);
}

async function seedBaselineRows(client) {
  await client.query(
    `insert into company (id, name, slug) values ($1, 'Baseline Co', 'baseline')`,
    [COMPANY],
  );
  await client.query(`insert into "user" (id, email) values ($1, 'baseline@example.com')`, [USER]);
  await client.query(`insert into membership (id, company_id, user_id) values ($1, $2, $3)`, [
    MEMBERSHIP,
    COMPANY,
    USER,
  ]);
  await client.query(
    `insert into session
       (id, user_id, company_id, token_hash, issued_at, expires_at, absolute_expires_at)
     values ($1, $2, $3, $4, now(), now() + interval '1 hour', now() + interval '1 day')`,
    [SESSION, USER, COMPANY, "sha256:" + "a".repeat(64)],
  );
}

test("SCHEMA_MIGRATIONS is an ordered checksummed forward list from the schema files", () => {
  assert.equal(SCHEMA_MIGRATIONS.length, 3, "baseline, session ending y contexto de auditoria");

  assert.deepEqual(
    SCHEMA_MIGRATIONS.map((migration) => migration.version),
    [1, 2, 3],
    "las versiones van en orden y sin huecos",
  );
  assert.deepEqual(
    SCHEMA_MIGRATIONS.map((migration) => migration.name),
    ["baseline", "session-ending", "audit-context"],
    "cada version tiene un nombre estable",
  );

  for (const migration of SCHEMA_MIGRATIONS) {
    assert.ok(migration.sql.trim().length > 0, `la version ${migration.version} tiene SQL`);
    assert.equal(
      migration.checksum,
      createHash("sha256").update(migration.sql).digest("hex"),
      `el checksum de la version ${migration.version} es el sha-256 de su SQL`,
    );
  }

  assert.doesNotMatch(
    SCHEMA_MIGRATIONS[0].sql,
    /alter table session add column closed_at/,
    "el baseline es el esquema anterior a 135-session-ending.sql",
  );
  assert.match(
    SCHEMA_MIGRATIONS[1].sql,
    /alter table session add column closed_at/,
    "la version 2 es el delta real de 135-session-ending.sql",
  );
  assert.match(
    SCHEMA_MIGRATIONS[2].sql,
    /alter table security_audit/,
    "la version 3 agrega resultado y correlacion a la auditoria",
  );
  assert.deepEqual(
    readSchema().map((file) => file.name),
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
    "los archivos del esquema siguen siendo la fuente de verdad",
  );
});

integrationTest("a fresh migrate records both versions and a rerun applies nothing", async () => {
  await withDatabase(async (client) => {
    const applied = await migrateSchema(client);

    assert.deepEqual(
      [...applied],
      [1, 2, 3],
      "la base vacia aplica el baseline, su delta y el contexto de auditoria",
    );

    const columns = await client.query(
      `select column_name, data_type, is_nullable, column_default
       from information_schema.columns
       where table_schema = 'public' and table_name = 'schema_migration'
       order by ordinal_position`,
    );
    assert.deepEqual(
      columns.rows.map((column) => [
        column.column_name,
        column.data_type,
        column.is_nullable,
        column.column_default,
      ]),
      [
        ["version", "integer", "NO", null],
        ["name", "text", "NO", null],
        ["checksum", "text", "NO", null],
        ["applied_at", "timestamp with time zone", "NO", "now()"],
      ],
      "la tabla del libro mayor tiene la forma publicada",
    );

    const primaryKey = await client.query(
      `select a.attname as name
       from pg_index i
       join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
       where i.indrelid = 'schema_migration'::regclass and i.indisprimary`,
    );
    assert.deepEqual(
      primaryKey.rows.map((row) => row.name),
      ["version"],
      "la version es la clave primaria",
    );

    const rows = await ledger(client);
    assert.deepEqual(
      rows.map((row) => [row.version, row.name, row.checksum]),
      SCHEMA_MIGRATIONS.map((migration) => [migration.version, migration.name, migration.checksum]),
      "cada version registrada guarda su nombre y su checksum",
    );
    assert.ok(
      rows.every((row) => row.applied_at instanceof Date),
      "cada aplicacion queda fechada",
    );

    const tables = await client.query(
      `select table_name as name from information_schema.tables
       where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`,
    );
    assert.deepEqual(
      tables.rows.map((row) => row.name),
      [...SCHEMA_TABLES, "schema_migration"].toSorted(),
      "el esquema llega al estado de hoy y agrega solo el libro mayor",
    );

    const sessionColumns = await client.query(
      `select column_name as name from information_schema.columns
       where table_schema = 'public' and table_name = 'session'`,
    );
    assert.ok(
      sessionColumns.rows.some((row) => row.name === "closed_at"),
      "la version 2 dejo la columna closed_at",
    );

    const auditColumns = await client.query(
      `select column_name as name from information_schema.columns
       where table_schema = 'public' and table_name = 'security_audit'`,
    );
    const auditColumnNames = auditColumns.rows.map((row) => row.name);
    assert.ok(auditColumnNames.includes("result"));
    assert.ok(auditColumnNames.includes("correlation_id"));

    const firstAppliedAt = rows.map((row) => row.applied_at.toISOString());
    const rerun = await migrateSchema(client);

    assert.deepEqual([...rerun], [], "una segunda corrida no aplica nada");
    assert.deepEqual(
      (await ledger(client)).map((row) => row.applied_at.toISOString()),
      firstAppliedAt,
      "el libro mayor no se reescribe",
    );
  });
});

integrationTest("concurrent migrateSchema calls apply each version exactly once", async () => {
  await withDatabase(async (client, name) => {
    const second = new Client({ connectionString: connectionStringFor(name) });
    await second.connect();

    try {
      const results = await Promise.all([migrateSchema(client), migrateSchema(second)]);
      const applied = results.map((result) => [...result]).toSorted((a, b) => a.length - b.length);

      assert.deepEqual(
        applied,
        [[], [1, 2, 3]],
        "una conexion aplica las tres versiones y la otra espera al lock y no aplica nada",
      );
    } finally {
      await second.end();
    }

    assert.deepEqual(
      (await ledger(client)).map((row) => row.version),
      [1, 2, 3],
      "el libro mayor tiene una sola fila por version",
    );
  });
});

integrationTest(
  "upgrading a baseline with data applies versions 2 and 3 and preserves the rows",
  async () => {
    await withDatabase(async (client) => {
      await client.query(SCHEMA_MIGRATIONS[0].sql);
      await seedBaselineRows(client);

      const applied = await migrateSchema(client);

      assert.deepEqual(
        [...applied],
        [1, 2, 3],
        "adopta el baseline y aplica los dos deltas pendientes",
      );
      assert.deepEqual(
        (await ledger(client)).map((row) => row.version),
        [1, 2, 3],
        "quedan registradas las tres versiones",
      );

      const company = await client.query(`select id, name, slug from company where id = $1`, [
        COMPANY,
      ]);
      assert.deepEqual(company.rows, [{ id: COMPANY, name: "Baseline Co", slug: "baseline" }]);

      const session = await client.query(
        `select id, user_id, company_id, closed_at from session where id = $1`,
        [SESSION],
      );
      assert.deepEqual(session.rows, [
        { id: SESSION, user_id: USER, company_id: COMPANY, closed_at: null },
      ]);

      const membership = await client.query(`select id from membership where id = $1`, [
        MEMBERSHIP,
      ]);
      assert.equal(membership.rowCount, 1, "la membresia sembrada sigue ahi");

      const endingConstraint = await client.query(
        `select conname from pg_constraint
       where conrelid = 'session'::regclass and conname = 'session_ending_ck'`,
      );
      assert.equal(endingConstraint.rowCount, 1, "el delta agrego la restriccion de final");
    });
  },
);

integrationTest(
  "a legacy schema without ledger is adopted by recording both versions",
  async () => {
    await withDatabase(async (client) => {
      // Lo que dejaba el createSchema anterior: todos los archivos aplicados y ningun libro mayor.
      for (const file of readSchema()) {
        await client.query(file.sql);
      }

      await client.query(
        `insert into company (id, name, slug) values ($1, 'Legacy Co', 'legacy')`,
        [COMPANY],
      );

      const applied = await migrateSchema(client);

      assert.deepEqual(
        [...applied],
        [1, 2, 3],
        "el esquema legado completo se registra como adoptado y recibe el delta de auditoria",
      );
      assert.deepEqual(
        (await ledger(client)).map((row) => [row.version, row.checksum]),
        SCHEMA_MIGRATIONS.map((migration) => [migration.version, migration.checksum]),
        "las versiones adoptadas guardan su checksum",
      );
      assert.equal(
        (await client.query(`select count(*)::int as total from company`)).rows[0].total,
        1,
        "adoptar no toca los datos",
      );
      assert.deepEqual(
        [...(await migrateSchema(client))],
        [],
        "despues de adoptar no queda pendiente",
      );
    });
  },
);

integrationTest("createSchema followed by migrateSchema is a no-op", async () => {
  await withDatabase(async (client) => {
    await createSchema(client);

    const existing = await client.query(`select to_regclass('schema_migration') as name`);
    assert.equal(existing.rows[0].name, null, "createSchema conserva su contrato sin libro mayor");

    const adopted = await migrateSchema(client);

    assert.deepEqual(
      [...adopted],
      [1, 2, 3],
      "migrateSchema adopta 1 y 2 y aplica el delta de auditoria pendiente",
    );
    assert.deepEqual([...(await migrateSchema(client))], [], "y la segunda corrida no hace nada");

    await createSchema(client).then(
      () => assert.fail("createSchema debe seguir rechazando un esquema existente"),
      (error) => assert.equal(error.code, "SCHEMA_ALREADY_PRESENT"),
    );
  });
});

integrationTest("a recorded checksum that differs fails with the named drift error", async () => {
  await withDatabase(async (client) => {
    await migrateSchema(client);
    await client.query(`update schema_migration set checksum = repeat('0', 64) where version = 1`);

    await assert.rejects(
      () => migrateSchema(client),
      (error) => {
        assert.ok(error instanceof SchemaMigrationError, "el error es el nombrado de migraciones");
        assert.equal(error.code, "SCHEMA_MIGRATION_CHECKSUM_MISMATCH");
        assert.match(error.message, /version 1/, "el mensaje nombra la version que derivo");
        return true;
      },
      "un checksum distinto no puede pasar como si la migracion siguiera siendo la misma",
    );
    assert.deepEqual(
      (await ledger(client)).map((row) => row.version),
      [1, 2, 3],
      "el rechazo no aplica ni registra nada",
    );
  });
});

integrationTest("a partially present schema fails closed with a named error", async () => {
  await withDatabase(async (client) => {
    await client.query(
      `create table company (
         id uuid primary key,
         name text not null,
         slug text not null unique
       )`,
    );

    await assert.rejects(
      () => migrateSchema(client),
      (error) => {
        assert.ok(error instanceof SchemaMigrationError, "el estado a medias es un error nombrado");
        assert.equal(error.code, "SCHEMA_MIGRATION_STATE_UNKNOWN");
        assert.match(error.message, /company/, "el mensaje nombra lo que si existe");
        return true;
      },
      "crear las migraciones encima de medio esquema no puede adivinar que falta",
    );

    const ledgerTable = await client.query(`select to_regclass('schema_migration') as name`);
    assert.equal(ledgerTable.rows[0].name, null, "el rechazo no crea el libro mayor");
  });
});

integrationTest("an unknown recorded version fails closed with a named error", async () => {
  await withDatabase(async (client) => {
    await migrateSchema(client);
    await client.query(
      `insert into schema_migration (version, name, checksum) values (99, 'future', repeat('f', 64))`,
    );

    await assert.rejects(
      () => migrateSchema(client),
      (error) => {
        assert.ok(error instanceof SchemaMigrationError);
        assert.equal(error.code, "SCHEMA_MIGRATION_STATE_UNKNOWN");
        assert.match(error.message, /99/, "el mensaje nombra la version desconocida");
        return true;
      },
      "una version que este binario no conoce no se ignora en silencio",
    );
  });
});

integrationTest("migrateSchema with a Pool takes its own connection and returns it", async () => {
  await withDatabase(async (_client, name) => {
    const pool = new Pool({ connectionString: connectionStringFor(name), max: 2 });

    try {
      const applied = await migrateSchema(pool);

      assert.deepEqual([...applied], [1, 2, 3]);
      assert.equal(pool.idleCount, 1, "la conexion volvio al pool");
      assert.equal(pool.totalCount, 1, "no abrio una conexion por sentencia");
    } finally {
      await pool.end();
    }
  });
});

integrationTest(
  "migrating to version 3 preserves existing audit rows and adds the new columns",
  async () => {
    await withDatabase(async (client) => {
      await client.query(SCHEMA_MIGRATIONS[0].sql);
      await client.query(SCHEMA_MIGRATIONS[1].sql);
      await client.query(
        `insert into security_audit
           (occurred_at, action, resource_type, resource_id, changes)
         values ('2026-05-01T12:00:00Z', 'member.invited', 'invitation', 'invitation-1',
                 '[{"field":"roleIds","from":"","to":"r-member"}]'::jsonb)`,
      );

      const applied = await migrateSchema(client);

      assert.deepEqual(
        [...applied],
        [1, 2, 3],
        "adopta 1 y 2 y aplica el delta de auditoria pendiente",
      );
      assert.deepEqual(
        (await ledger(client)).map((row) => row.version),
        [1, 2, 3],
        "la version 3 queda registrada en el libro mayor",
      );

      const { rows } = await client.query(
        `select action, resource_id, changes, result, correlation_id
           from security_audit
          order by id`,
      );

      assert.deepEqual(rows, [
        {
          action: "member.invited",
          resource_id: "invitation-1",
          changes: [{ field: "roleIds", from: "", to: "r-member" }],
          result: null,
          correlation_id: null,
        },
      ]);
    });
  },
);
