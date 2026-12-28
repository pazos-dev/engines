import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AssignmentCommands,
  CompanyScope,
  GrantCommands,
  GrantQueries,
  PolicyCommands,
  PolicyQueries,
  WarrantyFactCommands,
  WarrantyIntegrationError,
} from "../../core/dist/internal.js";
import { PostgresWarrantyPolicyStore } from "../dist/index.js";
import { appRole, withDatabase } from "./support/database.mjs";
import {
  customerReturnEnvelope,
  goodsReceiptEnvelope,
  policyReference,
  quantityDeliveryEnvelope,
  supplierReturnEnvelope,
} from "../../core/tests/support/billing-warranty-fixtures.mjs";

// Brechas de Fase 5 deliberadamente fuera de esta suite E2E de Fase 3:
// - reclamos (Claim) y su maquina de estados con concurrencia e historial (T10.10)
// - resoluciones, revisiones y reservas de cobertura (T10.11)
// - ejecuciones parciales confirmadas y eventos de ejecucion (T10.12, T10.14)
// - transferencias de reemplazo, sucesores y continuidad remaining/restart/manual (T10.13)
// - fachada publica completa, read models con cursor y permisos de host (T10.15)
// - benchmark de readiness, metricas y stress (T10.16)
// - WorkOrder no existe en Fase 3: no hay ejecucion de reparaciones ni movimiento de stock.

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

async function rejection(promise) {
  try {
    await promise;
    return { name: "resolved", code: null, classification: null };
  } catch (error) {
    return {
      name: error instanceof Error ? error.name : "unknown",
      code: typeof error?.code === "string" ? error.code : null,
      classification: typeof error?.classification === "string" ? error.classification : null,
    };
  }
}

function policyInput(overrides = {}) {
  return {
    name: "Standard 12 months",
    description: "Cobertura base",
    direction: "issued",
    startsOn: "delivery",
    term: { length: 12, unit: "month" },
    coverage: {
      description: "Falla mecanica cubierta",
      inclusions: ["Repuesto"],
      exclusions: ["Golpe"],
    },
    replacementPolicy: "remaining",
    ...overrides,
  };
}

function customSnapshot(overrides = {}) {
  return {
    source: "custom",
    name: "Custom 3 months",
    description: "Condiciones puntuales",
    startsOn: "manual",
    term: { length: 3, unit: "month" },
    coverage: { description: "Cobertura a medida", inclusions: ["Mano de obra"] },
    replacementPolicy: "manual",
    tracking: "quantity",
    ...overrides,
  };
}

function policyRef(policyId, tracking = "quantity", policyVersion = 1) {
  return { source: "policy", policyId, policyVersion, tracking };
}

function quantitySubject(sellableId, quantity, overrides = {}) {
  return { kind: "quantity", sellableId, quantity, physicalReferences: [], ...overrides };
}

function unitSubject(sellableId, unitId, overrides = {}) {
  return { kind: "unit", sellableId, unitId, physicalReferences: [], ...overrides };
}

async function tableCounts(admin, companyId) {
  const result = await admin.query(
    `select
       (select count(*)::int from warranty.grants where company_id = $1) as grants,
       (select count(*)::int from warranty.inbox_message where company_id = $1) as inbox,
       (select count(*)::int from warranty.outbox_message where company_id = $1) as outbox`,
    [companyId],
  );
  return result.rows[0];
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

function listSourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = join(directory, entry.name);
    return entry.isDirectory() ? listSourceFiles(file) : file.endsWith(".ts") ? [file] : [];
  });
}

test("E2E readiness: grant flows in real PostgreSQL with shared schema", async (t) => {
  await withDatabase(
    async (admin, app) => {
      await t.test(
        "policy lifecycle: issued/received unit grants keep frozen snapshots and evidence audit",
        async () => {
          const company = "e2e-policy";
          const scope = new CompanyScope(company, "e2e-policy-actor");
          const store = new PostgresWarrantyPolicyStore(app, scope);
          const policies = new PolicyCommands(store, { idGenerator: createIds("e2e-p-policy") });
          const assignments = new AssignmentCommands(store, {
            idGenerator: createIds("e2e-p-assignment"),
          });
          const policyQueries = new PolicyQueries(store);
          const grants = new GrantCommands(store, {
            idGenerator: createIds("e2e-p-grant"),
            clock: fixedClock("2026-06-05T10:00:00.000Z"),
          });
          const grantQueries = new GrantQueries(store);

          await policies.createPolicy(
            policyInput({
              id: "e2e-policy-issued",
              name: "Issued 12 months",
              term: { length: 12, unit: "month" },
            }),
          );
          await policies.createPolicy(
            policyInput({ id: "e2e-policy-alt", name: "Alternative issued" }),
          );
          await policies.createPolicy(
            policyInput({
              id: "e2e-policy-received",
              name: "Received 24 months",
              direction: "received",
              term: { length: 24, unit: "month" },
            }),
          );
          await policies.createPolicySnapshot({
            policyId: "e2e-policy-issued",
            tracking: "unit",
          });
          await policies.createPolicySnapshot({ policyId: "e2e-policy-alt", tracking: "unit" });
          await policies.createPolicySnapshot({
            policyId: "e2e-policy-received",
            tracking: "unit",
          });
          await assignments.assignPolicy({
            id: "e2e-p-assign-issued",
            policyId: "e2e-policy-issued",
            sellableId: "e2e-p-sellable",
          });
          await assignments.assignPolicy({
            id: "e2e-p-assign-alt",
            policyId: "e2e-policy-alt",
            sellableId: "e2e-p-sellable",
          });
          await assignments.assignPolicy({
            id: "e2e-p-assign-received",
            policyId: "e2e-policy-received",
            sellableId: "e2e-p-sellable",
            counterpartyId: "e2e-p-cp-received",
          });

          // Dos politicas activas compatibles se devuelven ambas: no se elige una en silencio.
          const ambiguous = await policyQueries.getApplicablePolicies({
            direction: "issued",
            sellableId: "e2e-p-sellable",
            counterpartyId: "e2e-p-cp-sale",
          });
          assert.deepEqual(
            ambiguous.map((item) => item.policy.id),
            ["e2e-policy-alt", "e2e-policy-issued"],
          );
          assert.deepEqual(
            (
              await policyQueries.getApplicablePolicies({
                direction: "received",
                sellableId: "e2e-p-sellable",
                counterpartyId: "e2e-p-cp-received",
              })
            ).map((item) => item.policy.id),
            ["e2e-policy-received"],
          );

          const issuedGrant = await grants.registerGrant({
            id: "e2e-p-grant-issued",
            direction: "issued",
            subject: unitSubject("e2e-p-sellable", "e2e-p-unit-1"),
            counterpartyId: "e2e-p-cp-sale",
            snapshot: policyRef("e2e-policy-issued", "unit"),
            sourceFact: {
              producer: "billing",
              factKind: "product-delivery",
              factId: "e2e-p-delivery-1",
              sourceDocumentId: "e2e-p-doc-1",
              sourceLineId: "line-1",
            },
            recordedAt: "2026-06-01T10:00:00.000Z",
            occurredAt: "2026-06-01T09:00:00.000Z",
          });
          const receivedGrant = await grants.registerGrant({
            id: "e2e-p-grant-received",
            direction: "received",
            subject: unitSubject("e2e-p-sellable", "e2e-p-unit-1"),
            counterpartyId: "e2e-p-cp-received",
            snapshot: policyRef("e2e-policy-received", "unit"),
            sourceFact: {
              producer: "billing",
              factKind: "goods-receipt",
              factId: "e2e-p-receipt-1",
              sourceDocumentId: "e2e-p-doc-2",
              sourceLineId: "line-1",
            },
            recordedAt: "2026-06-03T10:00:00.000Z",
            occurredAt: "2026-06-03T09:00:00.000Z",
            startsAt: "2026-06-03T09:00:00.000Z",
          });
          assert.notEqual(issuedGrant.id, receivedGrant.id);
          assert.equal(issuedGrant.direction, "issued");
          assert.equal(receivedGrant.direction, "received");
          assert.equal(issuedGrant.subject.unitId, "e2e-p-unit-1");
          assert.equal(receivedGrant.subject.unitId, "e2e-p-unit-1");
          assert.deepEqual(
            (await grantQueries.findGrantsByUnit("e2e-p-unit-1"))
              .map((grant) => grant.id)
              .toSorted(),
            ["e2e-p-grant-issued", "e2e-p-grant-received"],
          );

          const withEvidence = await grants.addEvidence({
            grantId: issuedGrant.id,
            documentId: "e2e-p-evidence-1",
            kind: "photo",
            description: "Foto inicial",
            addedAt: "2026-06-02T09:00:00.000Z",
            actorId: "e2e-p-evidence-actor",
          });
          assert.deepEqual(
            withEvidence.evidence.map((item) => item.documentId),
            ["e2e-p-evidence-1"],
          );
          const duplicateEvidence = await rejection(
            grants.addEvidence({
              grantId: issuedGrant.id,
              documentId: "e2e-p-evidence-1",
              kind: "photo",
              addedAt: "2026-06-02T09:00:00.000Z",
              actorId: "e2e-p-evidence-actor",
            }),
          );
          assert.equal(duplicateEvidence.name, "DuplicateGrantEvidenceError");
          const removedEvidence = await grants.removeEvidence({
            grantId: issuedGrant.id,
            documentId: "e2e-p-evidence-1",
            actorId: "e2e-p-removal-actor",
            reason: "e2e-p removal reason",
            removedAt: "2026-06-02T10:00:00.000Z",
          });
          assert.deepEqual(removedEvidence.evidence, []);
          const evidenceRow = await admin.query(
            `select removed_at, removed_actor_id, removal_reason
               from warranty.grant_evidence
              where company_id = $1 and grant_id = $2 and document_id = $3`,
            [company, issuedGrant.id, "e2e-p-evidence-1"],
          );
          assert.equal(evidenceRow.rows.length, 1);
          assert.equal(
            new Date(evidenceRow.rows[0].removed_at).toISOString(),
            "2026-06-02T10:00:00.000Z",
          );
          assert.equal(evidenceRow.rows[0].removed_actor_id, "e2e-p-removal-actor");
          assert.equal(evidenceRow.rows[0].removal_reason, "e2e-p removal reason");

          await policies.deactivatePolicy("e2e-policy-alt");
          const afterAltOff = await policyQueries.getApplicablePolicies({
            direction: "issued",
            sellableId: "e2e-p-sellable",
            counterpartyId: "e2e-p-cp-sale",
          });
          assert.deepEqual(
            afterAltOff.map((item) => item.policy.id),
            ["e2e-policy-issued"],
          );
          const inactiveAltSnapshot = await rejection(
            policies.createPolicySnapshot({ policyId: "e2e-policy-alt", tracking: "unit" }),
          );
          assert.equal(inactiveAltSnapshot.name, "PolicyInactiveError");

          const revised = await policies.revisePolicy({
            policyId: "e2e-policy-issued",
            expectedVersion: 1,
            name: "Revised 24 months",
            term: { length: 24, unit: "month" },
          });
          assert.equal(revised.version, 2);
          const deactivated = await policies.deactivatePolicy("e2e-policy-issued");
          assert.equal(deactivated.active, false);
          assert.equal(deactivated.version, 3);
          const afterIssuedOff = await policyQueries.getApplicablePolicies({
            direction: "issued",
            sellableId: "e2e-p-sellable",
            counterpartyId: "e2e-p-cp-sale",
          });
          assert.deepEqual(afterIssuedOff, []);
          const inactiveIssuedSnapshot = await rejection(
            policies.createPolicySnapshot({ policyId: "e2e-policy-issued", tracking: "unit" }),
          );
          assert.equal(inactiveIssuedSnapshot.name, "PolicyInactiveError");
          const originalSnapshot = await policyQueries.getPolicySnapshot({
            policyId: "e2e-policy-issued",
            policyVersion: 1,
            tracking: "unit",
          });
          assert.equal(originalSnapshot.name, "Issued 12 months");
          assert.deepEqual(originalSnapshot.term, { length: 12, unit: "month" });

          // La garantia existente sigue usando su snapshot v1 congelado aunque la politica este
          // revisada y dada de baja; la activacion y la cobertura no recalculan condiciones.
          const activated = await grants.activateGrant({
            grantId: issuedGrant.id,
            startsAt: "2026-06-01T09:00:00.000Z",
            idempotencyKey: "e2e-p-activate-issued",
            recordedAt: "2026-06-02T00:00:00.000Z",
          });
          assert.equal(activated.status, "active");
          assert.equal(activated.startsAt, "2026-06-01T09:00:00.000Z");
          assert.equal(activated.endsAt, "2027-06-01T09:00:00.000Z");
          const frozenGrant = await grantQueries.getGrant(issuedGrant.id);
          assert.equal(frozenGrant.snapshot.name, "Issued 12 months");
          assert.equal(frozenGrant.snapshot.policyVersion, 1);
          assert.deepEqual(frozenGrant.snapshot.term, { length: 12, unit: "month" });
          const issuedCoverage = await grantQueries.getCoverage({
            grantId: issuedGrant.id,
            at: "2026-06-15T00:00:00.000Z",
          });
          assert.equal(issuedCoverage.status, "active");
          assert.equal(issuedCoverage.endsAt, "2027-06-01T09:00:00.000Z");
          const receivedCoverage = await grantQueries.getCoverage({
            grantId: receivedGrant.id,
            at: "2026-06-15T00:00:00.000Z",
          });
          assert.equal(receivedCoverage.status, "active");
          assert.equal(receivedCoverage.endsAt, "2028-06-03T09:00:00.000Z");
        },
      );

      await t.test(
        "registration paths: billing source fact, manual/custom idempotency, import history and outbox",
        async () => {
          const company = "e2e-registration";
          const scope = new CompanyScope(company, "e2e-registration-actor");
          const store = new PostgresWarrantyPolicyStore(app, scope);
          const policies = new PolicyCommands(store, { idGenerator: createIds("e2e-reg-policy") });
          const grants = new GrantCommands(store, {
            idGenerator: createIds("e2e-reg-grant"),
            clock: fixedClock("2026-07-01T10:00:00.000Z"),
          });
          const grantQueries = new GrantQueries(store);

          await policies.createPolicy(
            policyInput({
              id: "e2e-reg-policy",
              name: "Registration policy",
              startsOn: "manual",
              term: { length: 6, unit: "month" },
            }),
          );
          await policies.createPolicySnapshot({
            policyId: "e2e-reg-policy",
            tracking: "quantity",
          });

          const billingInput = {
            id: "e2e-reg-billing-1",
            direction: "issued",
            subject: quantitySubject("e2e-reg-sellable", "2.50"),
            counterpartyId: "e2e-reg-cp",
            snapshot: policyRef("e2e-reg-policy"),
            sourceFact: {
              producer: "billing",
              factKind: "product-delivery",
              factId: "e2e-reg-fact-1",
              sourceDocumentId: "e2e-reg-doc-1",
              sourceLineId: "line-1",
            },
            recordedAt: "2026-07-01T10:00:00.000Z",
          };
          const billing = await grants.registerGrant(billingInput);
          const billingReplay = await grants.registerGrant({
            ...billingInput,
            recordedAt: "2026-07-02T10:00:00.000Z",
          });
          assert.equal(billingReplay.id, billing.id);
          assert.deepEqual(billingReplay, billing);
          const billingConflict = await rejection(
            grants.registerGrant({
              ...billingInput,
              subject: quantitySubject("e2e-reg-sellable", "9"),
            }),
          );
          assert.equal(billingConflict.name, "IdempotencyKeyConflictError");
          assert.equal(billingConflict.code, "IDEMPOTENCY_KEY_CONFLICT");
          assert.equal(billing.origin, "billing");

          const manualInput = {
            id: "e2e-reg-manual-1",
            direction: "issued",
            subject: quantitySubject("e2e-reg-sellable", "2.50"),
            counterpartyId: "e2e-reg-cp",
            snapshot: policyRef("e2e-reg-policy"),
            actorId: "e2e-reg-manual-actor",
            reason: "e2e-reg manual reason",
            idempotencyKey: "e2e-reg-manual-key",
            recordedAt: "2026-07-01T10:00:00.000Z",
            evidence: [
              {
                documentId: "e2e-reg-manual-evidence",
                kind: "purchase-proof",
                description: "Documento manual",
                addedAt: "2026-07-01T09:00:00.000Z",
                actorId: "e2e-reg-manual-actor",
              },
            ],
          };
          const manual = await grants.registerManualGrant(manualInput);
          const manualReplay = await grants.registerManualGrant({
            ...manualInput,
            recordedAt: "2026-07-02T10:00:00.000Z",
          });
          assert.equal(manualReplay.id, manual.id);
          assert.deepEqual(manualReplay, manual);
          const manualConflict = await rejection(
            grants.registerManualGrant({
              ...manualInput,
              subject: quantitySubject("e2e-reg-sellable", "1"),
            }),
          );
          assert.equal(manualConflict.name, "IdempotencyKeyConflictError");
          assert.equal(manualConflict.code, "IDEMPOTENCY_KEY_CONFLICT");
          assert.equal(manual.origin, "manual");
          assert.equal(manual.actorId, "e2e-reg-manual-actor");
          assert.equal(manual.reason, "e2e-reg manual reason");
          assert.deepEqual(
            manual.evidence.map((item) => item.documentId),
            ["e2e-reg-manual-evidence"],
          );

          const customInput = {
            id: "e2e-reg-custom-1",
            direction: "issued",
            subject: quantitySubject("e2e-reg-sellable", "3.5"),
            counterpartyId: "e2e-reg-cp",
            snapshot: customSnapshot(),
            actorId: "e2e-reg-custom-actor",
            reason: "e2e-reg custom reason",
            idempotencyKey: "e2e-reg-custom-key",
            recordedAt: "2026-07-01T10:00:00.000Z",
            evidence: [
              {
                documentId: "e2e-reg-custom-evidence",
                kind: "technical-report",
                description: "Informe tecnico",
                addedAt: "2026-07-01T09:00:00.000Z",
                actorId: "e2e-reg-custom-actor",
              },
            ],
          };
          const custom = await grants.registerCustomGrant(customInput);
          const customReplay = await grants.registerCustomGrant({
            ...customInput,
            recordedAt: "2026-07-02T10:00:00.000Z",
          });
          assert.equal(customReplay.id, custom.id);
          assert.deepEqual(customReplay, custom);
          const customConflict = await rejection(
            grants.registerCustomGrant({
              ...customInput,
              subject: quantitySubject("e2e-reg-sellable", "7"),
            }),
          );
          assert.equal(customConflict.name, "IdempotencyKeyConflictError");
          assert.equal(customConflict.code, "IDEMPOTENCY_KEY_CONFLICT");
          assert.equal(custom.origin, "manual");
          assert.equal(custom.snapshot.policyId, undefined);
          assert.equal(custom.snapshot.customActorId, "e2e-reg-custom-actor");
          assert.equal(custom.snapshot.customReason, "e2e-reg custom reason");
          assert.deepEqual(
            custom.evidence.map((item) => item.documentId),
            ["e2e-reg-custom-evidence"],
          );

          const importExpiredInput = {
            id: "e2e-reg-import-expired",
            direction: "issued",
            subject: quantitySubject("e2e-reg-sellable", "2"),
            counterpartyId: "e2e-reg-cp",
            snapshot: policyRef("e2e-reg-policy"),
            actorId: "e2e-reg-import-actor",
            reason: "e2e-reg historical expired",
            sourceFact: {
              producer: "host-import",
              factKind: "historical-order",
              factId: "e2e-reg-hist-1",
              sourceDocumentId: "e2e-reg-old-doc",
              sourceLineId: "line-1",
            },
            recordedAt: "2026-06-01T00:00:00.000Z",
            occurredAt: "2024-01-15T00:00:00.000Z",
            startsAt: "2024-01-15T00:00:00.000Z",
            historicalState: "expired",
            historicalFactVerified: true,
          };
          const importedExpired = await grants.importGrant(importExpiredInput);
          const importedExpiredReplay = await grants.importGrant({
            ...importExpiredInput,
            recordedAt: "2026-07-01T00:00:00.000Z",
          });
          assert.equal(importedExpiredReplay.id, importedExpired.id);
          assert.deepEqual(importedExpiredReplay, importedExpired);
          assert.equal(importedExpired.origin, "import");
          assert.equal(importedExpired.historicalState, "expired");
          assert.equal(importedExpired.historicalFactVerified, true);
          assert.equal(importedExpired.recordedAt, "2026-06-01T00:00:00.000Z");
          assert.equal(importedExpired.occurredAt, "2024-01-15T00:00:00.000Z");
          assert.equal(importedExpired.startsAt, "2024-01-15T00:00:00.000Z");
          assert.equal(importedExpired.endsAt, "2024-07-15T00:00:00.000Z");
          const importedExpiredCoverage = await grantQueries.getCoverage({
            grantId: importedExpired.id,
            at: "2024-03-01T00:00:00.000Z",
          });
          assert.equal(importedExpiredCoverage.status, "expired");

          const importedAnnulled = await grants.importGrant({
            id: "e2e-reg-import-annulled",
            direction: "issued",
            subject: quantitySubject("e2e-reg-sellable", "1"),
            counterpartyId: "e2e-reg-cp",
            snapshot: policyRef("e2e-reg-policy"),
            actorId: "e2e-reg-import-actor",
            reason: "e2e-reg historical annulled",
            sourceFact: {
              producer: "host-import",
              factKind: "historical-order",
              factId: "e2e-reg-hist-2",
              sourceDocumentId: "e2e-reg-old-doc-2",
              sourceLineId: "line-1",
            },
            recordedAt: "2026-06-01T00:00:00.000Z",
            occurredAt: "2024-02-01T00:00:00.000Z",
            startsAt: "2024-02-01T00:00:00.000Z",
            historicalState: "annulled",
            historicalFactVerified: true,
          });
          assert.equal(importedAnnulled.historicalState, "annulled");
          assert.equal(importedAnnulled.historicalFactVerified, true);
          const importedAnnulledCoverage = await grantQueries.getCoverage({
            grantId: importedAnnulled.id,
            at: "2024-04-01T00:00:00.000Z",
          });
          assert.equal(importedAnnulledCoverage.status, "cancelled");
          assert.equal(importedAnnulledCoverage.cancellationReason, "e2e-reg historical annulled");

          const importUnverified = await rejection(
            grants.importGrant({
              ...importExpiredInput,
              id: undefined,
              sourceFact: { ...importExpiredInput.sourceFact, factId: "e2e-reg-hist-unverified" },
              historicalFactVerified: false,
            }),
          );
          assert.equal(importUnverified.name, "GrantHistoricalFactNotVerifiedError");

          const outboxRows = await admin.query(
            `select id, topic, aggregate_id, idempotency_key, payload
               from warranty.outbox_message
              where company_id = $1
              order by id`,
            [company],
          );
          assert.equal(outboxRows.rows.length, 5);
          const byGrant = new Map(outboxRows.rows.map((row) => [row.aggregate_id, row]));
          assert.deepEqual([...byGrant.keys()].toSorted(), [
            "e2e-reg-billing-1",
            "e2e-reg-custom-1",
            "e2e-reg-import-annulled",
            "e2e-reg-import-expired",
            "e2e-reg-manual-1",
          ]);
          for (const row of outboxRows.rows) {
            assert.equal(row.topic, "warranty.grant-registered");
            assert.equal(row.payload.payloadVersion, 1);
            assert.equal(row.payload.grantId, row.aggregate_id);
            assert.equal(row.idempotency_key, `grant:${row.aggregate_id}:registered`);
            assert.equal(Object.hasOwn(row.payload, "snapshot"), false);
            assert.equal(Object.hasOwn(row.payload, "coverage"), false);
            assert.equal(Object.hasOwn(row.payload, "term"), false);
            assert.equal(Object.hasOwn(row.payload, "name"), false);
          }
          const billingEvent = byGrant.get("e2e-reg-billing-1").payload;
          assert.equal(billingEvent.origin, "billing");
          assert.deepEqual(billingEvent.subject, {
            kind: "quantity",
            sellableId: "e2e-reg-sellable",
            quantity: "2.50",
          });
          assert.deepEqual(billingEvent.snapshotRef, {
            policyId: "e2e-reg-policy",
            policyVersion: 1,
            schemaVersion: 1,
            tracking: "quantity",
          });
          const customEvent = byGrant.get("e2e-reg-custom-1").payload;
          assert.equal(customEvent.origin, "manual");
          assert.deepEqual(customEvent.snapshotRef, {
            schemaVersion: 1,
            tracking: "quantity",
          });
          const importEvent = byGrant.get("e2e-reg-import-expired").payload;
          assert.equal(importEvent.origin, "import");
          assert.equal(importEvent.historicalState, undefined);
        },
      );

      await t.test(
        "partial invoice flow: quantity and unit slices, coverage, events and rejections",
        async () => {
          const company = "e2e-invoice";
          const scope = new CompanyScope(company, "e2e-invoice-actor");
          const store = new PostgresWarrantyPolicyStore(app, scope);
          const policies = new PolicyCommands(store, { idGenerator: createIds("e2e-inv-policy") });
          const grants = new GrantCommands(store, {
            idGenerator: createIds("e2e-inv-grant"),
            clock: fixedClock("2026-04-05T12:01:00.000Z"),
          });
          const queries = new GrantQueries(store);

          await policies.createPolicy(
            policyInput({
              id: "e2e-inv-policy",
              name: "Invoice 1 month",
              startsOn: "invoice",
              term: { length: 1, unit: "month" },
            }),
          );
          await policies.createPolicySnapshot({
            policyId: "e2e-inv-policy",
            tracking: "quantity",
          });
          await policies.createPolicy(
            policyInput({
              id: "e2e-inv-unit-policy",
              name: "Invoice unit 2 months",
              startsOn: "invoice",
              term: { length: 2, unit: "month" },
            }),
          );
          await policies.createPolicySnapshot({
            policyId: "e2e-inv-unit-policy",
            tracking: "unit",
          });

          await grants.registerGrant({
            id: "e2e-inv-grant",
            direction: "issued",
            subject: quantitySubject("e2e-inv-sellable", "10"),
            counterpartyId: "e2e-inv-cp",
            snapshot: policyRef("e2e-inv-policy"),
            sourceFact: {
              producer: "billing",
              factKind: "product-delivery",
              factId: "e2e-inv-delivery",
              sourceDocumentId: "e2e-inv-delivery-doc",
              sourceLineId: "line-1",
            },
            recordedAt: "2026-04-01T10:00:00.000Z",
          });
          const beforeSlices = await queries.getCoverage({
            grantId: "e2e-inv-grant",
            at: "2026-04-04T00:00:00.000Z",
          });
          assert.equal(beforeSlices.status, "pending");
          assert.deepEqual(beforeSlices.balance, {
            granted: "10",
            pending: "10",
            reserved: "0",
            transferred: "0",
            terminated: "0",
            available: "0",
          });

          const firstInput = {
            grantId: "e2e-inv-grant",
            factId: "e2e-invoice-1",
            sourceDocumentId: "e2e-sale-doc",
            sourceLineId: "e2e-sale-line",
            occurredAt: "2026-04-05T12:00:00.000Z",
            slice: { kind: "quantity", sellableId: "e2e-inv-sellable", quantity: "4" },
            idempotencyKey: "warranty:invoice:e2e:1",
            recordedAt: "2026-04-05T12:01:00.000Z",
          };
          const first = await grants.activateFromInvoiceFact(firstInput);
          assert.equal(first.status, "active");
          assert.equal(first.startsAt, "2026-04-05T12:00:00.000Z");
          assert.equal(first.endsAt, "2026-05-05T12:00:00.000Z");
          assert.deepEqual(first.balance, {
            granted: "10",
            pending: "6",
            reserved: "0",
            transferred: "0",
            terminated: "0",
            available: "4",
          });
          let activatedRows = await admin.query(
            `select id, idempotency_key, payload
               from warranty.outbox_message
              where company_id = $1 and topic = 'warranty.grant-activated'
                and aggregate_id = $2
              order by id`,
            [company, "e2e-inv-grant"],
          );
          assert.equal(activatedRows.rows.length, 1);
          assert.equal(activatedRows.rows[0].id, "grant-activated:e2e-inv-grant:e2e-invoice-1");
          assert.equal(
            activatedRows.rows[0].idempotency_key,
            "grant:e2e-inv-grant:activated:e2e-invoice-1",
          );
          assert.equal(activatedRows.rows[0].payload.payloadVersion, 1);
          assert.equal(activatedRows.rows[0].payload.grantId, "e2e-inv-grant");
          assert.equal(activatedRows.rows[0].payload.trigger, "invoice");
          assert.equal(activatedRows.rows[0].payload.factId, "e2e-invoice-1");
          assert.equal(activatedRows.rows[0].payload.quantity, "4");
          assert.equal(activatedRows.rows[0].payload.sourceDocumentId, "e2e-sale-doc");
          assert.equal(activatedRows.rows[0].payload.sourceLineId, "e2e-sale-line");
          assert.equal(activatedRows.rows[0].payload.startsAt, "2026-04-05T12:00:00.000Z");
          assert.equal(activatedRows.rows[0].payload.endsAt, "2026-05-05T12:00:00.000Z");

          const secondInput = {
            grantId: "e2e-inv-grant",
            factId: "e2e-invoice-2",
            sourceDocumentId: "e2e-sale-doc",
            sourceLineId: "e2e-sale-line",
            occurredAt: "2026-04-06T12:00:00.000Z",
            slice: { kind: "quantity", sellableId: "e2e-inv-sellable", quantity: "6" },
            idempotencyKey: "warranty:invoice:e2e:2",
            recordedAt: "2026-04-06T12:01:00.000Z",
          };
          const second = await grants.activateFromInvoiceFact(secondInput);
          assert.equal(second.status, "active");
          assert.deepEqual(second.balance, {
            granted: "10",
            pending: "0",
            reserved: "0",
            transferred: "0",
            terminated: "0",
            available: "10",
          });
          activatedRows = await admin.query(
            `select id, idempotency_key, payload
               from warranty.outbox_message
              where company_id = $1 and topic = 'warranty.grant-activated'
                and aggregate_id = $2
              order by id`,
            [company, "e2e-inv-grant"],
          );
          assert.equal(activatedRows.rows.length, 2);
          assert.equal(activatedRows.rows[1].id, "grant-activated:e2e-inv-grant:e2e-invoice-2");
          assert.equal(activatedRows.rows[1].payload.payloadVersion, 1);
          assert.equal(activatedRows.rows[1].payload.factId, "e2e-invoice-2");
          assert.equal(activatedRows.rows[1].payload.quantity, "6");
          assert.equal(activatedRows.rows[1].payload.sourceDocumentId, "e2e-sale-doc");

          const replayFirst = await grants.activateFromInvoiceFact(firstInput);
          assert.deepEqual(replayFirst, first);
          const countSlices = async () =>
            (
              await admin.query(
                `select count(*)::int as count from warranty.grant_invoice_slices
                  where company_id = $1 and grant_id = $2`,
                [company, "e2e-inv-grant"],
              )
            ).rows[0].count;
          assert.equal(await countSlices(), 2);
          activatedRows = await admin.query(
            `select count(*)::int as count from warranty.outbox_message
              where company_id = $1 and topic = 'warranty.grant-activated'
                and aggregate_id = $2`,
            [company, "e2e-inv-grant"],
          );
          assert.equal(activatedRows.rows[0].count, 2);

          const sameFactNewKey = await rejection(
            grants.activateFromInvoiceFact({
              ...firstInput,
              sourceDocumentId: "e2e-sale-doc-other",
              idempotencyKey: "warranty:invoice:e2e:conflict-fact",
            }),
          );
          assert.equal(sameFactNewKey.name, "IdempotencyKeyConflictError");
          assert.equal(sameFactNewKey.code, "IDEMPOTENCY_KEY_CONFLICT");
          const sameKeyOtherFact = await rejection(
            grants.activateFromInvoiceFact({
              ...firstInput,
              factId: "e2e-invoice-other",
            }),
          );
          assert.equal(sameKeyOtherFact.name, "IdempotencyKeyConflictError");
          assert.equal(sameKeyOtherFact.code, "IDEMPOTENCY_KEY_CONFLICT");
          const outOfOrder = await rejection(
            grants.activateFromInvoiceFact({
              grantId: "e2e-inv-grant",
              factId: "e2e-invoice-3",
              sourceDocumentId: "e2e-sale-doc",
              sourceLineId: "e2e-sale-line",
              occurredAt: "2026-04-05T11:00:00.000Z",
              slice: { kind: "quantity", sellableId: "e2e-inv-sellable", quantity: "1" },
              idempotencyKey: "warranty:invoice:e2e:3",
              recordedAt: "2026-04-07T12:01:00.000Z",
            }),
          );
          assert.equal(outOfOrder.name, "GrantActivationConflictError");
          const overQuantity = await rejection(
            grants.activateFromInvoiceFact({
              grantId: "e2e-inv-grant",
              factId: "e2e-invoice-4",
              sourceDocumentId: "e2e-sale-doc",
              sourceLineId: "e2e-sale-line",
              occurredAt: "2026-04-07T12:00:00.000Z",
              slice: { kind: "quantity", sellableId: "e2e-inv-sellable", quantity: "1" },
              idempotencyKey: "warranty:invoice:e2e:4",
              recordedAt: "2026-04-07T12:01:00.000Z",
            }),
          );
          assert.equal(overQuantity.name, "InvalidWarrantyFactError");
          assert.equal(overQuantity.classification, "permanent");
          assert.equal(await countSlices(), 2);

          await grants.registerGrant({
            id: "e2e-inv-unit-grant",
            direction: "issued",
            subject: unitSubject("e2e-inv-unit-sellable", "e2e-inv-unit-1"),
            counterpartyId: "e2e-inv-cp",
            snapshot: policyRef("e2e-inv-unit-policy", "unit"),
            sourceFact: {
              producer: "billing",
              factKind: "product-delivery",
              factId: "e2e-inv-unit-delivery",
              sourceDocumentId: "e2e-inv-unit-delivery-doc",
              sourceLineId: "line-1",
            },
            recordedAt: "2026-04-01T10:00:00.000Z",
          });
          const unitBefore = await queries.getCoverage({
            grantId: "e2e-inv-unit-grant",
            at: "2026-04-04T00:00:00.000Z",
          });
          assert.equal(unitBefore.status, "pending");
          assert.equal(unitBefore.balance.granted, "1");
          assert.equal(unitBefore.balance.pending, "1");
          assert.equal(unitBefore.balance.available, "0");
          const unitActivated = await grants.activateFromInvoiceFact({
            grantId: "e2e-inv-unit-grant",
            factId: "e2e-inv-unit-invoice",
            sourceDocumentId: "e2e-inv-unit-doc",
            sourceLineId: "e2e-inv-unit-line",
            occurredAt: "2026-04-08T12:00:00.000Z",
            slice: {
              kind: "unit",
              sellableId: "e2e-inv-unit-sellable",
              unitId: "e2e-inv-unit-1",
            },
            idempotencyKey: "warranty:invoice:e2e:unit-1",
            recordedAt: "2026-04-08T12:01:00.000Z",
          });
          assert.equal(unitActivated.status, "active");
          assert.equal(unitActivated.balance.granted, "1");
          assert.equal(unitActivated.balance.pending, "0");
          assert.equal(unitActivated.balance.available, "1");
          const unitEvent = await admin.query(
            `select id, payload from warranty.outbox_message
              where company_id = $1 and topic = 'warranty.grant-activated'
                and aggregate_id = $2`,
            [company, "e2e-inv-unit-grant"],
          );
          assert.equal(unitEvent.rows.length, 1);
          assert.equal(
            unitEvent.rows[0].id,
            "grant-activated:e2e-inv-unit-grant:e2e-inv-unit-invoice",
          );
          assert.equal(unitEvent.rows[0].payload.payloadVersion, 1);
          assert.equal(unitEvent.rows[0].payload.factId, "e2e-inv-unit-invoice");
          assert.equal(unitEvent.rows[0].payload.quantity, "1");
          assert.equal(unitEvent.rows[0].payload.unitId, "e2e-inv-unit-1");
          assert.equal(unitEvent.rows[0].payload.sourceDocumentId, "e2e-inv-unit-doc");
          const unitSecondSlice = await rejection(
            grants.activateFromInvoiceFact({
              grantId: "e2e-inv-unit-grant",
              factId: "e2e-inv-unit-invoice-2",
              sourceDocumentId: "e2e-inv-unit-doc",
              sourceLineId: "e2e-inv-unit-line",
              occurredAt: "2026-04-09T12:00:00.000Z",
              slice: {
                kind: "unit",
                sellableId: "e2e-inv-unit-sellable",
                unitId: "e2e-inv-unit-1",
              },
              idempotencyKey: "warranty:invoice:e2e:unit-2",
              recordedAt: "2026-04-09T12:01:00.000Z",
            }),
          );
          assert.equal(unitSecondSlice.name, "GrantActivationConflictError");
        },
      );

      await t.test(
        "billing fact inbox: real v1 fixtures, atomic effects, replay, conflict, rollback and returns",
        async () => {
          const company = "e2e-inbox";
          const scope = new CompanyScope(company, "e2e-inbox-actor");
          const store = new PostgresWarrantyPolicyStore(app, scope);
          const commands = new WarrantyFactCommands(store, {
            idGenerator: createIds("e2e-inbox-grant"),
            clock: fixedClock("2026-04-01T10:10:00.000Z"),
          });
          const grantQueries = new GrantQueries(store);

          assert.deepEqual(await tableCounts(admin, company), {
            grants: 0,
            inbox: 0,
            outbox: 0,
          });
          const productEnvelope = quantityDeliveryEnvelope(
            {},
            {
              companyId: company,
              messageId: "e2e-inbox-msg-product",
              receivedAt: "2026-04-01T10:05:00.000Z",
            },
          );
          const productResult = await commands.consumeBillingFact(productEnvelope);
          assert.equal(productResult.outcome, "grant");
          assert.equal(productResult.direction, "issued");
          assert.equal(productResult.eventKind, "product-delivery");
          assert.equal(productResult.factId, "del-1");
          assert.deepEqual(await tableCounts(admin, company), {
            grants: 1,
            inbox: 1,
            outbox: 1,
          });
          const productGrant = await grantQueries.getGrant(productResult.grantId);
          assert.equal(productGrant.origin, "billing");
          assert.equal(productGrant.direction, "issued");
          assert.equal(productGrant.startsAt, "2026-04-01T10:00:00.000Z");
          assert.equal(productGrant.endsAt, "2027-04-01T10:00:00.000Z");
          assert.deepEqual(productGrant.sourceFact, {
            producer: "billing",
            factKind: "product-delivery",
            factId: "del-1",
            sourceDocumentId: "sale-qty",
            sourceLineId: "l1",
          });
          const productOutbox = await admin.query(
            `select id, producer, topic, payload from warranty.outbox_message
              where company_id = $1 and aggregate_id = $2`,
            [company, productResult.grantId],
          );
          assert.equal(productOutbox.rows.length, 1);
          assert.equal(productOutbox.rows[0].producer, "warranty");
          assert.equal(productOutbox.rows[0].topic, "warranty.grant-registered");
          assert.equal(productOutbox.rows[0].payload.payloadVersion, 1);
          assert.equal(productOutbox.rows[0].payload.origin, "billing");
          const productInbox = await store.inbox.find({
            producer: "billing",
            consumer: "warranty",
            messageId: productEnvelope.messageId,
          });
          assert.equal(productInbox.status, "processed");
          assert.deepEqual(productInbox.result, productResult);
          assert.equal(productInbox.payloadVersion, 1);

          const receiptEnvelope = goodsReceiptEnvelope(
            {},
            {
              companyId: company,
              messageId: "e2e-inbox-msg-receipt",
              receivedAt: "2026-04-10T09:05:00.000Z",
            },
          );
          const receiptResult = await commands.consumeBillingFact(receiptEnvelope);
          assert.equal(receiptResult.outcome, "grant");
          assert.equal(receiptResult.direction, "received");
          assert.equal(receiptResult.eventKind, "goods-receipt");
          assert.equal(receiptResult.factId, "gr-1");
          const receiptGrant = await grantQueries.getGrant(receiptResult.grantId);
          assert.equal(receiptGrant.direction, "received");
          assert.equal(receiptGrant.sourceFact.factKind, "goods-receipt");
          assert.equal(receiptGrant.sourceFact.factId, "gr-1");
          assert.deepEqual(await tableCounts(admin, company), {
            grants: 2,
            inbox: 2,
            outbox: 2,
          });

          const productReplay = await commands.consumeBillingFact(productEnvelope);
          assert.deepEqual(productReplay, productResult);
          assert.deepEqual(await tableCounts(admin, company), {
            grants: 2,
            inbox: 2,
            outbox: 2,
          });
          const conflict = await rejection(
            commands.consumeBillingFact(
              quantityDeliveryEnvelope(
                { quantity: "2" },
                { companyId: company, messageId: productEnvelope.messageId },
              ),
            ),
          );
          assert.equal(conflict.name, "IdempotencyKeyConflictError");
          assert.equal(conflict.code, "IDEMPOTENCY_KEY_CONFLICT");
          assert.deepEqual(await tableCounts(admin, company), {
            grants: 2,
            inbox: 2,
            outbox: 2,
          });

          const pendingEnvelope = quantityDeliveryEnvelope(
            {
              deliveryId: "e2e-inbox-del-pending",
              sourceLineId: "line-pending",
              warrantyPolicy: policyReference("quantity"),
            },
            { companyId: company, messageId: "e2e-inbox-msg-pending" },
          );
          await assert.rejects(
            commands.consumeBillingFact(pendingEnvelope),
            (error) =>
              error instanceof WarrantyIntegrationError &&
              error.name === "WarrantyFactSnapshotPendingError" &&
              error.classification === "pending",
          );
          assert.deepEqual(await tableCounts(admin, company), {
            grants: 2,
            inbox: 2,
            outbox: 2,
          });
          assert.equal(
            await store.inbox.find({
              producer: "billing",
              consumer: "warranty",
              messageId: pendingEnvelope.messageId,
            }),
            null,
          );

          const customerReturn = customerReturnEnvelope(
            {},
            { companyId: company, messageId: "e2e-inbox-msg-return-customer" },
          );
          const customerReturnResult = await commands.consumeBillingFact(customerReturn);
          assert.equal(customerReturnResult.outcome, "no-grant");
          assert.equal(customerReturnResult.reason, "return-fact");
          assert.equal(customerReturnResult.eventKind, "customer-return");
          const customerReturnInbox = await store.inbox.find({
            producer: "billing",
            consumer: "warranty",
            messageId: customerReturn.messageId,
          });
          assert.equal(customerReturnInbox.status, "ignored");
          assert.deepEqual(customerReturnInbox.result, customerReturnResult);
          assert.deepEqual(await tableCounts(admin, company), {
            grants: 2,
            inbox: 3,
            outbox: 2,
          });

          const supplierReturn = supplierReturnEnvelope(
            {},
            { companyId: company, messageId: "e2e-inbox-msg-return-supplier" },
          );
          const supplierReturnResult = await commands.consumeBillingFact(supplierReturn);
          assert.equal(supplierReturnResult.outcome, "no-grant");
          assert.equal(supplierReturnResult.reason, "return-fact");
          assert.equal(supplierReturnResult.eventKind, "supplier-return");
          assert.deepEqual(await tableCounts(admin, company), {
            grants: 2,
            inbox: 4,
            outbox: 2,
          });
          assert.equal((await grantQueries.listGrants()).length, 2);

          const mismatch = await rejection(
            commands.consumeBillingFact(
              quantityDeliveryEnvelope(
                { deliveryId: "e2e-inbox-del-mismatch", sourceLineId: "line-mismatch" },
                {
                  companyId: "e2e-inbox-other",
                  messageId: "e2e-inbox-msg-mismatch",
                },
              ),
            ),
          );
          assert.equal(mismatch.name, "WarrantyFactCompanyMismatchError");
          assert.equal(mismatch.classification, "permanent");
          assert.deepEqual(await tableCounts(admin, company), {
            grants: 2,
            inbox: 4,
            outbox: 2,
          });
          const mismatchedRows = await admin.query(
            `select count(*)::int as count from warranty.inbox_message
              where message_id = 'e2e-inbox-msg-mismatch'`,
          );
          assert.equal(mismatchedRows.rows[0].count, 0);
        },
      );

      await t.test(
        "RLS and reused pool: deny by default, cross-company isolation and outbox coordinator",
        async () => {
          const companyA = "e2e-rls-a";
          const companyB = "e2e-rls-b";
          const scopeA = new CompanyScope(companyA, "e2e-rls-actor-a");
          const scopeB = new CompanyScope(companyB, "e2e-rls-actor-b");
          const storeA = new PostgresWarrantyPolicyStore(app, scopeA);
          const storeB = new PostgresWarrantyPolicyStore(app, scopeB);
          const policiesA = new PolicyCommands(storeA, {
            idGenerator: createIds("e2e-rls-policy-a"),
          });
          const policiesB = new PolicyCommands(storeB, {
            idGenerator: createIds("e2e-rls-policy-b"),
          });
          const assignmentsA = new AssignmentCommands(storeA, {
            idGenerator: createIds("e2e-rls-assign-a"),
          });
          const assignmentsB = new AssignmentCommands(storeB, {
            idGenerator: createIds("e2e-rls-assign-b"),
          });
          const queriesA = new GrantQueries(storeA);
          const queriesB = new GrantQueries(storeB);
          const policyQueriesA = new PolicyQueries(storeA);
          const policyQueriesB = new PolicyQueries(storeB);
          const grantsA = new GrantCommands(storeA, {
            idGenerator: createIds("e2e-rls-grant-a"),
            clock: fixedClock("2026-09-01T10:00:00.000Z"),
          });
          const grantsB = new GrantCommands(storeB, {
            idGenerator: createIds("e2e-rls-grant-b"),
            clock: fixedClock("2026-09-01T10:00:00.000Z"),
          });

          await policiesA.createPolicy(policyInput({ id: "e2e-rls-policy", name: "Policy A" }));
          await policiesB.createPolicy(policyInput({ id: "e2e-rls-policy", name: "Policy B" }));
          await policiesA.createPolicySnapshot({
            policyId: "e2e-rls-policy",
            tracking: "quantity",
          });
          await policiesB.createPolicySnapshot({
            policyId: "e2e-rls-policy",
            tracking: "quantity",
          });
          await assignmentsA.assignPolicy({
            id: "e2e-rls-assign",
            policyId: "e2e-rls-policy",
            sellableId: "e2e-rls-sellable",
          });
          await assignmentsB.assignPolicy({
            id: "e2e-rls-assign",
            policyId: "e2e-rls-policy",
            sellableId: "e2e-rls-sellable",
          });
          const manualBase = (quantity, key) => ({
            id: "e2e-rls-grant",
            direction: "issued",
            subject: quantitySubject("e2e-rls-sellable", quantity),
            counterpartyId: "e2e-rls-cp",
            snapshot: policyRef("e2e-rls-policy"),
            actorId: "e2e-rls-actor",
            reason: "e2e-rls manual",
            idempotencyKey: key,
            recordedAt: "2026-09-01T10:00:00.000Z",
          });
          await grantsA.registerManualGrant(manualBase("2", "e2e-rls-manual-key"));
          await grantsB.registerManualGrant(manualBase("3", "e2e-rls-manual-key"));
          await grantsA.registerManualGrant({
            ...manualBase("5", "e2e-rls-only-a-key"),
            id: "e2e-rls-only-a",
          });

          const commandsA = new WarrantyFactCommands(storeA, {
            idGenerator: createIds("e2e-rls-a-inbox"),
            clock: fixedClock("2026-04-01T10:10:00.000Z"),
          });
          const commandsB = new WarrantyFactCommands(storeB, {
            idGenerator: createIds("e2e-rls-b-inbox"),
            clock: fixedClock("2026-04-01T10:10:00.000Z"),
          });
          const inboxA = await commandsA.consumeBillingFact(
            quantityDeliveryEnvelope({}, { companyId: companyA, messageId: "e2e-rls-message" }),
          );
          const inboxB = await commandsB.consumeBillingFact(
            quantityDeliveryEnvelope({}, { companyId: companyB, messageId: "e2e-rls-message" }),
          );
          assert.equal(inboxA.outcome, "grant");
          assert.equal(inboxB.outcome, "grant");
          assert.notEqual(inboxA.grantId, inboxB.grantId);

          const outboxIds = async (companyId) =>
            (
              await admin.query(
                "select id from warranty.outbox_message where company_id = $1 order by id",
                [companyId],
              )
            ).rows.map((row) => row.id);
          const idsA = await outboxIds(companyA);
          const idsB = await outboxIds(companyB);
          assert.equal(idsA.length, 3);
          assert.equal(idsB.length, 2);
          for (const id of idsA) {
            await storeA.run(scopeA, () =>
              storeA.outbox.addDelivery({ messageId: id, consumer: "e2e-rls-consumer" }),
            );
          }
          for (const id of idsB) {
            await storeB.run(scopeB, () =>
              storeB.outbox.addDelivery({ messageId: id, consumer: "e2e-rls-consumer" }),
            );
          }
          const claimedA = await storeA.run(scopeA, () =>
            storeA.outbox.claim({
              consumer: "e2e-rls-consumer",
              worker: "e2e-rls-worker-a",
              limit: 10,
              leaseMs: 60_000,
              maxAttempts: 3,
            }),
          );
          const claimedB = await storeB.run(scopeB, () =>
            storeB.outbox.claim({
              consumer: "e2e-rls-consumer",
              worker: "e2e-rls-worker-b",
              limit: 10,
              leaseMs: 60_000,
              maxAttempts: 3,
            }),
          );
          assert.equal(claimedA.length, 3);
          assert.ok(claimedA.every((delivery) => delivery.companyId === companyA));
          assert.equal(claimedB.length, 2);
          assert.ok(claimedB.every((delivery) => delivery.companyId === companyB));

          // Alternancia sobre la misma conexion del pool (max: 1).
          assert.deepEqual(
            (await policyQueriesA.listPolicies()).map((policy) => policy.name),
            ["Policy A"],
          );
          assert.deepEqual(
            (await policyQueriesB.listPolicies()).map((policy) => policy.name),
            ["Policy B"],
          );
          assert.deepEqual(
            (await policyQueriesA.listPolicies()).map((policy) => policy.name),
            ["Policy A"],
          );
          assert.equal(
            (
              await policyQueriesA.getPolicySnapshot({
                policyId: "e2e-rls-policy",
                policyVersion: 1,
                tracking: "quantity",
              })
            ).name,
            "Policy A",
          );
          assert.equal(
            (
              await policyQueriesB.getPolicySnapshot({
                policyId: "e2e-rls-policy",
                policyVersion: 1,
                tracking: "quantity",
              })
            ).name,
            "Policy B",
          );
          assert.equal((await queriesA.getGrant("e2e-rls-grant")).subject.quantity, "2");
          assert.equal((await queriesB.getGrant("e2e-rls-grant")).subject.quantity, "3");
          assert.equal((await queriesA.getGrant("e2e-rls-only-a")).subject.quantity, "5");
          assert.equal(await queriesB.getGrant("e2e-rls-only-a"), null);
          assert.equal((await queriesA.getGrant("e2e-rls-grant")).id, "e2e-rls-grant");
          assert.equal((await queriesA.getGrant(inboxA.grantId)) !== null, true);
          assert.equal(await queriesB.getGrant(inboxA.grantId), null);
          const storedInboxA = await storeA.inbox.find({
            producer: "billing",
            consumer: "warranty",
            messageId: "e2e-rls-message",
          });
          const storedInboxB = await storeB.inbox.find({
            producer: "billing",
            consumer: "warranty",
            messageId: "e2e-rls-message",
          });
          assert.deepEqual(storedInboxA.result, inboxA);
          assert.deepEqual(storedInboxB.result, inboxB);

          const probe = await app.connect();
          try {
            for (const table of [
              "policies",
              "policy_assignments",
              "policy_snapshots",
              "grants",
              "grant_evidence",
              "grant_activations",
              "grant_date_corrections",
              "grant_cancellations",
              "idempotency_keys",
              "inbox_message",
              "grant_invoice_slices",
              "outbox_message",
              "outbox_delivery",
            ]) {
              const counted = await probe.query(
                `select count(*)::int as count from warranty.${table}`,
              );
              assert.equal(counted.rows[0].count, 0, `${table} without context`);
            }
            const noContextPolicyInsert = `insert into warranty.policies
              (company_id, id, name, direction, starts_on, term_length, term_unit, coverage,
               replacement_policy, active, version)
              values ('e2e-rls-a', 'e2e-rls-noctx-policy', 'No ctx', 'issued', 'invoice', 12,
                      'month', '{"description":"Base"}'::jsonb, 'remaining', true, 1)`;
            await assert.rejects(
              probe.query(noContextPolicyInsert),
              (error) => error.code === "42501",
            );
            const noContextGrantInsert = `insert into warranty.grants
              (company_id, id, direction, subject_kind, sellable_id, unit_id, quantity,
               counterparty_id, snapshot, origin, starts_on, recorded_at)
              values ('e2e-rls-a', 'e2e-rls-noctx-grant', 'issued', 'quantity', 'e2e-rls-sellable',
                      null, '1', 'e2e-rls-cp', '{}'::jsonb, 'manual', 'manual', now())`;
            await assert.rejects(
              probe.query(noContextGrantInsert),
              (error) => error.code === "42501",
            );
            const noContextInboxInsert = `insert into warranty.inbox_message
              (company_id, producer, consumer, message_id, topic, payload_version,
               payload_fingerprint, status, result, received_at, processed_at)
              values ('e2e-rls-a', 'billing', 'warranty', 'e2e-rls-noctx-inbox',
                      'billing.warranty-grant-requested', 1, $1, 'processed',
                      '{"outcome":"grant","grantId":"x"}'::jsonb, now(), now())`;
            await assert.rejects(
              probe.query(noContextInboxInsert, ["a".repeat(64)]),
              (error) => error.code === "42501",
            );
            const noContextOutboxInsert = `insert into warranty.outbox_message
              (company_id, producer, id, topic, aggregate_id, payload, idempotency_key)
              values ('e2e-rls-a', 'warranty', 'e2e-rls-noctx-outbox', 'warranty.test-event',
                      'agg', '{"payloadVersion":1}'::jsonb, 'e2e-rls-noctx-key')`;
            await assert.rejects(
              probe.query(noContextOutboxInsert),
              (error) => error.code === "42501",
            );
          } finally {
            probe.release();
          }

          await withCompany(app, companyA, async (client) => {
            const crossPolicyInsert = `insert into warranty.policies
              (company_id, id, name, direction, starts_on, term_length, term_unit, coverage,
               replacement_policy, active, version)
              values ($1, 'e2e-rls-cross-policy', 'Cross', 'issued', 'invoice', 12, 'month',
                      '{"description":"Base"}'::jsonb, 'remaining', true, 1)`;
            await expectSqlError(
              client,
              crossPolicyInsert,
              [companyB],
              (error) => error.code === "42501",
            );
            const crossGrantInsert = `insert into warranty.grants
              (company_id, id, direction, subject_kind, sellable_id, unit_id, quantity,
               counterparty_id, snapshot, origin, starts_on, recorded_at)
              values ($1, 'e2e-rls-cross-grant', 'issued', 'quantity', 'e2e-rls-sellable', null,
                      '1', 'e2e-rls-cp', '{}'::jsonb, 'manual', 'manual', now())`;
            await expectSqlError(
              client,
              crossGrantInsert,
              [companyB],
              (error) => error.code === "42501",
            );
            const crossInboxInsert = `insert into warranty.inbox_message
              (company_id, producer, consumer, message_id, topic, payload_version,
               payload_fingerprint, status, result, received_at, processed_at)
              values ($1, 'billing', 'warranty', 'e2e-rls-cross-inbox',
                      'billing.warranty-grant-requested', 1, $2, 'processed',
                      '{"outcome":"grant","grantId":"x"}'::jsonb, now(), now())`;
            await expectSqlError(
              client,
              crossInboxInsert,
              [companyB, "b".repeat(64)],
              (error) => error.code === "42501",
            );
            const crossOutboxInsert = `insert into warranty.outbox_message
              (company_id, producer, id, topic, aggregate_id, payload, idempotency_key)
              values ($1, 'warranty', 'e2e-rls-cross-outbox', 'warranty.test-event', 'agg',
                      '{"payloadVersion":1}'::jsonb, 'e2e-rls-cross-key')`;
            await expectSqlError(
              client,
              crossOutboxInsert,
              [companyB],
              (error) => error.code === "42501",
            );
          });

          const role = await admin.query(
            "select rolbypassrls, rolsuper from pg_roles where rolname = $1",
            [appRole],
          );
          assert.equal(role.rows[0].rolbypassrls, false);
          assert.equal(role.rows[0].rolsuper, false);
          for (const table of [
            "policies",
            "grants",
            "inbox_message",
            "outbox_message",
            "outbox_delivery",
          ]) {
            const owner = await admin.query(
              "select tableowner from pg_tables where schemaname = 'warranty' and tablename = $1",
              [table],
            );
            assert.notEqual(owner.rows[0].tableowner, appRole);
          }

          const coordinatorRole = await admin.query(
            `select rolbypassrls, rolsuper, rolcanlogin
               from pg_roles where rolname = 'erp_outbox_coordinator'`,
          );
          assert.deepEqual(coordinatorRole.rows[0], {
            rolbypassrls: false,
            rolsuper: false,
            rolcanlogin: false,
          });
          const expectedMessages = await admin.query(
            `select company_id, id from warranty.outbox_message
              where company_id = any($1::text[]) order by company_id, id`,
            [[companyA, companyB]],
          );
          const expectedDeliveries = await admin.query(
            `select company_id, producer, message_id, consumer from warranty.outbox_delivery
              where company_id = any($1::text[]) order by company_id, message_id, consumer`,
            [[companyA, companyB]],
          );
          const coordinator = await admin.connect();
          try {
            await coordinator.query("begin");
            await coordinator.query("set local role erp_outbox_coordinator");
            const current = await coordinator.query("select current_user as role");
            assert.equal(current.rows[0].role, "erp_outbox_coordinator");
            const messages = await coordinator.query(
              `select company_id, id from warranty.outbox_message
                where company_id = any($1::text[]) order by company_id, id`,
              [[companyA, companyB]],
            );
            assert.deepEqual(messages.rows, expectedMessages.rows);
            assert.deepEqual(
              messages.rows
                .map((row) => row.company_id)
                .filter((id, index, list) => list.indexOf(id) === index),
              [companyA, companyB],
            );
            const deliveries = await coordinator.query(
              `select company_id, producer, message_id, consumer from warranty.outbox_delivery
                where company_id = any($1::text[]) order by company_id, message_id, consumer`,
              [[companyA, companyB]],
            );
            assert.deepEqual(deliveries.rows, expectedDeliveries.rows);
            await coordinator.query("commit");
          } finally {
            coordinator.release();
          }
        },
      );

      await t.test(
        "outbox E2E: grant events, lease claim/ack, cancel replay/conflict and no Billing import",
        async () => {
          const company = "e2e-outbox";
          const scope = new CompanyScope(company, "e2e-outbox-actor");
          const store = new PostgresWarrantyPolicyStore(app, scope);
          const grants = new GrantCommands(store, {
            idGenerator: createIds("e2e-out-grant-id"),
            clock: fixedClock("2026-08-01T10:00:00.000Z"),
          });
          const queries = new GrantQueries(store);

          const grant = await grants.registerCustomGrant({
            id: "e2e-out-grant",
            direction: "issued",
            subject: quantitySubject("e2e-out-sellable", "1"),
            counterpartyId: "e2e-out-cp",
            snapshot: customSnapshot({ term: { length: 1, unit: "month" } }),
            actorId: "e2e-out-register-actor",
            reason: "e2e-out register reason",
            idempotencyKey: "e2e-out-register-key",
            recordedAt: "2026-08-01T10:00:00.000Z",
          });
          const activated = await grants.activateGrant({
            grantId: grant.id,
            startsAt: "2026-08-05T00:00:00.000Z",
            actorId: "e2e-out-activate-actor",
            reason: "e2e-out activate reason",
            idempotencyKey: "e2e-out-activate-key",
            recordedAt: "2026-08-01T11:00:00.000Z",
          });
          assert.equal(activated.startsAt, "2026-08-05T00:00:00.000Z");
          assert.equal(activated.endsAt, "2026-09-05T00:00:00.000Z");
          assert.equal(
            (
              await queries.getCoverage({
                grantId: grant.id,
                at: "2026-08-06T00:00:00.000Z",
              })
            ).status,
            "active",
          );
          const cancelled = await grants.cancelGrant({
            grantId: grant.id,
            actorId: "e2e-out-cancel-actor",
            reason: "e2e-out cancel reason",
            idempotencyKey: "e2e-out-cancel-key",
            recordedAt: "2026-08-10T00:00:00.000Z",
          });
          assert.equal(cancelled.status, "cancelled");

          const rows = async () =>
            (
              await admin.query(
                `select id, topic, aggregate_id, idempotency_key, payload, status
                   from warranty.outbox_message
                  where company_id = $1 and aggregate_id = $2
                  order by id`,
                [company, grant.id],
              )
            ).rows;
          let events = await rows();
          assert.equal(events.length, 3);
          const byTopic = new Map(events.map((row) => [row.topic, row]));
          assert.deepEqual([...byTopic.keys()].toSorted(), [
            "warranty.grant-activated",
            "warranty.grant-cancelled",
            "warranty.grant-registered",
          ]);
          const activationId = activated.history.activations[0].id;
          const cancellationId = cancelled.history.cancellation.id;
          for (const event of events) {
            assert.equal(event.aggregate_id, grant.id);
            assert.equal(event.payload.payloadVersion, 1);
          }
          const registeredEvent = byTopic.get("warranty.grant-registered");
          assert.equal(registeredEvent.id, "grant-registered:e2e-out-grant");
          assert.equal(registeredEvent.idempotency_key, "grant:e2e-out-grant:registered");
          assert.equal(Object.hasOwn(registeredEvent.payload, "snapshot"), false);
          const activatedEvent = byTopic.get("warranty.grant-activated");
          assert.equal(activatedEvent.id, `grant-activated:e2e-out-grant:${activationId}`);
          assert.equal(
            activatedEvent.idempotency_key,
            `grant:e2e-out-grant:activated:${activationId}`,
          );
          const activatedPayload = activatedEvent.payload;
          assert.equal(activatedPayload.grantId, "e2e-out-grant");
          assert.equal(activatedPayload.trigger, "manual");
          assert.equal(activatedPayload.startsAt, "2026-08-05T00:00:00.000Z");
          assert.equal(activatedPayload.endsAt, "2026-09-05T00:00:00.000Z");
          const cancelledEvent = byTopic.get("warranty.grant-cancelled");
          assert.equal(cancelledEvent.id, `grant-cancelled:e2e-out-grant:${cancellationId}`);
          assert.equal(
            cancelledEvent.idempotency_key,
            `grant:e2e-out-grant:cancelled:${cancellationId}`,
          );
          assert.equal(cancelledEvent.payload.payloadVersion, 1);
          assert.equal(cancelledEvent.payload.grantId, "e2e-out-grant");
          assert.equal(cancelledEvent.payload.cancellationId, cancellationId);
          assert.equal(cancelledEvent.payload.actorId, "e2e-out-cancel-actor");
          assert.equal(cancelledEvent.payload.reason, "e2e-out cancel reason");

          const cancelledReplay = await grants.cancelGrant({
            grantId: grant.id,
            actorId: "e2e-out-cancel-actor",
            reason: "e2e-out cancel reason",
            idempotencyKey: "e2e-out-cancel-key",
            recordedAt: "2026-08-11T00:00:00.000Z",
          });
          assert.deepEqual(cancelledReplay, cancelled);
          const cancelConflict = await rejection(
            grants.cancelGrant({
              grantId: grant.id,
              actorId: "e2e-out-cancel-actor",
              reason: "e2e-out different reason",
              idempotencyKey: "e2e-out-cancel-key",
              recordedAt: "2026-08-11T00:00:00.000Z",
            }),
          );
          assert.equal(cancelConflict.name, "IdempotencyKeyConflictError");
          assert.equal(cancelConflict.code, "IDEMPOTENCY_KEY_CONFLICT");
          const cancelAgain = await rejection(
            grants.cancelGrant({
              grantId: grant.id,
              actorId: "e2e-out-cancel-actor",
              reason: "e2e-out another reason",
              idempotencyKey: "e2e-out-cancel-key-2",
              recordedAt: "2026-08-12T00:00:00.000Z",
            }),
          );
          assert.equal(cancelAgain.name, "GrantAlreadyCancelledError");
          events = await rows();
          assert.equal(events.length, 3);
          assert.equal(
            events.filter((event) => event.topic === "warranty.grant-cancelled").length,
            1,
          );

          const invalidEnqueue = await rejection(
            store.run(scope, () =>
              store.outbox.enqueue({
                id: "e2e-out-missing-version",
                topic: "warranty.test-event",
                aggregateId: grant.id,
                idempotencyKey: "e2e-out-missing-version",
                payload: { id: "no-version" },
              }),
            ),
          );
          assert.equal(invalidEnqueue.name, "InvalidOutboxPayloadError");
          assert.equal(invalidEnqueue.code, "INVALID_OUTBOX_PAYLOAD");
          assert.equal((await rows()).length, 3);
          assert.equal(
            (
              await admin.query(
                "select count(*)::int as count from warranty.outbox_message where company_id = $1",
                [company],
              )
            ).rows[0].count,
            3,
          );

          for (const event of events) {
            await store.run(scope, () =>
              store.outbox.addDelivery({
                messageId: event.id,
                consumer: "e2e-ledger",
              }),
            );
          }
          const claimStarted = Date.now();
          const claimed = await store.run(scope, () =>
            store.outbox.claim({
              consumer: "e2e-ledger",
              worker: "e2e-outbox-worker",
              limit: 10,
              leaseMs: 60_000,
              maxAttempts: 3,
            }),
          );
          assert.equal(claimed.length, 3);
          assert.deepEqual(claimed.map((delivery) => delivery.topic).toSorted(), [
            "warranty.grant-activated",
            "warranty.grant-cancelled",
            "warranty.grant-registered",
          ]);
          for (const delivery of claimed) {
            assert.equal(delivery.producer, "warranty");
            assert.equal(delivery.companyId, company);
            assert.equal(delivery.consumer, "e2e-ledger");
            assert.equal(delivery.attempts, 1);
            assert.match(delivery.claimId, /^[0-9a-f-]{36}$/);
            assert.ok(delivery.lockedUntil.getTime() > claimStarted);
            assert.equal(delivery.payload.payloadVersion, 1);
          }
          for (const delivery of claimed) {
            assert.equal(
              await store.run(scope, () =>
                store.outbox.markDone({
                  messageId: delivery.messageId,
                  consumer: delivery.consumer,
                  claimId: delivery.claimId,
                }),
              ),
              true,
            );
          }
          assert.deepEqual(
            await store.run(scope, () =>
              store.outbox.claim({
                consumer: "e2e-ledger",
                worker: "e2e-outbox-worker-2",
                limit: 10,
                leaseMs: 60_000,
                maxAttempts: 3,
              }),
            ),
            [],
          );
          assert.equal(
            await store.run(scope, () =>
              store.outbox.markDone({
                messageId: claimed[0].messageId,
                consumer: claimed[0].consumer,
                claimId: claimed[0].claimId,
              }),
            ),
            false,
          );
          const parentStatuses = await admin.query(
            `select status from warranty.outbox_message
              where company_id = $1 and aggregate_id = $2
              order by id`,
            [company, grant.id],
          );
          assert.deepEqual(parentStatuses.rows, [
            { status: "done" },
            { status: "done" },
            { status: "done" },
          ]);
          const deliveryStatuses = await admin.query(
            `select status from warranty.outbox_delivery
              where company_id = $1 and message_id = any($2::text[])
              order by message_id`,
            [company, events.map((event) => event.id)],
          );
          assert.deepEqual(deliveryStatuses.rows, [
            { status: "done" },
            { status: "done" },
            { status: "done" },
          ]);

          // Sin importar Billing: dependencias e imports de los fuentes de warranty no lo nombran.
          const packageFiles = [
            fileURLToPath(new URL("../package.json", import.meta.url)),
            fileURLToPath(new URL("../../core/package.json", import.meta.url)),
          ];
          for (const packageFile of packageFiles) {
            const manifest = JSON.parse(readFileSync(packageFile, "utf8"));
            for (const dependency of [
              ...Object.keys(manifest.dependencies ?? {}),
              ...Object.keys(manifest.devDependencies ?? {}),
            ]) {
              assert.equal(dependency.includes("billing"), false, dependency);
            }
          }
          const forbiddenImport =
            /(@pazos-dev\/billing|engines\/billing|["'](?:\.\.\/)+billing\/)/i;
          const sourceFiles = [
            ...listSourceFiles(fileURLToPath(new URL("../src", import.meta.url))),
            ...listSourceFiles(fileURLToPath(new URL("../../core/src", import.meta.url))),
          ];
          assert.ok(sourceFiles.length > 0);
          for (const sourceFile of sourceFiles) {
            assert.equal(forbiddenImport.test(readFileSync(sourceFile, "utf8")), false, sourceFile);
          }
        },
      );

      await t.test("calendar edge: leap/month clamp and expiry around activation", async () => {
        const company = "e2e-calendar";
        const scope = new CompanyScope(company, "e2e-calendar-actor");
        const store = new PostgresWarrantyPolicyStore(app, scope);
        const policies = new PolicyCommands(store, { idGenerator: createIds("e2e-cal-policy") });
        const grants = new GrantCommands(store, {
          idGenerator: createIds("e2e-cal-grant"),
          clock: fixedClock("2024-01-31T10:20:30.400Z"),
        });
        const queries = new GrantQueries(store);

        await policies.createPolicy(
          policyInput({
            id: "e2e-cal-policy",
            name: "Monthly clamp",
            startsOn: "delivery",
            term: { length: 1, unit: "month" },
          }),
        );
        await policies.createPolicySnapshot({
          policyId: "e2e-cal-policy",
          tracking: "quantity",
        });

        const leap = await grants.registerGrant({
          id: "e2e-cal-leap",
          direction: "issued",
          subject: quantitySubject("e2e-cal-sellable", "1"),
          counterpartyId: "e2e-cal-cp",
          snapshot: policyRef("e2e-cal-policy"),
          sourceFact: {
            producer: "billing",
            factKind: "product-delivery",
            factId: "e2e-cal-fact-leap",
            sourceDocumentId: "e2e-cal-doc-leap",
            sourceLineId: "line-1",
          },
          recordedAt: "2024-01-31T10:20:30.400Z",
          occurredAt: "2024-01-31T10:20:30.400Z",
          startsAt: "2024-01-31T10:20:30.400Z",
        });
        assert.equal(leap.startsAt, "2024-01-31T10:20:30.400Z");
        assert.equal(leap.endsAt, "2024-02-29T10:20:30.400Z");
        assert.equal(
          (
            await queries.getCoverage({
              grantId: leap.id,
              at: "2024-01-31T10:20:30.399Z",
            })
          ).status,
          "pending",
        );
        assert.equal(
          (
            await queries.getCoverage({
              grantId: leap.id,
              at: "2024-02-29T10:20:30.399Z",
            })
          ).status,
          "active",
        );
        assert.equal(
          (
            await queries.getCoverage({
              grantId: leap.id,
              at: "2024-02-29T10:20:30.400Z",
            })
          ).status,
          "expired",
        );

        const pending = await grants.registerGrant({
          id: "e2e-cal-pending",
          direction: "issued",
          subject: quantitySubject("e2e-cal-sellable", "1"),
          counterpartyId: "e2e-cal-cp",
          snapshot: policyRef("e2e-cal-policy"),
          sourceFact: {
            producer: "billing",
            factKind: "product-delivery",
            factId: "e2e-cal-fact-pending",
            sourceDocumentId: "e2e-cal-doc-pending",
            sourceLineId: "line-1",
          },
          recordedAt: "2024-01-31T00:00:00.000Z",
        });
        assert.equal(pending.startsAt, undefined);
        assert.equal(pending.endsAt, undefined);
        assert.equal(
          (
            await queries.getCoverage({
              grantId: pending.id,
              at: "2024-02-01T00:00:00.000Z",
            })
          ).status,
          "pending",
        );
        const nondated = await grants.registerGrant({
          id: "e2e-cal-nonleap",
          direction: "issued",
          subject: quantitySubject("e2e-cal-sellable", "1"),
          counterpartyId: "e2e-cal-cp",
          snapshot: policyRef("e2e-cal-policy"),
          sourceFact: {
            producer: "billing",
            factKind: "product-delivery",
            factId: "e2e-cal-fact-nonleap",
            sourceDocumentId: "e2e-cal-doc-nonleap",
            sourceLineId: "line-1",
          },
          recordedAt: "2023-01-31T00:00:00.000Z",
        });
        const activated = await grants.activateGrant({
          grantId: nondated.id,
          startsAt: "2023-01-31T10:20:30.400Z",
          idempotencyKey: "e2e-cal-activate",
          recordedAt: "2023-01-31T00:00:00.000Z",
        });
        assert.equal(activated.startsAt, "2023-01-31T10:20:30.400Z");
        assert.equal(activated.endsAt, "2023-02-28T10:20:30.400Z");
        assert.equal(
          (
            await queries.getCoverage({
              grantId: nondated.id,
              at: "2023-02-28T10:20:30.399Z",
            })
          ).status,
          "active",
        );
        assert.equal(
          (
            await queries.getCoverage({
              grantId: nondated.id,
              at: "2023-02-28T10:20:30.400Z",
            })
          ).status,
          "expired",
        );
      });
    },
    { max: 1 },
  );
});
