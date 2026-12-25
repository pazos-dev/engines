import test from "node:test";
import assert from "node:assert/strict";
import { adminUrl, appUrl, poolFor, prepareSchema } from "./support/database.mjs";

const GRANT_INSERT = `insert into warranty.grants
  (company_id, id, direction, subject_kind, sellable_id, unit_id, quantity, counterparty_id,
   snapshot, origin, starts_on, recorded_at, producer, fact_kind, fact_id, source_document_id,
   source_line_id, source_unit_id)
  values ($1, $2, $3, $4, $5, $6, $7, 'counterparty-1', '{}'::jsonb, $8, 'manual', now(),
          $9, $10, $11, $12, $13, $14)`;

const EVIDENCE_INSERT = `insert into warranty.grant_evidence
  (company_id, grant_id, document_id, kind, description, added_at, actor_id)
  values ($1, $2, $3, $4, $5, now(), $6)`;

async function withSchema(run) {
  const admin = poolFor(adminUrl);
  const app = poolFor(appUrl());
  try {
    await prepareSchema(admin);
    await run(admin, app);
  } finally {
    await app.end();
    await admin.end();
  }
}

async function withCompany(app, companyId, work) {
  const client = await app.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.company_id', $1, true)", [companyId]);
    const result = await work(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function expectSqlError(client, sql, values, check) {
  await client.query("savepoint expected_error");
  try {
    await assert.rejects(client.query(sql, values), check);
  } finally {
    await client.query("rollback to savepoint expected_error");
  }
}

function grantValues(overrides = {}) {
  return [
    overrides.company ?? "company-a",
    overrides.id ?? "grant-1",
    overrides.direction ?? "issued",
    overrides.kind ?? "quantity",
    overrides.sellable ?? "sellable-1",
    overrides.unitId ?? null,
    overrides.quantity ?? "2.50",
    overrides.origin ?? "manual",
    overrides.producer ?? null,
    overrides.factKind ?? null,
    overrides.factId ?? null,
    overrides.sourceDocumentId ?? null,
    overrides.sourceLineId ?? null,
    overrides.sourceUnitId ?? null,
  ];
}

test("grant constraints: composite keys, unit independence and durable source fact uniqueness", async () => {
  await withSchema(async (_admin, app) => {
    await withCompany(app, "company-a", async (client) => {
      await client.query(
        GRANT_INSERT,
        grantValues({
          id: "unit-issued",
          kind: "unit",
          unitId: "unit-1",
          quantity: "1",
        }),
      );
      await client.query(
        GRANT_INSERT,
        grantValues({
          id: "unit-received",
          direction: "received",
          kind: "unit",
          unitId: "unit-1",
          quantity: "1",
        }),
      );
      await expectSqlError(client, GRANT_INSERT, grantValues({ id: "unit-issued" }), (error) => {
        assert.equal(error.code, "23505");
        assert.equal(error.constraint, "grants_pkey");
        return true;
      });

      // La misma unidad puede tener issued y received; repetir id en otra direccion tambien choca.
      await expectSqlError(
        client,
        GRANT_INSERT,
        grantValues({
          id: "unit-issued",
          direction: "received",
          kind: "unit",
          unitId: "unit-1",
          quantity: "1",
        }),
        (error) => {
          assert.equal(error.code, "23505");
          assert.equal(error.constraint, "grants_pkey");
          return true;
        },
      );

      // Unidad con cantidad distinta de uno rechazada por check.
      await expectSqlError(
        client,
        GRANT_INSERT,
        grantValues({ id: "bad-unit", kind: "unit", unitId: "unit-1", quantity: "2" }),
        (error) => {
          assert.equal(error.code, "23514");
          assert.equal(error.constraint, "grants_subject_shape_check");
          return true;
        },
      );
      // Cantidad no exacta positiva rechazada por check.
      await expectSqlError(
        client,
        GRANT_INSERT,
        grantValues({ id: "bad-quantity", quantity: "0.00" }),
        (error) => {
          assert.equal(error.code, "23514");
          assert.equal(error.constraint, "grants_quantity_check");
          return true;
        },
      );

      // Hecho de origen durable: mismo productor/clase/hecho/linea/ausencia de unidad colisiona.
      const sourceBase = {
        producer: "billing",
        factKind: "product-delivery",
        factId: "fact-1",
        sourceDocumentId: "doc-1",
      };
      await client.query(
        GRANT_INSERT,
        grantValues({ id: "source-1", ...sourceBase, sourceLineId: "line-1" }),
      );
      await expectSqlError(
        client,
        GRANT_INSERT,
        grantValues({
          id: "source-2",
          direction: "received",
          ...sourceBase,
          sourceLineId: "line-1",
        }),
        (error) => {
          assert.equal(error.code, "23505");
          assert.equal(error.constraint, "grants_source_fact_key");
          return true;
        },
      );
      // Entregas parciales: distinta linea es otro hecho.
      await client.query(
        GRANT_INSERT,
        grantValues({ id: "source-3", ...sourceBase, sourceLineId: "line-2" }),
      );
      // Mismo documento con otro hecho es otro grant (la clave no se deriva del documento solo).
      await client.query(
        GRANT_INSERT,
        grantValues({
          id: "source-4",
          ...sourceBase,
          factId: "fact-2",
          sourceLineId: "line-1",
        }),
      );
      // Unidad: mismo hecho/linea en dos unidades son hechos distintos.
      await client.query(
        GRANT_INSERT,
        grantValues({
          id: "source-unit-1",
          kind: "unit",
          unitId: "unit-1",
          quantity: "1",
          ...sourceBase,
          sourceLineId: "line-u",
          sourceUnitId: "unit-1",
        }),
      );
      await client.query(
        GRANT_INSERT,
        grantValues({
          id: "source-unit-2",
          kind: "unit",
          unitId: "unit-2",
          quantity: "1",
          ...sourceBase,
          sourceLineId: "line-u",
          sourceUnitId: "unit-2",
        }),
      );
      // source_unit_id debe coincidir con la unidad del sujeto.
      await expectSqlError(
        client,
        GRANT_INSERT,
        grantValues({
          id: "source-unit-bad",
          kind: "unit",
          unitId: "unit-3",
          quantity: "1",
          ...sourceBase,
          sourceLineId: "line-u",
          sourceUnitId: "unit-1",
        }),
        (error) => {
          assert.equal(error.code, "23514");
          assert.equal(error.constraint, "grants_source_unit_check");
          return true;
        },
      );
    });

    await withCompany(app, "company-b", async (client) => {
      // Mismo id y hecho de origen permitidos en otra empresa.
      await client.query(
        GRANT_INSERT,
        grantValues({
          company: "company-b",
          id: "unit-issued",
          kind: "unit",
          unitId: "unit-1",
          quantity: "1",
        }),
      );
      await client.query(
        GRANT_INSERT,
        grantValues({
          company: "company-b",
          id: "source-1",
          producer: "billing",
          factKind: "product-delivery",
          factId: "fact-1",
          sourceDocumentId: "doc-1",
          sourceLineId: "line-1",
        }),
      );
    });
  });
});

test("grant constraints: evidence history, cross-company FKs, idempotency and immutability", async () => {
  await withSchema(async (_admin, app) => {
    await withCompany(app, "company-a", async (client) => {
      await client.query(GRANT_INSERT, grantValues({ id: "grant-a" }));
      await client.query(EVIDENCE_INSERT, [
        "company-a",
        "grant-a",
        "doc-1",
        "purchase-proof",
        "Factura",
        "actor-1",
      ]);
      await expectSqlError(
        client,
        EVIDENCE_INSERT,
        ["company-a", "grant-a", "doc-1", "photo", null, "actor-2"],
        (error) => {
          assert.equal(error.code, "23505");
          assert.equal(error.constraint, "grant_evidence_pkey");
          return true;
        },
      );
      await expectSqlError(
        client,
        EVIDENCE_INSERT,
        ["company-a", "missing-grant", "doc-9", "photo", null, "actor-2"],
        (error) => {
          assert.equal(error.code, "23503");
          assert.equal(error.constraint, "grant_evidence_grant_fk");
          return true;
        },
      );

      // Evidencia: campos de referencia inmutables, retiro unico y con justificacion completa.
      await expectSqlError(
        client,
        "update warranty.grant_evidence set document_id = 'doc-x' where grant_id = 'grant-a'",
        [],
        (error) => {
          assert.equal(error.code, "55000");
          assert.match(error.message, /immutable/);
          return true;
        },
      );
      await expectSqlError(
        client,
        `update warranty.grant_evidence
            set removed_at = now(), removed_actor_id = 'actor-1'
          where grant_id = 'grant-a' and document_id = 'doc-1'`,
        [],
        (error) => {
          assert.equal(error.code, "23514");
          assert.equal(error.constraint, "grant_evidence_removal_check");
          return true;
        },
      );
      await client.query(
        `update warranty.grant_evidence
            set removed_at = now(), removed_actor_id = 'actor-1', removal_reason = 'Error de carga'
          where grant_id = 'grant-a' and document_id = 'doc-1'`,
      );
      await expectSqlError(
        client,
        `update warranty.grant_evidence
            set removal_reason = 'Otro motivo'
          where grant_id = 'grant-a' and document_id = 'doc-1'`,
        [],
        (error) => {
          assert.equal(error.code, "55000");
          assert.match(error.message, /final/);
          return true;
        },
      );
      await expectSqlError(
        client,
        "delete from warranty.grant_evidence where grant_id = 'grant-a'",
        [],
        (error) => {
          assert.equal(error.code, "55000");
          assert.match(error.message, /cannot be deleted/);
          return true;
        },
      );

      // Grants inmutables: snapshot e identidad no cambian y no se borran.
      await expectSqlError(
        client,
        "update warranty.grants set snapshot = '{\"changed\":true}'::jsonb where id = 'grant-a'",
        [],
        (error) => {
          assert.equal(error.code, "55000");
          assert.match(error.message, /immutable/);
          return true;
        },
      );
      await expectSqlError(
        client,
        "update warranty.grants set direction = 'received' where id = 'grant-a'",
        [],
        (error) => {
          assert.equal(error.code, "55000");
          assert.match(error.message, /immutable/);
          return true;
        },
      );
      for (const assignment of [
        "occurred_at = now()",
        "starts_at = now()",
        "ends_at = now()",
        "historical_state = 'annulled'",
        "historical_fact_verified = true",
      ]) {
        await expectSqlError(
          client,
          `update warranty.grants set ${assignment} where id = 'grant-a'`,
          [],
          (error) => {
            assert.equal(error.code, "55000");
            assert.match(error.message, /immutable/);
            return true;
          },
          assignment,
        );
      }
      await expectSqlError(
        client,
        "delete from warranty.grants where id = 'grant-a'",
        [],
        (error) => {
          assert.equal(error.code, "55000");
          assert.match(error.message, /immutable/);
          return true;
        },
      );

      // Idempotencia: PK compuesta por empresa/ambito/operacion/clave.
      await client.query(
        `insert into warranty.idempotency_keys
           (company_id, scope, operation, key, request_fingerprint, status, operation_id)
         values ('company-a', 'company-a', 'manual', 'key-1', 'fp-1', 'completed',
                 gen_random_uuid())`,
      );
      await expectSqlError(
        client,
        `insert into warranty.idempotency_keys
           (company_id, scope, operation, key, request_fingerprint, status, operation_id)
         values ('company-a', 'company-a', 'manual', 'key-1', 'fp-2', 'completed',
                 gen_random_uuid())`,
        [],
        (error) => {
          assert.equal(error.code, "23505");
          assert.equal(error.constraint, "idempotency_keys_pkey");
          return true;
        },
      );
    });

    await withCompany(app, "company-b", async (client) => {
      await client.query(GRANT_INSERT, grantValues({ company: "company-b", id: "grant-b" }));
      // Misma clave idempotente en otra empresa no colisiona.
      await client.query(
        `insert into warranty.idempotency_keys
           (company_id, scope, operation, key, request_fingerprint, status, operation_id)
         values ('company-b', 'company-b', 'manual', 'key-1', 'fp-1', 'completed',
                 gen_random_uuid())`,
      );
    });

    await withCompany(app, "company-a", async (client) => {
      // FK compuesta: evidencia de A no puede referenciar un grant que solo existe en B.
      await expectSqlError(
        client,
        EVIDENCE_INSERT,
        ["company-a", "grant-b", "doc-cross", "photo", null, "actor-1"],
        (error) => {
          assert.equal(error.code, "23503");
          assert.equal(error.constraint, "grant_evidence_grant_fk");
          return true;
        },
      );
      // Escritura con company_id ajeno rechazada por RLS WITH CHECK.
      await expectSqlError(
        client,
        EVIDENCE_INSERT,
        ["company-b", "grant-b", "doc-forged", "photo", null, "actor-1"],
        (error) => {
          assert.equal(error.code, "42501");
          return true;
        },
      );
    });
  });
});
