import test from "node:test";
import assert from "node:assert/strict";
import { CompanyScope, IdempotencyError, createWarrantyEngine } from "@pazos-dev/warranty-core";
import { InMemoryWarrantyPolicyStore } from "../../core/dist/internal.js";
import { PostgresWarrantyPolicyStore } from "../dist/index.js";
import { withDatabase } from "./support/database.mjs";
import {
  policyReference,
  quantityDeliveryEnvelope,
} from "../../core/tests/support/billing-warranty-fixtures.mjs";

// Purga TTL de claves de idempotencia: el host es dueno del job de retencion y no existe en
// Warranty. Estos tests borran claves vencidas por SQL (simulando la purga del host) y verifican
// que las restricciones durables de negocio (grants_source_fact_key, inbox, slices/activaciones)
// siguen evitando grants y eventos duplicados.

function createIds(prefix = "id") {
  let next = 0;
  return {
    newId() {
      next += 1;
      return `${prefix}-${next}`;
    },
  };
}

function fixedClock(iso = "2026-05-01T10:00:00.000Z") {
  const instant = new Date(iso);
  return { now: () => new Date(instant.getTime()) };
}

function setupEngine(store, prefix = "pg") {
  return createWarrantyEngine({
    store,
    clock: fixedClock(),
    idGenerator: createIds(prefix),
  });
}

function policyInput(overrides = {}) {
  return {
    name: "Standard 1 month",
    description: "Cobertura base",
    direction: "issued",
    startsOn: "manual",
    term: { length: 1, unit: "month" },
    coverage: {
      description: "Falla mecanica cubierta",
      inclusions: ["Repuesto"],
      exclusions: ["Golpe"],
    },
    replacementPolicy: "remaining",
    ...overrides,
  };
}

function snapshotRef(policyId, tracking = "quantity") {
  return { source: "policy", policyId, policyVersion: 1, tracking };
}

function quantitySubject(quantity = "1", sellableId = "prod-1") {
  return { kind: "quantity", sellableId, quantity, physicalReferences: [] };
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

async function pgCounts(admin, companyId) {
  const result = await admin.query(
    `select
       (select count(*)::int from warranty.grants where company_id = $1) as grants,
       (select count(*)::int from warranty.inbox_message where company_id = $1) as inbox,
       (select count(*)::int from warranty.outbox_message where company_id = $1) as outbox,
       (select count(*)::int from warranty.outbox_message
         where company_id = $1 and topic = 'warranty.grant-registered') as registered,
       (select count(*)::int from warranty.outbox_message
         where company_id = $1 and topic = 'warranty.grant-activated') as activated,
       (select count(*)::int from warranty.idempotency_keys where company_id = $1) as idempotency,
       (select count(*)::int from warranty.grant_invoice_slices where company_id = $1) as slices,
       (select count(*)::int from warranty.grant_activations where company_id = $1) as activations`,
    [companyId],
  );
  return result.rows[0];
}

async function listIdempotencyKeys(app, companyId) {
  return withCompany(app, companyId, async (client) => {
    const { rows } = await client.query(
      `select operation, key, status, expires_at
         from warranty.idempotency_keys
        where company_id = $1
        order by operation, key`,
      [companyId],
    );
    return rows;
  });
}

async function purgeExpiredKeys(app, companyId) {
  return withCompany(app, companyId, async (client) => {
    const expired = await client.query(
      `update warranty.idempotency_keys
          set expires_at = now() - interval '1 hour'
        where company_id = $1 and status = 'completed'`,
      [companyId],
    );
    const deleted = await client.query(
      `delete from warranty.idempotency_keys
        where company_id = $1 and expires_at < now()`,
      [companyId],
    );
    const remaining = await client.query(
      `select count(*)::int as count from warranty.idempotency_keys where company_id = $1`,
      [companyId],
    );
    return {
      expiredRows: expired.rowCount,
      deletedRows: deleted.rowCount,
      remaining: remaining.rows[0].count,
    };
  });
}

test("TTL idempotency purge PostgreSQL: durable source fact, inbox and invoice slices prevent duplicate grants and events", async () => {
  await withDatabase(async (admin, app) => {
    const company = "ttl-pg-billing";
    const scope = new CompanyScope(company, "ttl-pg-actor");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const engine = setupEngine(store, "ttl-billing");

    await engine.policies.createPolicy(
      policyInput({
        id: "ttl-policy-invoice",
        startsOn: "invoice",
        term: { length: 1, unit: "month" },
      }),
    );
    await engine.policies.createPolicySnapshot({
      policyId: "ttl-policy-invoice",
      tracking: "quantity",
    });

    const envelope = quantityDeliveryEnvelope(
      {
        deliveryId: "ttl-del-1",
        sourceDocumentId: "ttl-sale-1",
        sourceLineId: "l1",
        quantity: "1",
        occurredAt: "2026-04-01T10:00:00.000Z",
        warrantyPolicy: policyReference("quantity", {
          policyId: "ttl-policy-invoice",
          policyVersion: 1,
          tracking: "quantity",
        }),
      },
      { companyId: company, messageId: "ttl-message-1" },
    );
    const consumed = await engine.facts.consumeBillingFact(envelope);
    assert.equal(consumed.outcome, "grant");
    const grantId = consumed.grantId;
    assert.deepEqual(await pgCounts(admin, company), {
      grants: 1,
      inbox: 1,
      outbox: 1,
      registered: 1,
      activated: 0,
      idempotency: 0,
      slices: 0,
      activations: 0,
    });

    const invoiceInput = {
      grantId,
      factId: "ttl-invoice-1",
      sourceDocumentId: "ttl-sale-1",
      sourceLineId: "l1",
      occurredAt: "2026-04-05T12:00:00.000Z",
      slice: { kind: "quantity", sellableId: "prod-1", quantity: "1" },
    };
    const coverage = await engine.grants.activateFromInvoiceFact({
      ...invoiceInput,
      idempotencyKey: "ttl-invoice-key-1",
    });
    assert.equal(coverage.status, "active");
    assert.deepEqual(await pgCounts(admin, company), {
      grants: 1,
      inbox: 1,
      outbox: 2,
      registered: 1,
      activated: 1,
      idempotency: 2,
      slices: 1,
      activations: 1,
    });

    const keysBefore = await listIdempotencyKeys(app, company);
    assert.equal(keysBefore.length, 2);
    assert.ok(
      keysBefore.every((row) => new Date(row.expires_at).getTime() > Date.now()),
      "idempotency keys should start with a future expires_at",
    );
    const purged = await purgeExpiredKeys(app, company);
    assert.equal(purged.expiredRows, 2);
    assert.equal(purged.deletedRows, 2);
    assert.equal(purged.remaining, 0);

    // Mismo sobre de inbox: replay durable aunque la clave idempotente ya no exista.
    const replay = await engine.facts.consumeBillingFact(envelope);
    assert.deepEqual(replay, consumed);
    assert.deepEqual(await pgCounts(admin, company), {
      grants: 1,
      inbox: 1,
      outbox: 2,
      registered: 1,
      activated: 1,
      idempotency: 0,
      slices: 1,
      activations: 1,
    });

    // Mismo hecho comercial con otro messageId: grants_source_fact_key impide segundo grant/evento.
    const sameFactNewMessage = quantityDeliveryEnvelope(
      {
        deliveryId: "ttl-del-1",
        sourceDocumentId: "ttl-sale-1",
        sourceLineId: "l1",
        quantity: "1",
        occurredAt: "2026-04-01T10:00:00.000Z",
        warrantyPolicy: policyReference("quantity", {
          policyId: "ttl-policy-invoice",
          policyVersion: 1,
          tracking: "quantity",
        }),
      },
      { companyId: company, messageId: "ttl-message-1b" },
    );
    const duplicate = await engine.facts.consumeBillingFact(sameFactNewMessage);
    assert.equal(duplicate.grantId, grantId);
    assert.deepEqual(await pgCounts(admin, company), {
      grants: 1,
      inbox: 2,
      outbox: 2,
      registered: 1,
      activated: 1,
      idempotency: 0,
      slices: 1,
      activations: 1,
    });

    // Mismo hecho de origen con payload distinto: rechazo tipado y sin efectos nuevos.
    const conflictEnvelope = quantityDeliveryEnvelope(
      {
        deliveryId: "ttl-del-1",
        sourceDocumentId: "ttl-sale-1",
        sourceLineId: "l1",
        quantity: "2",
        occurredAt: "2026-04-01T10:00:00.000Z",
        warrantyPolicy: policyReference("quantity", {
          policyId: "ttl-policy-invoice",
          policyVersion: 1,
          tracking: "quantity",
        }),
      },
      { companyId: company, messageId: "ttl-message-conflict" },
    );
    await assert.rejects(
      engine.facts.consumeBillingFact(conflictEnvelope),
      (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
    );
    assert.deepEqual(await pgCounts(admin, company), {
      grants: 1,
      inbox: 2,
      outbox: 2,
      registered: 1,
      activated: 1,
      idempotency: 0,
      slices: 1,
      activations: 1,
    });

    // Mismo hecho de factura con nueva clave: el slice durable evita segunda activacion/evento.
    const replayedCoverage = await engine.grants.activateFromInvoiceFact({
      ...invoiceInput,
      idempotencyKey: "ttl-invoice-key-2",
    });
    assert.equal(replayedCoverage.grantId, grantId);
    assert.equal(replayedCoverage.status, coverage.status);
    assert.deepEqual(await pgCounts(admin, company), {
      grants: 1,
      inbox: 2,
      outbox: 2,
      registered: 1,
      activated: 1,
      idempotency: 1,
      slices: 1,
      activations: 1,
    });

    // Un hecho distinto sigue funcionando despues de la purga.
    const otherEnvelope = quantityDeliveryEnvelope(
      {
        deliveryId: "ttl-del-2",
        sourceDocumentId: "ttl-sale-2",
        sourceLineId: "l2",
        quantity: "1",
        occurredAt: "2026-04-02T10:00:00.000Z",
        warrantyPolicy: policyReference("quantity", {
          policyId: "ttl-policy-invoice",
          policyVersion: 1,
          tracking: "quantity",
        }),
      },
      { companyId: company, messageId: "ttl-message-2" },
    );
    const other = await engine.facts.consumeBillingFact(otherEnvelope);
    assert.equal(other.outcome, "grant");
    assert.notEqual(other.grantId, grantId);
    assert.deepEqual(await pgCounts(admin, company), {
      grants: 2,
      inbox: 3,
      outbox: 3,
      registered: 2,
      activated: 1,
      idempotency: 1,
      slices: 1,
      activations: 1,
    });
  });
});

test("TTL idempotency purge PostgreSQL: expired command key falls back to durable source fact and still rejects conflicts", async () => {
  await withDatabase(async (admin, app) => {
    const company = "ttl-pg-manual";
    const scope = new CompanyScope(company, "ttl-pg-manual-actor");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const engine = setupEngine(store, "ttl-manual");
    const sourceFact = {
      producer: "billing",
      factKind: "product-delivery",
      factId: "ttl-manual-fact-1",
      sourceDocumentId: "ttl-manual-doc-1",
      sourceLineId: "l1",
    };

    await engine.policies.createPolicy(
      policyInput({ id: "ttl-policy-manual", startsOn: "manual" }),
    );
    await engine.policies.createPolicySnapshot({
      policyId: "ttl-policy-manual",
      tracking: "quantity",
    });

    const baseInput = {
      direction: "issued",
      subject: quantitySubject("2"),
      counterpartyId: "counterparty-1",
      snapshot: snapshotRef("ttl-policy-manual"),
      actorId: "actor-grant",
      reason: "TTL manual source fact",
      sourceFact,
      recordedAt: "2026-04-01T00:00:00.000Z",
      startsAt: "2026-04-01T00:00:00.000Z",
    };
    const first = await engine.grants.registerManualGrant({
      ...baseInput,
      idempotencyKey: "ttl-manual-key-1",
    });
    assert.deepEqual(await pgCounts(admin, company), {
      grants: 1,
      inbox: 0,
      outbox: 1,
      registered: 1,
      activated: 0,
      idempotency: 1,
      slices: 0,
      activations: 0,
    });

    const keysBefore = await listIdempotencyKeys(app, company);
    assert.equal(keysBefore.length, 1);
    assert.equal(keysBefore[0].operation, "register-manual-grant");
    assert.equal(keysBefore[0].key, "ttl-manual-key-1");
    assert.ok(new Date(keysBefore[0].expires_at).getTime() > Date.now());
    const purged = await purgeExpiredKeys(app, company);
    assert.equal(purged.deletedRows, 1);
    assert.equal(purged.remaining, 0);

    // Nuevo id generado y nueva clave: la identidad durable sourceFact devuelve el grant existente.
    const replay = await engine.grants.registerManualGrant({
      ...baseInput,
      idempotencyKey: "ttl-manual-key-2",
    });
    assert.equal(replay.id, first.id);
    assert.deepEqual(await pgCounts(admin, company), {
      grants: 1,
      inbox: 0,
      outbox: 1,
      registered: 1,
      activated: 0,
      idempotency: 1,
      slices: 0,
      activations: 0,
    });

    // Mismo sourceFact con cantidad distinta: conflicto tipado, rollback de la nueva clave.
    await assert.rejects(
      engine.grants.registerManualGrant({
        ...baseInput,
        subject: quantitySubject("3"),
        idempotencyKey: "ttl-manual-key-conflict",
      }),
      (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
    );
    assert.deepEqual(await pgCounts(admin, company), {
      grants: 1,
      inbox: 0,
      outbox: 1,
      registered: 1,
      activated: 0,
      idempotency: 1,
      slices: 0,
      activations: 0,
    });

    const other = await engine.grants.registerManualGrant({
      ...baseInput,
      sourceFact: { ...sourceFact, factId: "ttl-manual-fact-2", sourceLineId: "l2" },
      idempotencyKey: "ttl-manual-key-3",
    });
    assert.notEqual(other.id, first.id);
    assert.deepEqual(await pgCounts(admin, company), {
      grants: 2,
      inbox: 0,
      outbox: 2,
      registered: 2,
      activated: 0,
      idempotency: 2,
      slices: 0,
      activations: 0,
    });
  });
});

test("TTL idempotency memory parity: durable source fact replay with a new key does not duplicate grants or outbox", async () => {
  // El adaptador en memoria no tiene tabla de claves con expires_at ni purge SQL; se verifica la
  // paridad de la identidad durable por hecho de origen cuando la clave anterior ya no participa.
  const scope = new CompanyScope("ttl-memory", "ttl-memory-actor");
  const store = new InMemoryWarrantyPolicyStore(scope);
  const engine = setupEngine(store, "ttl-memory");
  const sourceFact = {
    producer: "billing",
    factKind: "product-delivery",
    factId: "ttl-memory-fact-1",
    sourceDocumentId: "ttl-memory-doc-1",
    sourceLineId: "l1",
  };
  await engine.policies.createPolicy(policyInput({ id: "ttl-policy-memory", startsOn: "manual" }));
  await engine.policies.createPolicySnapshot({
    policyId: "ttl-policy-memory",
    tracking: "quantity",
  });
  const baseInput = {
    direction: "issued",
    subject: quantitySubject("2"),
    counterpartyId: "counterparty-1",
    snapshot: snapshotRef("ttl-policy-memory"),
    actorId: "actor-grant",
    reason: "TTL memory source fact",
    sourceFact,
    recordedAt: "2026-04-01T00:00:00.000Z",
    startsAt: "2026-04-01T00:00:00.000Z",
  };
  const first = await engine.grants.registerManualGrant({
    ...baseInput,
    idempotencyKey: "ttl-memory-key-1",
  });
  const replay = await engine.grants.registerManualGrant({
    ...baseInput,
    idempotencyKey: "ttl-memory-key-2",
  });
  assert.equal(replay.id, first.id);
  assert.equal((await engine.grants.listGrants({ page: { limit: 10 } })).items.length, 1);
  assert.equal(store.outbox.listMessages().length, 1);
  await assert.rejects(
    engine.grants.registerManualGrant({
      ...baseInput,
      subject: quantitySubject("3"),
      idempotencyKey: "ttl-memory-key-conflict",
    }),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
  );
  assert.equal((await engine.grants.listGrants({ page: { limit: 10 } })).items.length, 1);
  assert.equal(store.outbox.listMessages().length, 1);
  const other = await engine.grants.registerManualGrant({
    ...baseInput,
    sourceFact: { ...sourceFact, factId: "ttl-memory-fact-2", sourceLineId: "l2" },
    idempotencyKey: "ttl-memory-key-3",
  });
  assert.notEqual(other.id, first.id);
  assert.equal((await engine.grants.listGrants({ page: { limit: 10 } })).items.length, 2);
  assert.equal(store.outbox.listMessages().length, 2);
});
