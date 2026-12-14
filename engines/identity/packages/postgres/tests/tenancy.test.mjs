import assert from "node:assert/strict";
import { createSchema } from "../dist/index.js";
import { PG_ERROR, expectCode, integrationTest, withDatabase } from "./helpers/database.mjs";

// D35 en el motor de verdad: el aislamiento no lo sostiene el codigo, lo sostiene la base. Cada prueba
// escribe por la misma ruta que va a usar el adaptador y verifica que la base rechace lo que la regla
// prohibe. Una prueba que solo crea filas validas no prueba nada.

const uuid = (value) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;

const COMPANY_A = uuid(1);
const COMPANY_B = uuid(2);
const USER_1 = uuid(10);
const USER_2 = uuid(11);
const MEMBERSHIP_A = uuid(20);
const MEMBERSHIP_B = uuid(21);
const ROLE_A = uuid(30);
const ROLE_B = uuid(31);

function insertCompany(client, id, slug) {
  return client.query(`insert into company (id, name, slug) values ($1, $2, $3)`, [
    id,
    `Company ${slug}`,
    slug,
  ]);
}

function insertUser(client, id, email) {
  return client.query(`insert into "user" (id, email) values ($1, $2)`, [id, email]);
}

function insertMembership(client, { id, company = COMPANY_A, user = USER_1 }) {
  return client.query(`insert into membership (id, company_id, user_id) values ($1, $2, $3)`, [
    id,
    company,
    user,
  ]);
}

function insertRole(client, { id, company = COMPANY_A, name = "Owner" }) {
  return client.query(`insert into role (id, company_id, name) values ($1, $2, $3)`, [
    id,
    company,
    name,
  ]);
}

function insertMembershipRole(client, { company = COMPANY_A, membership, role }) {
  return client.query(
    `insert into membership_role (company_id, membership_id, role_id) values ($1, $2, $3)`,
    [company, membership, role],
  );
}

function insertPermission(client, key) {
  return client.query(`insert into permission (key) values ($1)`, [key]);
}

function insertRolePermission(client, { company = COMPANY_A, role, key }) {
  return client.query(
    `insert into role_permission (company_id, role_id, permission_key) values ($1, $2, $3)`,
    [company, role, key],
  );
}

/** Dos companias con un usuario, una membresia y un rol cada una: el escenario de todas las pruebas. */
async function twoCompanies(client) {
  await insertCompany(client, COMPANY_A, "alpha");
  await insertCompany(client, COMPANY_B, "beta");
  await insertUser(client, USER_1, "ana@example.com");
  await insertUser(client, USER_2, "luis@example.com");
  await insertMembership(client, { id: MEMBERSHIP_A, company: COMPANY_A, user: USER_1 });
  await insertMembership(client, { id: MEMBERSHIP_B, company: COMPANY_B, user: USER_2 });
  await insertRole(client, { id: ROLE_A, company: COMPANY_A, name: "Accountant" });
  await insertRole(client, { id: ROLE_B, company: COMPANY_B, name: "Accountant" });
}

async function seeded(work) {
  return withDatabase(async (client) => {
    await createSchema(client);
    await twoCompanies(client);
    return work(client);
  });
}

integrationTest("a membership of company A cannot hold a role of company B", async () => {
  await seeded(async (client) => {
    await expectCode(
      insertMembershipRole(client, { company: COMPANY_A, membership: MEMBERSHIP_A, role: ROLE_B }),
      PG_ERROR.FOREIGN_KEY_VIOLATION,
      "la clave foranea (company_id, role_id) rechaza un rol de otra compania",
    );

    await expectCode(
      insertMembershipRole(client, { company: COMPANY_B, membership: MEMBERSHIP_A, role: ROLE_B }),
      PG_ERROR.FOREIGN_KEY_VIOLATION,
      "y (company_id, membership_id) rechaza una membresia de otra compania",
    );

    await insertMembershipRole(client, {
      company: COMPANY_A,
      membership: MEMBERSHIP_A,
      role: ROLE_A,
    });

    const rows = await client.query(
      `select company_id, membership_id, role_id from membership_role`,
    );
    assert.deepEqual(
      rows.rows.map((row) => `${row.company_id}:${row.membership_id}:${row.role_id}`),
      [`${COMPANY_A}:${MEMBERSHIP_A}:${ROLE_A}`],
      "el par de la misma compania si entra, y solo el",
    );
  });
});

integrationTest(
  "a duplicate membership of the same user in the same company is rejected",
  async () => {
    await seeded(async (client) => {
      await expectCode(
        insertMembership(client, { id: uuid(22), company: COMPANY_A, user: USER_1 }),
        PG_ERROR.UNIQUE_VIOLATION,
        "membership(company_id, user_id) es unico",
      );

      await insertMembership(client, { id: uuid(23), company: COMPANY_B, user: USER_1 });

      const memberships = await client.query(
        `select company_id from membership where user_id = $1 order by company_id`,
        [USER_1],
      );
      assert.equal(
        memberships.rows.length,
        2,
        "S2: el mismo usuario en dos companias si puede estar",
      );
    });
  },
);

integrationTest("two users cannot share a normalized email", async () => {
  await seeded(async (client) => {
    await expectCode(
      insertUser(client, uuid(12), "ana@example.com"),
      PG_ERROR.UNIQUE_VIOLATION,
      "user(email_normalized) es unico",
    );

    await expectCode(
      insertUser(client, uuid(13), "Ana@Example.com"),
      PG_ERROR.CHECK_VIOLATION,
      "un correo sin normalizar no entra: el unico solo sirve si la forma es una sola",
    );

    await expectCode(
      insertUser(client, uuid(14), "ana@example..com"),
      PG_ERROR.CHECK_VIOLATION,
      "una direccion que ningun servidor toma no ocupa la clave unica",
    );

    await insertUser(client, uuid(15), "ana@example.org");

    const users = await client.query(`select count(*)::int as total from "user"`);
    assert.equal(users.rows[0].total, 3, "dos usuarios nuevos y los dos del escenario");
  });
});

integrationTest("two roles of the same company cannot share a normalized name", async () => {
  await seeded(async (client) => {
    await expectCode(
      insertRole(client, { id: uuid(32), company: COMPANY_A, name: "accountant" }),
      PG_ERROR.UNIQUE_VIOLATION,
      "role(company_id, name_normalized) no distingue mayusculas",
    );

    await insertRole(client, { id: uuid(33), company: COMPANY_B, name: "auditor" });
    await insertRole(client, { id: uuid(34), company: COMPANY_A, name: "auditor" });
    await insertRole(client, { id: uuid(35), company: COMPANY_A, name: "Viewer" });
  });
});

integrationTest("a role cannot receive permissions written under another company", async () => {
  await seeded(async (client) => {
    await insertPermission(client, "ledger.entry.post");
    await insertPermission(client, "ledger.report.read");

    await expectCode(
      insertRolePermission(client, {
        company: COMPANY_B,
        role: ROLE_A,
        key: "ledger.entry.post",
      }),
      PG_ERROR.FOREIGN_KEY_VIOLATION,
      "la clave compuesta (company_id, role_id) cierra la escritura cruzada",
    );

    await insertRolePermission(client, {
      company: COMPANY_A,
      role: ROLE_A,
      key: "ledger.entry.post",
    });

    await expectCode(
      insertRolePermission(client, { company: COMPANY_A, role: ROLE_A, key: "ledger.entry.post" }),
      PG_ERROR.UNIQUE_VIOLATION,
      "role_permission(role_id, permission_key) es unico",
    );

    await client.query(
      `insert into company_disabled_permission (company_id, permission_key) values ($1, $2)`,
      [COMPANY_A, "ledger.report.read"],
    );
    await expectCode(
      client.query(
        `insert into company_disabled_permission (company_id, permission_key) values ($1, $2)`,
        [COMPANY_A, "ledger.report.read"],
      ),
      PG_ERROR.UNIQUE_VIOLATION,
      "company_disabled_permission(company_id, permission_key) es unico",
    );
  });
});

integrationTest("a user has at most one live session and one credential", async () => {
  await seeded(async (client) => {
    const session = (id, { revoked = null } = {}) =>
      client.query(
        `insert into session
           (id, user_id, company_id, token_hash, issued_at, expires_at, absolute_expires_at, revoked_at)
         values ($1, $2, $3, $4, now(), now() + interval '12 hours', now() + interval '7 days', $5)`,
        [id, USER_1, COMPANY_A, `hash-de-${id}`, revoked],
      );

    await session(uuid(40));
    await expectCode(
      session(uuid(41)),
      PG_ERROR.UNIQUE_VIOLATION,
      "S7: dos sesiones vivas del mismo usuario no conviven",
    );

    await client.query(`update session set revoked_at = now() where id = $1`, [uuid(40)]);
    await session(uuid(41));

    await client.query(
      `insert into credential (user_id, password_hash) values ($1, 'scrypt$hash')`,
      [USER_1],
    );
    await expectCode(
      client.query(`insert into credential (user_id, password_hash) values ($1, 'scrypt$otro')`, [
        USER_1,
      ]),
      PG_ERROR.UNIQUE_VIOLATION,
      "una credencial por usuario",
    );
  });
});

integrationTest("an identity challenge is one row per token and purpose", async () => {
  await seeded(async (client) => {
    const challenge = (purpose) =>
      client.query(
        `insert into identity_challenge (user_id, token_hash, purpose, expires_at)
         values ($1, 'hash-compartido', $2, now() + interval '1 hour')`,
        [USER_1, purpose],
      );

    await challenge("verify_email");
    await expectCode(
      challenge("verify_email"),
      PG_ERROR.UNIQUE_VIOLATION,
      "el mismo token no se emite dos veces para el mismo proposito",
    );
    await challenge("reset_password");

    await expectCode(
      client.query(
        `insert into identity_challenge (user_id, token_hash, purpose, expires_at)
         values ($1, 'hash-invalido', 'verify_phone', now() + interval '1 hour')`,
        [USER_1],
      ),
      PG_ERROR.CHECK_VIOLATION,
      "el proposito es una union cerrada",
    );
  });
});

integrationTest("the accesses the core uses have an index", async () => {
  await seeded(async (client) => {
    const indexes = await client.query(
      `select tablename, indexdef from pg_indexes where schemaname = 'public'`,
    );
    const defs = indexes.rows.map((row) => `${row.tablename}: ${row.indexdef}`);

    const expected = [
      ["session", "(token_hash)"],
      ["invitation", "(token_hash)"],
      ["identity_challenge", "(token_hash, purpose)"],
      ["membership", "(company_id, user_id)"],
      ["user", "(email_normalized)"],
      ["invitation", "(company_id, expires_at)"],
      ["membership", "(company_id, status)"],
      ["membership_role", "(company_id, role_id)"],
    ];

    for (const [table, columns] of expected) {
      assert.ok(
        defs.some((def) => def.startsWith(`${table}:`) && def.includes(columns)),
        `falta el indice ${table}${columns}`,
      );
    }
  });
});

integrationTest("nothing in the identity schema deletes in cascade", async () => {
  await seeded(async (client) => {
    const cascades = await client.query(
      `select conrelid::regclass::text as source, confdeltype
       from pg_constraint
       where contype = 'f' and connamespace = 'public'::regnamespace and confdeltype <> 'a'`,
    );

    assert.deepEqual(
      cascades.rows,
      [],
      "D41: borrar un usuario o una compania que opero tiene que fallar, no arrastrar historia",
    );

    await expectCode(
      client.query(`delete from "user" where id = $1`, [USER_1]),
      PG_ERROR.FOREIGN_KEY_VIOLATION,
      "el usuario con membresia no se borra",
    );
    await expectCode(
      client.query(`delete from company where id = $1`, [COMPANY_A]),
      PG_ERROR.FOREIGN_KEY_VIOLATION,
      "la compania con historia no se borra",
    );
  });
});

integrationTest("the settings column only accepts closed, versioned jsonb", async () => {
  await seeded(async (client) => {
    const settings = (value) =>
      client.query(`update company set settings = $2::jsonb where id = $1`, [COMPANY_A, value]);

    await settings(JSON.stringify({ schemaVersion: 1, theme: "dark" }));

    await expectCode(
      settings(JSON.stringify({ theme: "dark" })),
      PG_ERROR.CHECK_VIOLATION,
      "D42: un jsonb sin schemaVersion no se puede migrar despues",
    );
    await expectCode(
      settings(JSON.stringify({ schemaVersion: 0 })),
      PG_ERROR.CHECK_VIOLATION,
      "la version minima es uno",
    );
    await expectCode(
      settings(JSON.stringify({ schemaVersion: 1, padding: "x".repeat(5000) })),
      PG_ERROR.CHECK_VIOLATION,
      "el tope de 4 KB del value object",
    );
    await expectCode(
      settings(JSON.stringify(["no", "es", "un", "objeto"])),
      PG_ERROR.CHECK_VIOLATION,
      "las settings son un objeto",
    );
  });
});
