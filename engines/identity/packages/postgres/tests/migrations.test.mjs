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
import {
  PG_ERROR,
  connectionStringFor,
  expectCode,
  integrationTest,
  withDatabase,
} from "./helpers/database.mjs";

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
  assert.equal(
    SCHEMA_MIGRATIONS.length,
    9,
    "baseline, session ending, auditoria, sesiones concurrentes, idempotencia, invitacion unica, indices, mantenimiento y desafio vivo unico",
  );

  assert.deepEqual(
    SCHEMA_MIGRATIONS.map((migration) => migration.version),
    [1, 2, 3, 4, 5, 6, 7, 8, 9],
    "las versiones van en orden y sin huecos",
  );
  assert.deepEqual(
    SCHEMA_MIGRATIONS.map((migration) => migration.name),
    [
      "baseline",
      "session-ending",
      "audit-context",
      "concurrent-sessions",
      "idempotency-key",
      "invitation-pending-email",
      "query-indexes",
      "maintenance-indexes",
      "challenge-single-live",
    ],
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
  assert.doesNotMatch(
    SCHEMA_MIGRATIONS[0].sql,
    /device_label|drop index session_single_live_uk/,
    "el baseline v1 sigue intacto y no trae el delta de sesiones concurrentes",
  );
  assert.match(
    SCHEMA_MIGRATIONS[3].sql,
    /drop index session_single_live_uk/,
    "la version 4 reemplaza el indice unico parcial",
  );
  assert.match(
    SCHEMA_MIGRATIONS[3].sql,
    /create index session_live_idx on session \(user_id\)/,
    "la version 4 crea el indice parcial no unico",
  );
  assert.match(
    SCHEMA_MIGRATIONS[3].sql,
    /add column device_label text/,
    "la version 4 agrega la etiqueta opcional de dispositivo",
  );
  assert.match(
    SCHEMA_MIGRATIONS[4].sql,
    /create table idempotency_key/,
    "la version 5 crea la tabla de idempotencia",
  );
  assert.match(
    SCHEMA_MIGRATIONS[4].sql,
    /unique \(operation, company_id, actor_id, key_hash\)/,
    "la version 5 declara el alcance unico de la clave",
  );
  assert.match(
    SCHEMA_MIGRATIONS[4].sql,
    /create index idempotency_key_expires_idx on idempotency_key \(expires_at\)/,
    "la version 5 deja el indice de limpieza por vencimiento",
  );
  assert.match(
    SCHEMA_MIGRATIONS[5].sql,
    /create unique index invitation_pending_email_uk\s+on invitation \(company_id, email_normalized\)/,
    "la version 6 declara una sola invitacion pendiente por compania y correo",
  );
  assert.match(
    SCHEMA_MIGRATIONS[5].sql,
    /where status = 'pending'/,
    "el indice de la version 6 es parcial sobre las pendientes",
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

integrationTest("a fresh migrate records every version and a rerun applies nothing", async () => {
  await withDatabase(async (client) => {
    const applied = await migrateSchema(client);

    assert.deepEqual(
      [...applied],
      [1, 2, 3, 4, 5, 6, 7, 8, 9],
      "la base vacia aplica el baseline y los cinco deltas",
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
      [...SCHEMA_TABLES, "idempotency_key", "schema_migration"].toSorted(),
      "el esquema llega al estado de hoy y agrega la idempotencia y el libro mayor",
    );

    const sessionColumns = await client.query(
      `select column_name as name from information_schema.columns
       where table_schema = 'public' and table_name = 'session'`,
    );
    assert.ok(
      sessionColumns.rows.some((row) => row.name === "closed_at"),
      "la version 2 dejo la columna closed_at",
    );
    assert.ok(
      sessionColumns.rows.some((row) => row.name === "device_label"),
      "la version 4 dejo la columna device_label",
    );

    const sessionIndexes = await client.query(
      `select indexname, indexdef from pg_indexes
        where schemaname = 'public' and tablename = 'session'
          and indexname in ('session_single_live_uk', 'session_live_idx')`,
    );
    const byName = Object.fromEntries(
      sessionIndexes.rows.map((row) => [row.indexname, row.indexdef]),
    );

    assert.equal(byName.session_single_live_uk, undefined, "el indice unico parcial ya no existe");
    assert.match(byName.session_live_idx, /create index session_live_idx on public\.session/i);
    assert.doesNotMatch(
      byName.session_live_idx,
      /unique/i,
      "el indice parcial vivo no es unico: la politica del core fija el tope",
    );
    assert.match(byName.session_live_idx, /revoked_at is null/i);
    assert.match(byName.session_live_idx, /closed_at is null/i);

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
        [[], [1, 2, 3, 4, 5, 6, 7, 8, 9]],
        "una conexion aplica las ocho versiones y la otra espera al lock y no aplica nada",
      );
    } finally {
      await second.end();
    }

    assert.deepEqual(
      (await ledger(client)).map((row) => row.version),
      [1, 2, 3, 4, 5, 6, 7, 8, 9],
      "el libro mayor tiene una sola fila por version",
    );
  });
});

integrationTest(
  "upgrading a baseline with data applies versions 2 to 7 and preserves the rows",
  async () => {
    await withDatabase(async (client) => {
      await client.query(SCHEMA_MIGRATIONS[0].sql);
      await seedBaselineRows(client);

      const applied = await migrateSchema(client);

      assert.deepEqual(
        [...applied],
        [1, 2, 3, 4, 5, 6, 7, 8, 9],
        "adopta el baseline y aplica los seis deltas pendientes",
      );
      assert.deepEqual(
        (await ledger(client)).map((row) => row.version),
        [1, 2, 3, 4, 5, 6, 7, 8, 9],
        "quedan registradas las ocho versiones",
      );

      const company = await client.query(`select id, name, slug from company where id = $1`, [
        COMPANY,
      ]);
      assert.deepEqual(company.rows, [{ id: COMPANY, name: "Baseline Co", slug: "baseline" }]);

      const session = await client.query(
        `select id, user_id, company_id, closed_at, device_label from session where id = $1`,
        [SESSION],
      );
      assert.deepEqual(session.rows, [
        {
          id: SESSION,
          user_id: USER,
          company_id: COMPANY,
          closed_at: null,
          device_label: null,
        },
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
  "a legacy schema without ledger is adopted by recording the baseline and applying pending versions",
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
        [1, 2, 3, 4, 5, 6, 7, 8, 9],
        "el esquema legado completo se registra como adoptado y recibe los deltas pendientes",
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
      [1, 2, 3, 4, 5, 6, 7, 8, 9],
      "migrateSchema adopta 1 y 2 y aplica los deltas de auditoria, sesiones, idempotencia, invitacion, indices y mantenimiento",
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
      [1, 2, 3, 4, 5, 6, 7, 8, 9],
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

      assert.deepEqual([...applied], [1, 2, 3, 4, 5, 6, 7, 8, 9]);
      assert.equal(pool.idleCount, 1, "la conexion volvio al pool");
      assert.equal(pool.totalCount, 1, "no abrio una conexion por sentencia");
    } finally {
      await pool.end();
    }
  });
});

integrationTest(
  "migrating from versions 1 and 2 preserves audit rows and adds the pending deltas",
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
        [1, 2, 3, 4, 5, 6, 7, 8, 9],
        "adopta 1 y 2 y aplica los deltas pendientes hasta la version 8",
      );
      assert.deepEqual(
        (await ledger(client)).map((row) => row.version),
        [1, 2, 3, 4, 5, 6, 7, 8, 9],
        "las ocho versiones quedan registradas en el libro mayor",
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

integrationTest(
  "migrating from version 3 adopts it and applies versions 4 to 7 without losing sessions",
  async () => {
    await withDatabase(async (client) => {
      await client.query(SCHEMA_MIGRATIONS[0].sql);
      await client.query(SCHEMA_MIGRATIONS[1].sql);
      await client.query(SCHEMA_MIGRATIONS[2].sql);
      await seedBaselineRows(client);

      const applied = await migrateSchema(client);

      assert.deepEqual(
        [...applied],
        [1, 2, 3, 4, 5, 6, 7, 8, 9],
        "adopta 1, 2 y 3 y aplica las versiones 4 a 8 pendientes",
      );
      assert.deepEqual(
        (await ledger(client)).map((row) => row.version),
        [1, 2, 3, 4, 5, 6, 7, 8, 9],
      );

      const session = await client.query(`select id, device_label from session where id = $1`, [
        SESSION,
      ]);

      assert.deepEqual(session.rows, [{ id: SESSION, device_label: null }]);

      const indexes = await client.query(
        `select indexname, indexdef from pg_indexes
          where schemaname = 'public' and tablename = 'session'
            and indexname in ('session_single_live_uk', 'session_live_idx')`,
      );
      const byName = Object.fromEntries(indexes.rows.map((row) => [row.indexname, row.indexdef]));

      assert.equal(byName.session_single_live_uk, undefined);
      assert.match(byName.session_live_idx, /revoked_at is null/i);
      assert.match(byName.session_live_idx, /closed_at is null/i);
      assert.doesNotMatch(byName.session_live_idx, /unique/i);

      await client.query(
        `insert into session
           (id, user_id, company_id, token_hash, issued_at, expires_at, absolute_expires_at)
         values ('00000000-0000-4000-8000-000000000031', $1, $2, $3,
                 now(), now() + interval '1 hour', now() + interval '1 day')`,
        [USER, COMPANY, "sha256:" + "b".repeat(64)],
      );

      const live = await client.query(
        `select count(*)::int as total from session
          where user_id = $1 and revoked_at is null and closed_at is null`,
        [USER],
      );

      assert.equal(live.rows[0].total, 2, "varias sesiones vivas del mismo usuario conviven");
    });
  },
);

integrationTest(
  "migrating from version 4 applies versions 5 to 7 and creates the idempotency table",
  async () => {
    await withDatabase(async (client) => {
      await client.query(SCHEMA_MIGRATIONS[0].sql);
      await client.query(SCHEMA_MIGRATIONS[1].sql);
      await client.query(SCHEMA_MIGRATIONS[2].sql);
      await client.query(SCHEMA_MIGRATIONS[3].sql);
      await seedBaselineRows(client);

      const applied = await migrateSchema(client);

      assert.deepEqual(
        [...applied],
        [1, 2, 3, 4, 5, 6, 7, 8, 9],
        "adopta 1 a 4 y aplica las versiones 5 a 8 pendientes",
      );
      assert.deepEqual(
        (await ledger(client)).map((row) => row.version),
        [1, 2, 3, 4, 5, 6, 7, 8, 9],
      );

      const columns = await client.query(
        `select column_name as name from information_schema.columns
          where table_schema = 'public' and table_name = 'idempotency_key'`,
      );
      const names = columns.rows.map((row) => row.name);

      for (const column of [
        "operation",
        "company_id",
        "actor_id",
        "key_hash",
        "request_hash",
        "result",
        "created_at",
        "expires_at",
      ]) {
        assert.ok(names.includes(column), `la tabla de idempotencia tiene ${column}`);
      }

      assert.equal(
        (await client.query(`select count(*)::int as total from company`)).rows[0].total,
        1,
        "la migracion conserva los datos",
      );
    });
  },
);

integrationTest(
  "migrating from version 5 applies versions 6 to 8 and keeps one pending invitation per email",
  async () => {
    await withDatabase(async (client) => {
      for (const migration of SCHEMA_MIGRATIONS.slice(0, 5)) {
        await client.query(migration.sql);
      }

      await client.query(
        `insert into company (id, name, slug) values ($1, 'Legacy Co', 'legacy')`,
        [COMPANY],
      );

      const insertInvitation = (id, tokenHash, status, expiresAt, createdAt) =>
        client.query(
          `insert into invitation (id, company_id, email, token_hash, status, expires_at, created_at)
           values ($1, $2, 'dup@example.com', $3, $4, $5, $6)`,
          [id, COMPANY, tokenHash, status, expiresAt, createdAt],
        );

      const expiredId = "00000000-0000-4000-8000-000000000101";
      const olderId = "00000000-0000-4000-8000-000000000102";
      const newerId = "00000000-0000-4000-8000-000000000103";

      await insertInvitation(
        expiredId,
        "sha256:" + "1".repeat(64),
        "pending",
        "2026-01-01T00:00:00Z",
        "2025-12-01T00:00:00Z",
      );
      await insertInvitation(
        olderId,
        "sha256:" + "2".repeat(64),
        "pending",
        "2027-01-01T00:00:00Z",
        "2026-01-01T00:00:00Z",
      );
      await insertInvitation(
        newerId,
        "sha256:" + "3".repeat(64),
        "pending",
        "2027-01-01T00:00:00Z",
        "2026-01-02T00:00:00Z",
      );

      const applied = await migrateSchema(client);

      assert.deepEqual([...applied], [1, 2, 3, 4, 5, 6, 7, 8, 9]);

      const { rows } = await client.query(
        `select id, status, revoked_at from invitation order by created_at`,
      );

      assert.deepEqual(
        rows.map((row) => [row.id, row.status]),
        [
          [expiredId, "expired"],
          [olderId, "revoked"],
          [newerId, "pending"],
        ],
      );
      assert.ok(rows[1].revoked_at instanceof Date, "el duplicado desplazado registra revoked_at");

      await expectCode(
        client.query(
          `insert into invitation (id, company_id, email, token_hash, status, expires_at)
           values ('00000000-0000-4000-8000-000000000104', $1, 'dup@example.com', $2, 'pending', '2027-02-01T00:00:00Z')`,
          [COMPANY, "sha256:" + "4".repeat(64)],
        ),
        PG_ERROR.UNIQUE_VIOLATION,
        "despues de la migracion solo puede quedar una pendiente por compania y correo",
      );
    });
  },
);
