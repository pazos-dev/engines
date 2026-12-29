import test from "node:test";
import assert from "node:assert/strict";
import {
  CompanyScope,
  GrantCommands,
  GrantQueries,
  InMemoryWarrantyPolicyStore,
  PolicyCommands,
} from "../../core/dist/internal.js";
import { PostgresWarrantyPolicyStore } from "../dist/index.js";
import { appRole, withDatabase } from "./support/database.mjs";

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
  return { now: () => new Date(iso) };
}

function createPolicyInput(overrides = {}) {
  return {
    name: "Standard 12 months",
    description: "Cobertura base",
    direction: "issued",
    startsOn: "invoice",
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

async function rejection(promise) {
  try {
    await promise;
    return { name: "resolved" };
  } catch (error) {
    return {
      name: error instanceof Error ? error.name : "unknown",
      code: typeof error?.code === "string" ? error.code : null,
    };
  }
}

function quantitySubject(overrides = {}) {
  return {
    kind: "quantity",
    sellableId: "sellable-1",
    quantity: "2.50",
    physicalReferences: [{ type: "serial", value: "  A-1  " }],
    ...overrides,
  };
}

function unitSubject(unitId) {
  return { kind: "unit", sellableId: "sellable-1", unitId, physicalReferences: [] };
}

function policyRef(policyId, tracking = "quantity", policyVersion = 1) {
  return { source: "policy", policyId, policyVersion, tracking };
}

function customSnapshot(overrides = {}) {
  return {
    source: "custom",
    name: "Custom 6 months",
    description: "Condiciones puntuales",
    startsOn: "manual",
    term: { length: 6, unit: "month" },
    coverage: { description: "Cobertura a medida", inclusions: ["Mano de obra"] },
    replacementPolicy: "manual",
    tracking: "quantity",
    ...overrides,
  };
}

async function parityScenario(store) {
  const policies = new PolicyCommands(store, { idGenerator: createIds("policy") });
  const grants = new GrantCommands(store, {
    idGenerator: createIds("grant"),
    clock: fixedClock(),
  });
  const queries = new GrantQueries(store);

  await policies.createPolicy(createPolicyInput({ id: "policy-quantity" }));
  await policies.createPolicySnapshot({ policyId: "policy-quantity", tracking: "quantity" });
  await policies.createPolicy(createPolicyInput({ id: "policy-unit-issued", name: "Issued unit" }));
  await policies.createPolicySnapshot({ policyId: "policy-unit-issued", tracking: "unit" });
  await policies.createPolicy(
    createPolicyInput({
      id: "policy-unit-received",
      name: "Received unit",
      direction: "received",
    }),
  );
  await policies.createPolicySnapshot({ policyId: "policy-unit-received", tracking: "unit" });

  const billingInput = {
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot: policyRef("policy-quantity"),
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "fact-1",
      sourceDocumentId: "doc-1",
      sourceLineId: "line-1",
    },
    recordedAt: "2026-05-01T10:00:00.000Z",
    evidence: [
      {
        documentId: "evidence-1",
        kind: "purchase-proof",
        description: "Factura",
        addedAt: "2026-05-01T09:00:00.000Z",
        actorId: "actor-evidence",
      },
    ],
  };
  const billing = await grants.registerGrant(billingInput);
  const billingReplay = await grants.registerGrant({
    ...billingInput,
    recordedAt: "2026-05-02T10:00:00.000Z",
  });
  const partial = await grants.registerGrant({
    ...billingInput,
    id: undefined,
    sourceFact: { ...billingInput.sourceFact, sourceLineId: "line-2" },
  });
  const billingConflict = await rejection(
    grants.registerGrant({
      ...billingInput,
      subject: quantitySubject({ quantity: "9" }),
    }),
  );

  const unitIssued = await grants.registerGrant({
    direction: "issued",
    subject: unitSubject("unit-1"),
    counterpartyId: "counterparty-1",
    snapshot: policyRef("policy-unit-issued", "unit"),
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "unit-delivery-1",
      sourceDocumentId: "doc-unit",
      sourceLineId: "line-1",
    },
  });
  const unitReceived = await grants.registerGrant({
    direction: "received",
    subject: unitSubject("unit-1"),
    counterpartyId: "counterparty-2",
    snapshot: policyRef("policy-unit-received", "unit"),
    sourceFact: {
      producer: "billing",
      factKind: "goods-receipt",
      factId: "unit-receipt-1",
      sourceDocumentId: "doc-unit",
      sourceLineId: "line-1",
    },
  });
  const unitOther = await grants.registerGrant({
    direction: "issued",
    subject: unitSubject("unit-2"),
    counterpartyId: "counterparty-1",
    snapshot: policyRef("policy-unit-issued", "unit"),
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "unit-delivery-1",
      sourceDocumentId: "doc-unit",
      sourceLineId: "line-1",
    },
  });

  const manualInput = {
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot: policyRef("policy-quantity"),
    actorId: "actor-manual",
    reason: "Alta manual autorizada",
    idempotencyKey: "manual-key-1",
  };
  const manual = await grants.registerManualGrant(manualInput);
  const manualReplay = await grants.registerManualGrant({
    ...manualInput,
    recordedAt: "2026-05-03T10:00:00.000Z",
  });
  const manualConflict = await rejection(
    grants.registerManualGrant({
      ...manualInput,
      subject: quantitySubject({ quantity: "1" }),
    }),
  );

  const custom = await grants.registerCustomGrant({
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot: customSnapshot(),
    actorId: "actor-custom",
    reason: "Condiciones negociadas",
    idempotencyKey: "custom-key-1",
  });

  const importInput = {
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot: policyRef("policy-quantity"),
    actorId: "actor-import",
    reason: "Migracion historica",
    sourceFact: {
      producer: "host-import",
      factKind: "historical-order",
      factId: "order-1",
      sourceDocumentId: "doc-old-1",
      sourceLineId: "line-1",
    },
    recordedAt: "2026-06-01T00:00:00.000Z",
    occurredAt: "2024-01-15T00:00:00.000Z",
    startsAt: "2024-01-15T00:00:00.000Z",
    historicalState: "expired",
    historicalFactVerified: true,
  };
  const imported = await grants.importGrant(importInput);
  const importReplay = await grants.importGrant({
    ...importInput,
    recordedAt: "2026-07-01T00:00:00.000Z",
  });
  const importUnverified = await rejection(
    grants.importGrant({
      ...importInput,
      sourceFact: { ...importInput.sourceFact, factId: "order-unverified" },
      historicalFactVerified: false,
    }),
  );

  const withEvidence = await grants.addEvidence({
    grantId: billing.id,
    documentId: "evidence-2",
    kind: "photo",
    addedAt: "2026-05-02T09:00:00.000Z",
    actorId: "actor-evidence-2",
  });
  const duplicateEvidence = await rejection(
    grants.addEvidence({
      grantId: billing.id,
      documentId: "evidence-2",
      kind: "photo",
      addedAt: "2026-05-02T09:00:00.000Z",
      actorId: "actor-evidence-2",
    }),
  );
  const removedEvidence = await grants.removeEvidence({
    grantId: billing.id,
    documentId: "evidence-1",
    actorId: "actor-remove",
    reason: "Documento equivocado",
    removedAt: "2026-05-03T09:00:00.000Z",
  });
  const removeMissing = await rejection(
    grants.removeEvidence({
      grantId: billing.id,
      documentId: "evidence-1",
      actorId: "actor-remove",
      reason: "Repetido",
    }),
  );

  return {
    billing,
    billingReplay,
    partial,
    billingConflict,
    unitIssued,
    unitReceived,
    unitOther,
    manual,
    manualReplay,
    manualConflict,
    custom,
    imported,
    importReplay,
    importUnverified,
    withEvidence,
    duplicateEvidence,
    removedEvidence,
    removeMissing,
    fetched: await queries.getGrant(billing.id),
    missing: await queries.getGrant("missing"),
    listAll: await queries.listGrants(),
    listUnit: await queries.listGrants({ unitId: "unit-1" }),
    listOrigin: await queries.listGrants({ origin: "manual" }),
    listSource: await queries.listGrants({ sourceDocumentId: "doc-1" }),
    listReference: await queries.listGrants({
      physicalReference: { type: "serial", value: "  A-1  " },
    }),
    byUnit: await queries.findGrantsByUnit("unit-1"),
  };
}

test("repository: Postgres matches memory for grants, evidence, imports and idempotency", async () => {
  const memoryScope = new CompanyScope("company-a", "actor-1");
  const memory = await parityScenario(new InMemoryWarrantyPolicyStore(memoryScope));

  await withDatabase(async (_admin, app) => {
    const postgresScope = new CompanyScope("company-a", "actor-1");
    const postgres = await parityScenario(new PostgresWarrantyPolicyStore(app, postgresScope));
    assert.deepEqual(postgres, memory);
    assert.equal(postgres.billing.id, postgres.billingReplay.id);
    assert.equal(postgres.billingConflict.name, "IdempotencyKeyConflictError");
    assert.equal(postgres.billingConflict.code, "IDEMPOTENCY_KEY_CONFLICT");
    assert.equal(postgres.imported.recordedAt, "2026-06-01T00:00:00.000Z");
    assert.equal(postgres.imported.occurredAt, "2024-01-15T00:00:00.000Z");
    assert.equal(postgres.importUnverified.name, "GrantHistoricalFactNotVerifiedError");
    assert.deepEqual(
      postgres.withEvidence.evidence.map((item) => item.documentId),
      ["evidence-1", "evidence-2"],
    );
    assert.deepEqual(
      postgres.removedEvidence.evidence.map((item) => item.documentId),
      ["evidence-2"],
    );
    assert.equal(postgres.duplicateEvidence.name, "DuplicateGrantEvidenceError");
    assert.equal(postgres.removeMissing.name, "GrantEvidenceNotFoundError");
    assert.equal(postgres.byUnit.length, 2);
  });
});

test("repository: rejected unit of work rolls back grants, evidence and idempotency keys", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const policies = new PolicyCommands(store, { idGenerator: createIds("policy") });
    const grants = new GrantCommands(store, {
      idGenerator: createIds("grant"),
      clock: fixedClock(),
    });
    const queries = new GrantQueries(store);
    await policies.createPolicy(createPolicyInput({ id: "policy-rollback" }));
    await policies.createPolicySnapshot({ policyId: "policy-rollback", tracking: "quantity" });

    const sourceFact = {
      producer: "billing",
      factKind: "product-delivery",
      factId: "rollback-fact",
      sourceDocumentId: "doc-rollback",
      sourceLineId: "line-1",
    };
    let failedBillingId;
    await assert.rejects(
      store.run(scope, async () => {
        const inside = await grants.registerGrant({
          direction: "issued",
          subject: quantitySubject(),
          counterpartyId: "counterparty-1",
          snapshot: policyRef("policy-rollback"),
          sourceFact,
          evidence: [
            {
              documentId: "doc-evidence-rollback",
              kind: "photo",
              addedAt: "2026-05-01T09:00:00.000Z",
              actorId: "actor-1",
            },
          ],
        });
        failedBillingId = inside.id;
        throw new Error("force rollback");
      }),
      /force rollback/,
    );
    assert.equal(await queries.getGrant(failedBillingId), null);
    const retriedBilling = await grants.registerGrant({
      direction: "issued",
      subject: quantitySubject(),
      counterpartyId: "counterparty-1",
      snapshot: policyRef("policy-rollback"),
      sourceFact,
    });
    assert.notEqual(retriedBilling.id, failedBillingId);

    const manualInput = {
      direction: "issued",
      subject: quantitySubject(),
      counterpartyId: "counterparty-1",
      snapshot: policyRef("policy-rollback"),
      actorId: "actor-manual",
      reason: "Alta manual",
      idempotencyKey: "rollback-manual-key",
    };
    let failedManualId;
    await assert.rejects(
      store.run(scope, async () => {
        const inside = await grants.registerManualGrant(manualInput);
        failedManualId = inside.id;
        throw new Error("force manual rollback");
      }),
      /force manual rollback/,
    );
    assert.equal(await queries.getGrant(failedManualId), null);
    const retriedManual = await grants.registerManualGrant(manualInput);
    assert.notEqual(retriedManual.id, failedManualId);
    assert.equal((await queries.listGrants()).length, 2);
  });
});

test("repository: concurrent manual registrations with the same key produce one grant", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const policies = new PolicyCommands(store, { idGenerator: createIds("policy") });
    const grants = new GrantCommands(store, {
      idGenerator: createIds("grant"),
      clock: fixedClock(),
    });
    await policies.createPolicy(createPolicyInput({ id: "policy-race" }));
    await policies.createPolicySnapshot({ policyId: "policy-race", tracking: "quantity" });

    const input = {
      direction: "issued",
      subject: quantitySubject(),
      counterpartyId: "counterparty-1",
      snapshot: policyRef("policy-race"),
      actorId: "actor-race",
      reason: "Carrera concurrente",
      idempotencyKey: "race-key",
    };
    const results = await Promise.all([
      grants.registerManualGrant(input),
      grants.registerManualGrant(input),
    ]);
    assert.equal(results[0].id, results[1].id);
    assert.deepEqual(results[0], results[1]);
    assert.equal((await new GrantQueries(store).listGrants()).length, 1);

    const conflicting = await Promise.allSettled([
      grants.registerManualGrant({ ...input, idempotencyKey: "race-conflict", reason: "A" }),
      grants.registerManualGrant({ ...input, idempotencyKey: "race-conflict", reason: "B" }),
    ]);
    const fulfilled = conflicting.filter((result) => result.status === "fulfilled");
    const rejected = conflicting.filter((result) => result.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.name, "IdempotencyKeyConflictError");
    assert.equal(rejected[0].reason.code, "IDEMPOTENCY_KEY_CONFLICT");
    assert.equal((await new GrantQueries(store).listGrants()).length, 2);
  });
});

test("RLS: grants, evidence and idempotency keys isolate companies on a reused pool", async () => {
  await withDatabase(
    async (admin, app) => {
      const scopeA = new CompanyScope("company-a", "actor-1");
      const scopeB = new CompanyScope("company-b", "actor-1");
      const storeA = new PostgresWarrantyPolicyStore(app, scopeA);
      const storeB = new PostgresWarrantyPolicyStore(app, scopeB);
      const queriesA = new GrantQueries(storeA);
      const queriesB = new GrantQueries(storeB);
      const grantsA = new GrantCommands(storeA, {
        idGenerator: createIds("a-grant"),
        clock: fixedClock(),
      });
      const grantsB = new GrantCommands(storeB, {
        idGenerator: createIds("b-grant"),
        clock: fixedClock(),
      });

      const customInput = (id, unitId, key) => ({
        id,
        direction: "issued",
        subject: unitSubject(unitId),
        counterpartyId: "counterparty-1",
        snapshot: customSnapshot({ tracking: "unit" }),
        actorId: "actor-1",
        reason: "Alta aislada",
        idempotencyKey: key,
      });
      const grantA = await grantsA.registerCustomGrant(
        customInput("shared-grant", "unit-a", "shared-key"),
      );
      const grantB = await grantsB.registerCustomGrant(
        customInput("shared-grant", "unit-b", "shared-key"),
      );
      const onlyA = await grantsA.registerCustomGrant(
        customInput("only-a", "unit-only-a", "only-a-key"),
      );
      const onlyB = await grantsB.registerCustomGrant(
        customInput("only-b", "unit-only-b", "only-b-key"),
      );
      await grantsA.addEvidence({
        grantId: grantA.id,
        documentId: "doc-a",
        kind: "photo",
        addedAt: "2026-05-01T09:00:00.000Z",
        actorId: "actor-a",
      });

      // Alternancia sobre una misma conexion del pool (max: 1).
      assert.deepEqual(
        (await queriesA.listGrants()).map((grant) => grant.id),
        ["only-a", "shared-grant"],
      );
      assert.deepEqual(
        (await queriesB.listGrants()).map((grant) => grant.id),
        ["only-b", "shared-grant"],
      );
      assert.deepEqual(
        (await queriesA.listGrants()).map((grant) => grant.id),
        ["only-a", "shared-grant"],
      );
      assert.equal(await queriesA.getGrant(onlyB.id), null);
      assert.equal(await queriesB.getGrant(onlyA.id), null);
      assert.equal((await queriesA.getGrant("shared-grant")).subject.unitId, "unit-a");
      assert.equal((await queriesB.getGrant("shared-grant")).subject.unitId, "unit-b");
      assert.equal(grantA.id, grantB.id);
      assert.equal(grantA.evidence.length, 0);
      assert.equal((await queriesB.getGrant("shared-grant")).evidence.length, 0);
      assert.deepEqual(
        (await queriesA.getGrant("shared-grant")).evidence.map((item) => item.documentId),
        ["doc-a"],
      );
      await assert.rejects(
        grantsB.addEvidence({
          grantId: "only-a",
          documentId: "doc-cross",
          kind: "photo",
          addedAt: "2026-05-01T09:00:00.000Z",
          actorId: "actor-b",
        }),
        (error) => error.name === "GrantNotFoundError",
      );

      // Lectura sin contexto: cero filas en todas las tablas de negocio nuevas.
      const probe = await app.connect();
      try {
        for (const table of [
          "warranty.grants",
          "warranty.grant_evidence",
          "warranty.idempotency_keys",
        ]) {
          const counted = await probe.query(`select count(*)::int as count from ${table}`);
          assert.equal(counted.rows[0].count, 0, `${table} without context`);
        }
        await assert.rejects(
          probe.query(
            `insert into warranty.grants
               (company_id, id, direction, subject_kind, sellable_id, quantity, counterparty_id,
                snapshot, origin, starts_on, recorded_at)
             values ('company-a', 'x', 'issued', 'quantity', 'sellable', '1', 'counterparty',
                     '{}'::jsonb, 'manual', 'manual', now())`,
          ),
          (error) => {
            assert.equal(error.code, "42501");
            return true;
          },
        );
      } finally {
        probe.release();
      }

      // Contexto de A: insertar una fila de B se rechaza por WITH CHECK.
      const cross = await app.connect();
      try {
        await cross.query("begin");
        await cross.query("select set_config('app.company_id', $1, true)", ["company-a"]);
        await cross.query("savepoint expected_error");
        await assert.rejects(
          cross.query(
            `insert into warranty.grants
               (company_id, id, direction, subject_kind, sellable_id, quantity, counterparty_id,
                snapshot, origin, starts_on, recorded_at)
             values ('company-b', 'x', 'issued', 'quantity', 'sellable', '1', 'counterparty',
                     '{}'::jsonb, 'manual', 'manual', now())`,
          ),
          (error) => {
            assert.equal(error.code, "42501");
            return true;
          },
        );
        await cross.query("rollback to savepoint expected_error");
        await assert.rejects(
          cross.query(
            `insert into warranty.idempotency_keys
               (company_id, scope, operation, key, request_fingerprint, status, operation_id)
             values ('company-b', 'company-b', 'op', 'k', 'fp', 'in_progress',
                     gen_random_uuid())`,
          ),
          (error) => {
            assert.equal(error.code, "42501");
            return true;
          },
        );
        await cross.query("rollback");
      } finally {
        cross.release();
      }

      // Alternancia despues de un rollback: no queda ambito residual.
      const rollback = await app.connect();
      try {
        await rollback.query("begin");
        await rollback.query("select set_config('app.company_id', $1, true)", ["company-a"]);
        const seen = await rollback.query("select count(*)::int as count from warranty.grants");
        assert.equal(seen.rows[0].count, 2);
        await rollback.query("rollback");
      } finally {
        rollback.release();
      }
      assert.deepEqual(
        (await queriesB.listGrants()).map((grant) => grant.id),
        ["only-b", "shared-grant"],
      );
      assert.deepEqual(
        (await queriesA.listGrants()).map((grant) => grant.id),
        ["only-a", "shared-grant"],
      );

      const role = await admin.query(
        `select rolbypassrls, rolsuper from pg_roles where rolname = $1`,
        [appRole],
      );
      assert.equal(role.rows[0].rolbypassrls, false);
      assert.equal(role.rows[0].rolsuper, false);
      for (const table of ["grants", "grant_evidence", "idempotency_keys"]) {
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

test("grants: Postgres keeps durable source identity without document and replays after evidence changes", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const policies = new PolicyCommands(store, { idGenerator: createIds("doc-policy") });
    const grants = new GrantCommands(store, {
      idGenerator: createIds("doc-grant"),
      clock: fixedClock(),
    });
    const queries = new GrantQueries(store);
    await policies.createPolicy(createPolicyInput({ id: "policy-doc" }));
    await policies.createPolicySnapshot({ policyId: "policy-doc", tracking: "quantity" });

    const input = {
      direction: "issued",
      subject: quantitySubject(),
      counterpartyId: "counterparty-doc",
      snapshot: policyRef("policy-doc"),
      evidence: [
        {
          documentId: "doc-initial",
          kind: "purchase-proof",
          description: "Factura",
          addedAt: "2026-05-01T09:00:00.000Z",
          actorId: "actor-doc",
        },
      ],
      sourceFact: {
        producer: "billing",
        factKind: "product-delivery",
        factId: "fact-doc-regression",
        sourceDocumentId: "doc-a",
        sourceLineId: "line-doc",
      },
    };
    const created = await grants.registerGrant(input);
    const conflict = await rejection(
      grants.registerGrant({
        ...input,
        sourceFact: { ...input.sourceFact, sourceDocumentId: "doc-b" },
      }),
    );
    assert.equal(conflict.name, "IdempotencyKeyConflictError");
    await grants.addEvidence({
      grantId: created.id,
      documentId: "doc-later",
      kind: "photo",
      addedAt: "2026-05-02T09:00:00.000Z",
      actorId: "actor-doc",
    });
    const replay = await grants.registerGrant(input);
    assert.equal(replay.id, created.id);
    assert.equal(replay.evidence.length, 2);
    assert.equal((await queries.listGrants()).length, 1);
  });
});
