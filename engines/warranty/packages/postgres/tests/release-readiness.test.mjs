import test from "node:test";
import assert from "node:assert/strict";
import {
  ClaimApplicationError,
  CompanyScope,
  IdempotencyError,
  WarrantyIntegrationError,
  createWarrantyEngine,
} from "@pazos-dev/warranty-core";
import { PostgresWarrantyPolicyStore } from "../dist/index.js";
import { appRole, withDatabase } from "./support/database.mjs";
import {
  completePolicySnapshot,
  customerReturnEnvelope,
  policyReference,
  quantityDeliveryEnvelope,
} from "../../core/tests/support/billing-warranty-fixtures.mjs";

// Limite explicito de release: las claves de idempotencia tienen expiracion SQL pero el purge/job
// TTL sigue siendo del host y no existe en Warranty. La identidad durable post-TTL (source fact/
// inbox/slices) se verifica en ttl-idempotency.test.mjs con purga SQL de claves vencidas y replay
// sin duplicados. La cobertura completa up/down/reapply de 0001-0017 vive en migrations.test.mjs;
// las suites de constraints/RLS/outbox/inbox/replacements cubren el resto del mapa E2E.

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

function snapshotRef(policyId, tracking = "quantity", policyVersion = 1) {
  return { source: "policy", policyId, policyVersion, tracking };
}

function quantitySubject(quantity = "5", sellableId = "sellable-1") {
  return { kind: "quantity", sellableId, quantity, physicalReferences: [] };
}

function unitSubject(unitId = "unit-1", sellableId = "sellable-1") {
  return { kind: "unit", sellableId, unitId, physicalReferences: [] };
}

function line(lineId, kind, quantity, overrides = {}) {
  return { lineId, kind, quantity, ...overrides };
}

function rejection(promise) {
  return promise.then(
    () => ({ name: "resolved", code: null, message: "", instance: null }),
    (error) => ({
      name: error instanceof Error ? error.name : "unknown",
      code: typeof error?.code === "string" ? error.code : null,
      message: error instanceof Error ? error.message : String(error),
      instance: error,
    }),
  );
}

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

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

async function countsForCompany(admin, companyId) {
  const result = await admin.query(
    `select
       (select count(*)::int from warranty.grants where company_id = $1) as grants,
       (select count(*)::int from warranty.inbox_message where company_id = $1) as inbox,
       (select count(*)::int from warranty.outbox_message where company_id = $1) as outbox`,
    [companyId],
  );
  return result.rows[0];
}

test("release readiness PostgreSQL: frozen snapshots, issued/received same unit, mixed 5-unit claim with revision, executions, termination and replacement chain", async () => {
  await withDatabase(async (admin, app) => {
    const company = "release-pg-flow";
    const scope = new CompanyScope(company, "release-pg-actor");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const engine = setupEngine(store);

    await engine.policies.createPolicy(
      policyInput({
        id: "pg-policy-mixed",
        term: { length: 2, unit: "month" },
      }),
    );
    await engine.policies.createPolicySnapshot({
      policyId: "pg-policy-mixed",
      tracking: "quantity",
    });
    await engine.grants.registerManualGrant({
      id: "pg-grant-mixed",
      direction: "issued",
      subject: quantitySubject("5"),
      counterpartyId: "counterparty-1",
      snapshot: snapshotRef("pg-policy-mixed"),
      actorId: "actor-grant",
      reason: "Alta mixta",
      idempotencyKey: "pg-manual-grant-mixed",
      recordedAt: "2026-01-20T00:00:00.000Z",
      startsAt: "2026-02-01T00:00:00.000Z",
    });

    const opened = await engine.claims.openClaim({
      id: "claim-pg-mixed",
      grantId: "pg-grant-mixed",
      counterpartyId: "counterparty-1",
      quantity: "5",
      description: "Reclamo mixto PostgreSQL",
      actorId: "actor-open",
      openedAt: "2026-02-05T10:00:00.000Z",
      idempotencyKey: "pg-open-mixed",
    });
    assert.equal(opened.status, "open");
    await engine.claims.startClaimReview({
      claimId: opened.id,
      expectedVersion: 1,
      actorId: "actor-review",
      at: "2026-02-06T09:00:00.000Z",
      idempotencyKey: "pg-review-mixed",
    });
    await engine.claims.reviseResolution({
      claimId: opened.id,
      expectedVersion: 2,
      actorId: "actor-resolution",
      reason: "Resolucion mixta inicial",
      lines: [
        line("repair", "repair", "1"),
        line("terminate", "refund", "1", { effect: "terminate" }),
        line("preserve", "refund", "1", { effect: "preserve" }),
        line("replacement", "replacement", "1"),
        line("reject", "reject", "1", { description: "Dano por mal uso" }),
      ],
      recordedAt: "2026-02-07T10:00:00.000Z",
      idempotencyKey: "pg-resolution-mixed-1",
    });
    const approved = await engine.claims.approveClaim({
      claimId: opened.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-02-07T11:00:00.000Z",
      idempotencyKey: "pg-approve-mixed",
    });
    assert.equal(approved.status, "approved");
    assert.equal(approved.version, 4);
    const approvedCoverage = await engine.grants.getCoverage({
      grantId: "pg-grant-mixed",
      at: "2026-02-07T12:00:00.000Z",
    });
    assert.deepEqual(approvedCoverage.balance, {
      granted: "5",
      pending: "0",
      reserved: "4",
      transferred: "0",
      terminated: "0",
      available: "1",
    });

    await engine.claims.startExecution({
      claimId: opened.id,
      expectedVersion: 4,
      actorId: "actor-start",
      reason: "Inicio de ejecucion",
      at: "2026-02-08T10:00:00.000Z",
      idempotencyKey: "pg-start-mixed",
    });
    const repair = await engine.claims.confirmExecution({
      claimId: opened.id,
      expectedVersion: 5,
      lineId: "repair",
      quantity: "1",
      occurredAt: "2026-02-09T10:00:00.000Z",
      recordedAt: "2026-02-09T10:05:00.000Z",
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "wo-pg-mixed",
      },
      actorId: "actor-exec",
      executionId: "exec-pg-repair",
      idempotencyKey: "pg-exec-repair-key",
    });
    assert.equal(repair.status, "inExecution");
    assert.equal(repair.version, 6);

    const revised = await engine.claims.reviseResolution({
      claimId: opened.id,
      expectedVersion: 6,
      actorId: "actor-resolution",
      reason: "Ajuste tras ejecucion",
      lines: [
        line("repair", "repair", "1"),
        line("terminate", "refund", "1", { effect: "terminate" }),
        line("preserve", "reject", "1", { description: "Sin cobertura" }),
        line("replacement", "replacement", "1"),
        line("reject", "reject", "1", { description: "Dano por mal uso" }),
      ],
      recordedAt: "2026-02-09T11:00:00.000Z",
      idempotencyKey: "pg-resolution-mixed-2",
    });
    assert.equal(revised.revision, 2);
    assert.equal((await engine.claims.listResolutionRevisions(opened.id)).length, 2);
    assert.equal((await engine.claims.getClaimExecutions(opened.id)).length, 1);
    const afterRevision = await engine.grants.getCoverage({
      grantId: "pg-grant-mixed",
      at: "2026-02-09T11:05:00.000Z",
    });
    assert.equal(afterRevision.balance.reserved, "2");
    assert.equal(afterRevision.balance.available, "3");

    const terminate = await engine.claims.confirmExecution({
      claimId: opened.id,
      expectedVersion: 7,
      lineId: "terminate",
      quantity: "1",
      occurredAt: "2026-02-10T10:00:00.000Z",
      recordedAt: "2026-02-10T10:05:00.000Z",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-pg-mixed",
      },
      actorId: "actor-exec",
      executionId: "exec-pg-terminate",
      idempotencyKey: "pg-exec-terminate-key",
    });
    assert.equal(terminate.status, "inExecution");
    const afterTerminate = await engine.grants.getCoverage({
      grantId: "pg-grant-mixed",
      at: "2026-02-10T10:05:00.000Z",
    });
    assert.deepEqual(afterTerminate.balance, {
      granted: "5",
      pending: "0",
      reserved: "1",
      transferred: "0",
      terminated: "1",
      available: "3",
    });

    const replacement = await engine.claims.confirmReplacement({
      claimId: opened.id,
      expectedVersion: 8,
      lineId: "replacement",
      quantity: "1",
      occurredAt: "2026-02-11T10:00:00.000Z",
      recordedAt: "2026-02-11T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-pg-mixed",
      },
      successorSubject: quantitySubject("1", "sellable-2"),
      successorGrantId: "pg-grant-successor",
      executionId: "exec-pg-replacement",
      transferId: "transfer-pg-1",
      actorId: "actor-exec",
      idempotencyKey: "pg-replace-mixed-key",
    });
    assert.equal(replacement.claim.status, "resolved");
    assert.equal(replacement.claim.version, 9);
    assert.equal(
      replacement.successorGrant.replacementProvenance.previousGrantId,
      "pg-grant-mixed",
    );
    assert.equal(replacement.successorGrant.startsAt, "2026-02-11T10:00:00.000Z");
    assert.equal(replacement.successorGrant.endsAt, "2026-04-01T00:00:00.000Z");
    assert.equal(replacement.sourceBalance.transferred, "1");
    assert.equal(replacement.sourceBalance.terminated, "1");
    assert.equal(replacement.sourceBalance.available, "3");
    assert.equal(
      (
        await engine.grants.getCoverage({
          grantId: "pg-grant-mixed",
          at: "2026-02-11T11:00:00.000Z",
        })
      ).status,
      "active",
    );

    const expectedOutbox = await admin.query(
      `select id, topic, (payload->>'payloadVersion')::int as payload_version
         from warranty.outbox_message
        where company_id = $1
          and id = any($2::text[])
        order by id`,
      [
        company,
        [
          "claim-opened:claim-pg-mixed",
          "claim-resolution-revised:claim-pg-mixed:1",
          "claim-resolution-revised:claim-pg-mixed:2",
          "claim-approved:claim-pg-mixed:4",
          "claim-execution-confirmed:exec-pg-repair",
          "claim-execution-confirmed:exec-pg-terminate",
          "claim-execution-confirmed:exec-pg-replacement",
          "coverage-terminated:exec-pg-terminate",
          "claim-resolved:claim-pg-mixed:9",
          "grant-registered:pg-grant-successor",
          "coverage-transferred:transfer-pg-1",
        ],
      ],
    );
    assert.deepEqual(
      expectedOutbox.rows.map((row) => row.id),
      [
        "claim-approved:claim-pg-mixed:4",
        "claim-execution-confirmed:exec-pg-repair",
        "claim-execution-confirmed:exec-pg-replacement",
        "claim-execution-confirmed:exec-pg-terminate",
        "claim-opened:claim-pg-mixed",
        "claim-resolution-revised:claim-pg-mixed:1",
        "claim-resolution-revised:claim-pg-mixed:2",
        "claim-resolved:claim-pg-mixed:9",
        "coverage-terminated:exec-pg-terminate",
        "coverage-transferred:transfer-pg-1",
        "grant-registered:pg-grant-successor",
      ],
    );
    assert.ok(expectedOutbox.rows.every((row) => row.payload_version === 1));

    const chainClaim = await engine.claims.openClaim({
      id: "claim-pg-chain",
      grantId: "pg-grant-successor",
      counterpartyId: "counterparty-1",
      quantity: "1",
      description: "Segundo reemplazo de cadena",
      actorId: "actor-open",
      openedAt: "2026-02-12T10:00:00.000Z",
      idempotencyKey: "pg-open-chain",
    });
    await engine.claims.startClaimReview({
      claimId: chainClaim.id,
      expectedVersion: 1,
      actorId: "actor-review",
      at: "2026-02-12T11:00:00.000Z",
      idempotencyKey: "pg-review-chain",
    });
    await engine.claims.reviseResolution({
      claimId: chainClaim.id,
      expectedVersion: 2,
      actorId: "actor-resolution",
      reason: "Reemplazo de cadena",
      lines: [line("1", "replacement", "1")],
      recordedAt: "2026-02-12T12:00:00.000Z",
      idempotencyKey: "pg-resolution-chain",
    });
    await engine.claims.approveClaim({
      claimId: chainClaim.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-02-12T13:00:00.000Z",
      idempotencyKey: "pg-approve-chain",
    });
    const chainReplacement = await engine.claims.confirmReplacement({
      claimId: chainClaim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "1",
      occurredAt: "2026-02-15T10:00:00.000Z",
      recordedAt: "2026-02-15T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-pg-chain",
      },
      successorSubject: quantitySubject("1", "sellable-3"),
      successorGrantId: "pg-grant-successor-2",
      executionId: "exec-pg-chain",
      transferId: "transfer-pg-2",
      actorId: "actor-exec",
      idempotencyKey: "pg-replace-chain-key",
    });
    assert.equal(chainReplacement.claim.status, "resolved");
    assert.equal(
      chainReplacement.successorGrant.replacementProvenance.previousGrantId,
      "pg-grant-successor",
    );
    assert.equal(
      (await engine.claims.getReplacementHistory({ grantId: "pg-grant-successor" })).length,
      1,
    );
    assert.equal(
      (await engine.claims.getReplacementHistory({ grantId: "pg-grant-mixed" })).length,
      1,
    );

    // Politica desactivada: snapshot congelado sigue utilizable y no se crean snapshots nuevos.
    await engine.policies.createPolicy(
      policyInput({ id: "pg-policy-frozen", term: { length: 3, unit: "month" } }),
    );
    await engine.policies.createPolicySnapshot({
      policyId: "pg-policy-frozen",
      tracking: "quantity",
    });
    await engine.grants.registerManualGrant({
      id: "pg-grant-frozen-1",
      direction: "issued",
      subject: quantitySubject("1"),
      counterpartyId: "counterparty-1",
      snapshot: snapshotRef("pg-policy-frozen"),
      actorId: "actor-grant",
      reason: "Alta antes de baja",
      idempotencyKey: "pg-manual-frozen-1",
      recordedAt: "2026-01-10T00:00:00.000Z",
      startsAt: "2026-02-01T00:00:00.000Z",
    });
    await engine.policies.deactivatePolicy("pg-policy-frozen");
    assert.equal((await engine.policies.getPolicy("pg-policy-frozen")).active, false);
    await assert.rejects(
      engine.policies.createPolicySnapshot({ policyId: "pg-policy-frozen", tracking: "unit" }),
      (error) => error.name === "PolicyInactiveError",
    );
    await engine.grants.registerManualGrant({
      id: "pg-grant-frozen-2",
      direction: "issued",
      subject: quantitySubject("1"),
      counterpartyId: "counterparty-1",
      snapshot: snapshotRef("pg-policy-frozen"),
      actorId: "actor-grant",
      reason: "Alta con snapshot congelado",
      idempotencyKey: "pg-manual-frozen-2",
      recordedAt: "2026-01-11T00:00:00.000Z",
      startsAt: "2026-02-01T00:00:00.000Z",
    });
    assert.deepEqual((await engine.grants.getGrant("pg-grant-frozen-2")).snapshot.term, {
      length: 3,
      unit: "month",
    });

    // Misma unidad con garantias issued y received independientes.
    await engine.policies.createPolicy(policyInput({ id: "pg-policy-issued-unit" }));
    await engine.policies.createPolicySnapshot({
      policyId: "pg-policy-issued-unit",
      tracking: "unit",
    });
    await engine.policies.createPolicy(
      policyInput({ id: "pg-policy-received-unit", direction: "received" }),
    );
    await engine.policies.createPolicySnapshot({
      policyId: "pg-policy-received-unit",
      tracking: "unit",
    });
    await engine.grants.registerManualGrant({
      id: "pg-grant-unit-issued",
      direction: "issued",
      subject: unitSubject("pg-unit-shared"),
      counterpartyId: "counterparty-1",
      snapshot: snapshotRef("pg-policy-issued-unit", "unit"),
      actorId: "actor-grant",
      reason: "Emitida misma unidad",
      idempotencyKey: "pg-manual-unit-issued",
      recordedAt: "2026-01-12T00:00:00.000Z",
      startsAt: "2026-02-01T00:00:00.000Z",
    });
    await engine.grants.registerManualGrant({
      id: "pg-grant-unit-received",
      direction: "received",
      subject: unitSubject("pg-unit-shared"),
      counterpartyId: "supplier-1",
      snapshot: snapshotRef("pg-policy-received-unit", "unit"),
      actorId: "actor-grant",
      reason: "Recibida misma unidad",
      idempotencyKey: "pg-manual-unit-received",
      recordedAt: "2026-01-12T00:00:00.000Z",
      startsAt: "2026-02-01T00:00:00.000Z",
    });
    const sameUnit = await engine.grants.findGrantsByUnit("pg-unit-shared");
    assert.deepEqual(sameUnit.map((grant) => grant.id).toSorted(), [
      "pg-grant-unit-issued",
      "pg-grant-unit-received",
    ]);
    const unitClaim = await engine.claims.openClaim({
      id: "claim-pg-unit",
      grantId: "pg-grant-unit-issued",
      counterpartyId: "counterparty-1",
      quantity: "1",
      description: "Terminacion de emitida",
      actorId: "actor-open",
      openedAt: "2026-02-05T10:00:00.000Z",
      idempotencyKey: "pg-open-unit",
    });
    await engine.claims.startClaimReview({
      claimId: unitClaim.id,
      expectedVersion: 1,
      actorId: "actor-review",
      at: "2026-02-06T09:00:00.000Z",
      idempotencyKey: "pg-review-unit",
    });
    await engine.claims.reviseResolution({
      claimId: unitClaim.id,
      expectedVersion: 2,
      actorId: "actor-resolution",
      reason: "Reembolso total",
      lines: [line("1", "refund", "1", { effect: "terminate" })],
      recordedAt: "2026-02-07T10:00:00.000Z",
      idempotencyKey: "pg-resolution-unit",
    });
    await engine.claims.approveClaim({
      claimId: unitClaim.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-02-07T11:00:00.000Z",
      idempotencyKey: "pg-approve-unit",
    });
    await engine.claims.confirmExecution({
      claimId: unitClaim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "1",
      occurredAt: "2026-02-08T10:00:00.000Z",
      recordedAt: "2026-02-08T10:05:00.000Z",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-pg-unit",
      },
      actorId: "actor-exec",
      executionId: "exec-pg-unit",
      idempotencyKey: "pg-exec-unit-key",
    });
    assert.equal(
      (
        await engine.grants.getCoverage({
          grantId: "pg-grant-unit-issued",
          at: "2026-02-08T11:00:00.000Z",
        })
      ).status,
      "terminated",
    );
    const receivedCoverage = await engine.grants.getCoverage({
      grantId: "pg-grant-unit-received",
      at: "2026-02-08T11:00:00.000Z",
    });
    assert.equal(receivedCoverage.status, "active");
    assert.equal(receivedCoverage.balance.available, "1");
  });
});

test("release readiness PostgreSQL: inbox duplicate/out-of-order/rollback and outbox ack loss/requeue recovery", async () => {
  await withDatabase(async (admin, app) => {
    const company = "release-pg-inbox";
    const scope = new CompanyScope(company, "release-pg-inbox-actor");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const engine = setupEngine(store, "inbox");

    const pendingEnvelope = quantityDeliveryEnvelope(
      { warrantyPolicy: policyReference("quantity") },
      { companyId: company, messageId: "release-pg-order-pending" },
    );
    const pendingError = await rejection(engine.facts.consumeBillingFact(pendingEnvelope));
    assert.equal(pendingError.name, "WarrantyFactSnapshotPendingError");
    assert.ok(pendingError.instance instanceof WarrantyIntegrationError);
    assert.equal(pendingError.instance.classification, "pending");
    assert.deepEqual(await countsForCompany(admin, company), { grants: 0, inbox: 0, outbox: 0 });

    await engine.policies.createPolicy(
      policyInput({ id: "pol-ref", name: "Referenced policy", startsOn: "delivery" }),
    );
    await engine.policies.createPolicySnapshot({ policyId: "pol-ref", tracking: "quantity" });
    const consumed = await engine.facts.consumeBillingFact(pendingEnvelope);
    assert.equal(consumed.outcome, "grant");
    assert.deepEqual(await countsForCompany(admin, company), { grants: 1, inbox: 1, outbox: 1 });
    const replay = await engine.facts.consumeBillingFact(pendingEnvelope);
    assert.deepEqual(replay, consumed);
    assert.deepEqual(await countsForCompany(admin, company), { grants: 1, inbox: 1, outbox: 1 });

    const duplicateFact = quantityDeliveryEnvelope(
      { warrantyPolicy: policyReference("quantity") },
      { companyId: company, messageId: "release-pg-order-duplicate-message" },
    );
    const duplicate = await engine.facts.consumeBillingFact(duplicateFact);
    assert.deepEqual(duplicate, consumed);
    assert.deepEqual(await countsForCompany(admin, company), { grants: 1, inbox: 2, outbox: 1 });

    const conflictEnvelope = quantityDeliveryEnvelope(
      { quantity: "2", warrantyPolicy: policyReference("quantity") },
      { companyId: company, messageId: "release-pg-order-pending" },
    );
    const conflict = await rejection(engine.facts.consumeBillingFact(conflictEnvelope));
    assert.equal(conflict.name, "IdempotencyKeyConflictError");
    assert.ok(conflict.instance instanceof IdempotencyError);
    assert.equal(conflict.code, "IDEMPOTENCY_KEY_CONFLICT");
    assert.deepEqual(await countsForCompany(admin, company), { grants: 1, inbox: 2, outbox: 1 });

    const returned = await engine.facts.consumeBillingFact(
      customerReturnEnvelope({}, { companyId: company, messageId: "release-pg-return" }),
    );
    assert.equal(returned.outcome, "no-grant");
    assert.equal(returned.reason, "return-fact");
    assert.deepEqual(await countsForCompany(admin, company), { grants: 1, inbox: 3, outbox: 1 });

    // Perdida de ack: el worker reclama con lease corto, no confirma, el lease vence y otro worker
    // reclama el mismo mensaje; el ack viejo falla y el nuevo cierra la entrega una sola vez.
    const registeredId = `grant-registered:${consumed.grantId}`;
    await store.run(scope, () =>
      store.outbox.addDelivery({ messageId: registeredId, consumer: "release-ack-consumer" }),
    );
    const firstClaim = await store.run(scope, () =>
      store.outbox.claim({
        consumer: "release-ack-consumer",
        worker: "worker-1",
        limit: 10,
        leaseMs: 40,
        maxAttempts: 3,
      }),
    );
    assert.equal(firstClaim.length, 1);
    assert.equal(firstClaim[0].messageId, registeredId);
    await sleep(100);
    const reclaimed = await store.run(scope, () =>
      store.outbox.claim({
        consumer: "release-ack-consumer",
        worker: "worker-2",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 3,
      }),
    );
    assert.equal(reclaimed.length, 1);
    assert.equal(reclaimed[0].messageId, registeredId);
    assert.notEqual(reclaimed[0].claimId, firstClaim[0].claimId);
    assert.equal(reclaimed[0].attempts, 2);
    assert.equal(
      await store.run(scope, () =>
        store.outbox.markDone({
          messageId: registeredId,
          consumer: "release-ack-consumer",
          claimId: firstClaim[0].claimId,
        }),
      ),
      false,
    );
    assert.equal(
      await store.run(scope, () =>
        store.outbox.markDone({
          messageId: registeredId,
          consumer: "release-ack-consumer",
          claimId: reclaimed[0].claimId,
        }),
      ),
      true,
    );
    const ackDelivery = await withCompany(app, company, async (client) => {
      const { rows } = await client.query(
        `select status, attempts from warranty.outbox_delivery
          where company_id = $1 and message_id = $2 and consumer = $3`,
        [company, registeredId, "release-ack-consumer"],
      );
      return rows[0];
    });
    assert.deepEqual(ackDelivery, { status: "done", attempts: 2 });

    // Fallo + requeue manual: una entrega failed se recupera solo por requeue.
    await engine.grants.registerManualGrant({
      id: "pg-grant-requeue",
      direction: "issued",
      subject: quantitySubject("1"),
      counterpartyId: "counterparty-1",
      snapshot: snapshotRef("pol-ref"),
      actorId: "actor-grant",
      reason: "Alta para requeue",
      idempotencyKey: "pg-manual-requeue",
      recordedAt: "2026-01-10T00:00:00.000Z",
      startsAt: "2026-02-01T00:00:00.000Z",
    });
    const requeueMessageId = "grant-registered:pg-grant-requeue";
    await store.run(scope, () =>
      store.outbox.addDelivery({
        messageId: requeueMessageId,
        consumer: "release-requeue-consumer",
      }),
    );
    const failedClaim = await store.run(scope, () =>
      store.outbox.claim({
        consumer: "release-requeue-consumer",
        worker: "worker-1",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 3,
      }),
    );
    assert.equal(failedClaim.length, 1);
    const failed = await store.run(scope, () =>
      store.outbox.markFailed({
        messageId: requeueMessageId,
        consumer: "release-requeue-consumer",
        claimId: failedClaim[0].claimId,
        error: "release simulated failure",
        maxAttempts: 1,
        baseDelayMs: 0,
        maxDelayMs: 0,
      }),
    );
    assert.equal(failed.status, "failed");
    assert.equal(
      (
        await store.run(scope, () =>
          store.outbox.claim({
            consumer: "release-requeue-consumer",
            worker: "worker-2",
            limit: 10,
            leaseMs: 60_000,
            maxAttempts: 3,
          }),
        )
      ).length,
      0,
    );
    assert.equal(
      await store.run(scope, () =>
        store.outbox.requeue({
          messageId: requeueMessageId,
          consumer: "release-requeue-consumer",
        }),
      ),
      1,
    );
    const recoveredClaim = await store.run(scope, () =>
      store.outbox.claim({
        consumer: "release-requeue-consumer",
        worker: "worker-2",
        limit: 10,
        leaseMs: 60_000,
        maxAttempts: 3,
      }),
    );
    assert.equal(recoveredClaim.length, 1);
    assert.equal(
      await store.run(scope, () =>
        store.outbox.markDone({
          messageId: requeueMessageId,
          consumer: "release-requeue-consumer",
          claimId: recoveredClaim[0].claimId,
        }),
      ),
      true,
    );
    const requeueRow = await withCompany(app, company, async (client) => {
      const { rows } = await client.query(
        `select status, attempts from warranty.outbox_delivery
          where company_id = $1 and message_id = $2 and consumer = $3`,
        [company, requeueMessageId, "release-requeue-consumer"],
      );
      return rows[0];
    });
    assert.deepEqual(requeueRow, { status: "done", attempts: 1 });
  });
});

test("release readiness PostgreSQL: concurrent claims on one grant serialize reservations and rollback retry idempotency", async () => {
  await withDatabase(
    async (admin, app) => {
      const company = "release-pg-concurrency";
      const scope = new CompanyScope(company, "release-pg-concurrency-actor");
      const store = new PostgresWarrantyPolicyStore(app, scope);
      const engine = setupEngine(store, "conc");

      await engine.policies.createPolicy(policyInput({ id: "pg-policy-concurrent" }));
      await engine.policies.createPolicySnapshot({
        policyId: "pg-policy-concurrent",
        tracking: "quantity",
      });
      await engine.grants.registerManualGrant({
        id: "pg-grant-concurrent",
        direction: "issued",
        subject: quantitySubject("5"),
        counterpartyId: "counterparty-1",
        snapshot: snapshotRef("pg-policy-concurrent"),
        actorId: "actor-grant",
        reason: "Alta concurrencia",
        idempotencyKey: "pg-manual-grant-concurrent",
        recordedAt: "2026-01-20T00:00:00.000Z",
        startsAt: "2026-02-01T00:00:00.000Z",
      });

      const claimIds = ["claim-pg-concurrent-1", "claim-pg-concurrent-2"];
      for (const claimId of claimIds) {
        await engine.claims.openClaim({
          id: claimId,
          grantId: "pg-grant-concurrent",
          counterpartyId: "counterparty-1",
          quantity: "3",
          description: "Reclamo concurrente",
          actorId: "actor-open",
          openedAt: "2026-02-05T10:00:00.000Z",
          idempotencyKey: `open-${claimId}`,
        });
        await engine.claims.startClaimReview({
          claimId,
          expectedVersion: 1,
          actorId: "actor-review",
          at: "2026-02-06T09:00:00.000Z",
          idempotencyKey: `review-${claimId}`,
        });
        await engine.claims.reviseResolution({
          claimId,
          expectedVersion: 2,
          actorId: "actor-resolution",
          reason: "Reparacion 3",
          lines: [line("1", "repair", "3")],
          recordedAt: "2026-02-07T10:00:00.000Z",
          idempotencyKey: `resolution-${claimId}`,
        });
      }
      const approvalInputs = claimIds.map((claimId) => ({
        claimId,
        expectedVersion: 3,
        actorId: "actor-approve",
        at: "2026-02-07T11:00:00.000Z",
        idempotencyKey: `approve-${claimId}`,
      }));
      const approvals = await Promise.allSettled([
        engine.claims.approveClaim(approvalInputs[0]),
        engine.claims.approveClaim(approvalInputs[1]),
      ]);
      assert.deepEqual(approvals.map((entry) => entry.status).toSorted(), [
        "fulfilled",
        "rejected",
      ]);
      const winnerIndex = approvals.findIndex((entry) => entry.status === "fulfilled");
      const loserIndex = winnerIndex === 0 ? 1 : 0;
      const winner = approvals[winnerIndex].value;
      const loserError = approvals[loserIndex].reason;
      assert.equal(winner.status, "approved");
      assert.equal(loserError.name, "ClaimInsufficientCoverageError");
      assert.ok(loserError instanceof ClaimApplicationError);
      const loserInput = approvalInputs[loserIndex];
      assert.equal((await engine.claims.getClaim(loserInput.claimId)).status, "inReview");
      assert.equal((await engine.claims.getClaim(loserInput.claimId)).version, 3);

      const reservationRows = await withCompany(app, company, async (client) => {
        const { rows } = await client.query(
          `select claim_id, status, quantity
             from warranty.grant_coverage_reservations
            where company_id = $1 and grant_id = $2
            order by claim_id, revision, line_id`,
          [company, "pg-grant-concurrent"],
        );
        return rows;
      });
      assert.equal(reservationRows.length, 1);
      assert.equal(reservationRows[0].claim_id, winner.id);
      assert.equal(reservationRows[0].status, "active");
      const approvedEvents = await admin.query(
        `select count(*)::int as count from warranty.outbox_message
          where company_id = $1 and topic = 'warranty.claim-approved'`,
        [company],
      );
      assert.equal(approvedEvents.rows[0].count, 1);
      const coverage = await engine.grants.getCoverage({
        grantId: "pg-grant-concurrent",
        at: "2026-02-07T11:05:00.000Z",
      });
      assert.equal(coverage.balance.reserved, "3");
      assert.equal(coverage.balance.available, "2");

      const cancelled = await engine.claims.cancelClaim({
        claimId: winner.id,
        expectedVersion: 4,
        actorId: "actor-cancel",
        reason: "Liberar cobertura para reintento",
        at: "2026-02-07T12:00:00.000Z",
        idempotencyKey: "pg-cancel-winner",
      });
      assert.equal(cancelled.status, "cancelled");
      const retried = await engine.claims.approveClaim({
        ...loserInput,
        at: "2026-02-07T12:30:00.000Z",
      });
      assert.equal(retried.status, "approved");
      const finalCoverage = await engine.grants.getCoverage({
        grantId: "pg-grant-concurrent",
        at: "2026-02-07T12:35:00.000Z",
      });
      assert.equal(finalCoverage.balance.reserved, "3");
      assert.equal(finalCoverage.balance.available, "2");
      const finalReservations = await withCompany(app, company, async (client) => {
        const { rows } = await client.query(
          `select claim_id, status from warranty.grant_coverage_reservations
            where company_id = $1 and grant_id = $2
            order by claim_id, revision, line_id`,
          [company, "pg-grant-concurrent"],
        );
        return rows;
      });
      assert.deepEqual(
        finalReservations.map((row) => [row.claim_id, row.status]),
        [
          [winner.id, "released"],
          [retried.id, "active"],
        ],
      );
    },
    { max: 4 },
  );
});

test("release readiness PostgreSQL: RLS deny default, reused pool without scope leak, cross-company composite FKs and app role hardening", async () => {
  await withDatabase(
    async (admin, app) => {
      const companyA = "release-pg-rls-a";
      const companyB = "release-pg-rls-b";

      const seedCompany = async (companyId, label) => {
        const scope = new CompanyScope(companyId, `${label}-actor`);
        const store = new PostgresWarrantyPolicyStore(app, scope);
        const engine = setupEngine(store, label);
        await engine.policies.createPolicy(
          policyInput({ id: "pg-rls-policy", name: `Policy ${label}` }),
        );
        await engine.policies.createPolicySnapshot({
          policyId: "pg-rls-policy",
          tracking: "quantity",
        });
        for (const id of ["pg-rls-grant", `pg-rls-only-${label}`]) {
          await engine.grants.registerManualGrant({
            id,
            direction: "issued",
            subject: quantitySubject("2"),
            counterpartyId: "counterparty-1",
            snapshot: snapshotRef("pg-rls-policy"),
            actorId: "actor-grant",
            reason: "Alta RLS",
            idempotencyKey: `pg-manual-rls-${id}`,
            recordedAt: "2026-01-20T00:00:00.000Z",
            startsAt: "2026-02-01T00:00:00.000Z",
          });
        }
        await engine.claims.openClaim({
          id: "pg-rls-claim",
          grantId: "pg-rls-grant",
          counterpartyId: "counterparty-1",
          quantity: "1",
          description: `Claim ${label}`,
          actorId: "actor-open",
          openedAt: "2026-02-05T10:00:00.000Z",
          idempotencyKey: "pg-open-rls",
        });
        await engine.facts.consumeBillingFact(
          quantityDeliveryEnvelope(
            {
              deliveryId: `pg-rls-delivery-${label}`,
              sourceDocumentId: `pg-rls-doc-${label}`,
              sourceLineId: "l1",
              occurredAt: "2026-04-01T10:00:00.000Z",
              sellableId: `pg-rls-sellable-${label}`,
              warrantyPolicy: completePolicySnapshot({
                policyId: `pg-rls-billing-policy-${label}`,
              }),
            },
            { companyId, messageId: `pg-rls-message-${label}` },
          ),
        );
      };
      await seedCompany(companyA, "a");
      await seedCompany(companyB, "b");
      const extraStoreB = new PostgresWarrantyPolicyStore(
        app,
        new CompanyScope(companyB, "b-extra-actor"),
      );
      const extraEngineB = setupEngine(extraStoreB, "b-extra");
      await extraEngineB.claims.openClaim({
        id: "pg-rls-claim-b-only",
        grantId: "pg-rls-grant",
        counterpartyId: "counterparty-1",
        quantity: "1",
        description: "Claim b only",
        actorId: "actor-open",
        openedAt: "2026-02-06T10:00:00.000Z",
        idempotencyKey: "pg-open-rls-b-only",
      });

      // Pool max: 1 -> alternancia obliga a reutilizar la misma conexion sin fuga de ambito.
      const views = async (companyId, label) => {
        const store = new PostgresWarrantyPolicyStore(
          app,
          new CompanyScope(companyId, `${label}-actor`),
        );
        const engine = setupEngine(store, `${label}-read`);
        const grants = await engine.grants.listGrants({ page: { limit: 100 } });
        const claims = await engine.claims.listClaims({ page: { limit: 100 } });
        const policies = await engine.policies.listPolicies({ page: { limit: 100 } });
        return {
          policies: policies.items.map((item) => item.name),
          grants: grants.items.map((item) => item.id),
          claims: claims.items.map((item) => item.description),
        };
      };
      for (let round = 0; round < 2; round += 1) {
        const viewA = await views(companyA, "a");
        assert.deepEqual(viewA.policies, ["Policy a"]);
        assert.deepEqual(viewA.claims, ["Claim a"]);
        assert.equal(viewA.grants.includes("pg-rls-grant"), true);
        assert.equal(viewA.grants.includes("pg-rls-only-a"), true);
        assert.equal(viewA.grants.includes("pg-rls-only-b"), false);
        const viewB = await views(companyB, "b");
        assert.deepEqual(viewB.policies, ["Policy b"]);
        assert.deepEqual(viewB.claims, ["Claim b", "Claim b only"]);
        assert.equal(viewB.grants.includes("pg-rls-grant"), true);
        assert.equal(viewB.grants.includes("pg-rls-only-b"), true);
        assert.equal(viewB.grants.includes("pg-rls-only-a"), false);
      }

      // Sin app.company_id: todas las tablas de dominio devuelven 0 y las escrituras fallan.
      const probe = await app.connect();
      try {
        for (const table of [
          "policies",
          "policy_assignments",
          "policy_snapshots",
          "grants",
          "claims",
          "claim_transitions",
          "claim_evidence",
          "claim_resolutions",
          "claim_resolution_revisions",
          "claim_resolution_lines",
          "claim_executions",
          "claim_coverage_transfers",
          "grant_coverage_reservations",
          "grant_activations",
          "grant_date_corrections",
          "grant_cancellations",
          "idempotency_keys",
          "inbox_message",
          "grant_invoice_slices",
          "outbox_message",
          "outbox_delivery",
        ]) {
          const counted = await probe.query(`select count(*)::int as count from warranty.${table}`);
          assert.equal(counted.rows[0].count, 0, `${table} denied by default`);
        }
        await assert.rejects(
          probe.query(
            `insert into warranty.claims
               (company_id, id, grant_id, counterparty_id, quantity, description, status,
                actor_id, opened_at, version)
             values ('${companyA}', 'no-ctx-claim', 'pg-rls-grant', 'counterparty-1', '1',
                     'No ctx', 'open', 'actor-open', now(), 1)`,
          ),
          (error) => error.code === "42501",
        );
        await assert.rejects(
          probe.query(
            `insert into warranty.outbox_message
               (company_id, producer, id, topic, aggregate_id, payload, idempotency_key)
             values ('${companyA}', 'warranty', 'no-ctx-outbox', 'warranty.test',
                     'agg', '{"payloadVersion":1}'::jsonb, 'no-ctx-key')`,
          ),
          (error) => error.code === "42501",
        );
        await assert.rejects(
          probe.query(
            `insert into warranty.inbox_message
               (company_id, producer, consumer, message_id, topic, payload_version,
                payload_fingerprint, status, result, received_at, processed_at)
             values ('${companyA}', 'billing', 'warranty', 'no-ctx-inbox',
                     'billing.warranty-grant-requested', 1, '${"a".repeat(64)}',
                     'processed', '{"outcome":"grant","grantId":"x"}'::jsonb, now(), now())`,
          ),
          (error) => error.code === "42501",
        );
      } finally {
        probe.release();
      }

      // Contexto de A: no puede escribir filas de B ni referenciar grants/claims de B via FK compuesta.
      await withCompany(app, companyA, async (client) => {
        await expectSqlError(
          client,
          `insert into warranty.claims
             (company_id, id, grant_id, counterparty_id, quantity, description, status,
              actor_id, opened_at, version)
           values ($1, 'cross-company-claim', 'pg-rls-grant', 'counterparty-1', '1',
                   'Cross', 'open', 'actor-open', now(), 1)`,
          [companyB],
          (error) => error.code === "42501",
        );
        const grantInB = "pg-rls-only-b";
        await expectSqlError(
          client,
          `insert into warranty.claims
             (company_id, id, grant_id, counterparty_id, quantity, description, status,
              actor_id, opened_at, version)
           values ($1, 'cross-fk-claim', $2, 'counterparty-1', '1',
                   'Cross FK', 'open', 'actor-open', now(), 1)`,
          [companyA, grantInB],
          (error) => {
            assert.equal(error.code, "23503");
            assert.equal(error.constraint, "claims_grant_fk");
            return true;
          },
        );
        await expectSqlError(
          client,
          `insert into warranty.claim_transitions
             (company_id, claim_id, version, previous_status, new_status, recorded_at, actor_id)
           values ($1, $2, 2, 'open', 'inReview', now(), 'actor-review')`,
          [companyA, "pg-rls-claim-b-only"],
          (error) => {
            assert.equal(error.code, "23503");
            assert.equal(error.constraint, "claim_transitions_claim_fk");
            return true;
          },
        );
      });

      // Rol de aplicacion sin BYPASSRLS ni owner de tablas de dominio.
      const role = await admin.query(
        "select rolbypassrls, rolsuper from pg_roles where rolname = $1",
        [appRole],
      );
      assert.deepEqual(role.rows[0], { rolbypassrls: false, rolsuper: false });
      for (const table of ["claims", "grants", "inbox_message", "outbox_message"]) {
        const owner = await admin.query(
          "select tableowner from pg_tables where schemaname = 'warranty' and tablename = $1",
          [table],
        );
        assert.notEqual(owner.rows[0].tableowner, appRole);
      }
    },
    { max: 1 },
  );
});
