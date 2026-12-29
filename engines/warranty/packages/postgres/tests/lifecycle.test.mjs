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
  const instant = new Date(iso);
  return { now: () => new Date(instant.getTime()) };
}

function rejection(promise) {
  return promise.then(
    () => ({ name: "resolved", code: null }),
    (error) => ({
      name: error instanceof Error ? error.name : "unknown",
      code: typeof error?.code === "string" ? error.code : null,
    }),
  );
}

function policyInput(overrides = {}) {
  return {
    name: "Standard 1 month",
    description: "Cobertura base",
    direction: "issued",
    startsOn: "delivery",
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

function quantitySubject(overrides = {}) {
  return {
    kind: "quantity",
    sellableId: "sellable-1",
    quantity: "2.50",
    physicalReferences: [{ type: "serial", value: "SN-1" }],
    ...overrides,
  };
}

function unitSubject(unitId = "unit-1", overrides = {}) {
  return {
    kind: "unit",
    sellableId: "sellable-1",
    unitId,
    physicalReferences: [{ type: "serial", value: "SN-1" }],
    ...overrides,
  };
}

function customSnapshot(overrides = {}) {
  return {
    source: "custom",
    name: "Custom 1 month",
    startsOn: "manual",
    term: { length: 1, unit: "month" },
    coverage: { description: "Cobertura a medida" },
    replacementPolicy: "manual",
    tracking: "quantity",
    ...overrides,
  };
}

const INVOICE_FACT = {
  producer: "billing",
  factKind: "invoice",
  factId: "invoice-1",
  sourceDocumentId: "doc-invoice-1",
  sourceLineId: "line-1",
};

async function lifecycleScenario(store) {
  const policies = new PolicyCommands(store, { idGenerator: createIds("policy") });
  const grants = new GrantCommands(store, {
    idGenerator: createIds("grant"),
    clock: fixedClock(),
  });
  const queries = new GrantQueries(store);

  await policies.createPolicy(policyInput({ id: "policy-quantity" }));
  await policies.createPolicySnapshot({ policyId: "policy-quantity", tracking: "quantity" });
  await policies.createPolicy(
    policyInput({
      id: "policy-unit-issued",
      name: "Issued unit",
      startsOn: "invoice",
      direction: "issued",
    }),
  );
  await policies.createPolicySnapshot({ policyId: "policy-unit-issued", tracking: "unit" });
  await policies.createPolicy(
    policyInput({
      id: "policy-unit-received",
      name: "Received unit",
      startsOn: "invoice",
      direction: "received",
      term: { length: 2, unit: "month" },
    }),
  );
  await policies.createPolicySnapshot({ policyId: "policy-unit-received", tracking: "unit" });

  const pending = await grants.registerGrant({
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot: {
      source: "policy",
      policyId: "policy-quantity",
      policyVersion: 1,
      tracking: "quantity",
    },
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "fact-1",
      sourceDocumentId: "doc-1",
      sourceLineId: "line-1",
    },
    recordedAt: "2026-01-01T00:00:00.000Z",
  });
  const unknownCoverage = await queries.getCoverage({
    grantId: pending.id,
    at: "2026-01-02T00:00:00.000Z",
  });
  const unresolved = await grants.activateGrant({
    grantId: pending.id,
    startsAt: null,
    pendingReason: "awaiting delivery date",
    idempotencyKey: "act-pending",
    recordedAt: "2026-01-03T00:00:00.000Z",
  });
  const pendingMissingReason = await rejection(
    grants.activateGrant({
      grantId: pending.id,
      startsAt: null,
      idempotencyKey: "act-pending-missing",
    }),
  );

  const monthly = await grants.registerGrant({
    direction: "issued",
    subject: quantitySubject({ physicalReferences: [] }),
    counterpartyId: "counterparty-3",
    snapshot: {
      source: "policy",
      policyId: "policy-quantity",
      policyVersion: 1,
      tracking: "quantity",
    },
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "fact-monthly",
      sourceDocumentId: "doc-monthly",
      sourceLineId: "line-1",
    },
    recordedAt: "2026-01-01T00:00:00.000Z",
  });
  const activationInput = {
    grantId: monthly.id,
    startsAt: "2026-01-31T09:30:00.000Z",
    fact: INVOICE_FACT,
    idempotencyKey: "act-monthly",
    recordedAt: "2026-01-30T00:00:00.000Z",
  };
  const activated = await grants.activateGrant(activationInput);
  const beforeStart = await queries.getCoverage({
    grantId: monthly.id,
    at: "2026-01-31T09:29:59.999Z",
  });
  const atStart = await queries.getCoverage({
    grantId: monthly.id,
    at: "2026-01-31T09:30:00.000Z",
  });
  const atEnd = await queries.getCoverage({
    grantId: monthly.id,
    at: "2026-02-28T09:30:00.000Z",
  });
  const exactReplay = await grants.activateGrant({
    ...activationInput,
    recordedAt: "2026-02-15T00:00:00.000Z",
  });
  const naturalReplay = await grants.activateGrant({
    ...activationInput,
    idempotencyKey: "act-monthly-natural",
    recordedAt: "2026-02-16T00:00:00.000Z",
  });
  const activationDateConflict = await rejection(
    grants.activateGrant({
      ...activationInput,
      startsAt: "2026-01-30T00:00:00.000Z",
      idempotencyKey: "act-monthly-conflict",
    }),
  );
  const activationFactConflict = await rejection(
    grants.activateGrant({
      ...activationInput,
      fact: { ...INVOICE_FACT, factId: "invoice-2" },
      idempotencyKey: "act-monthly-fact-conflict",
    }),
  );
  const snapshotBefore = await queries.getGrant(monthly.id);

  const corrected = await grants.correctGrantDates({
    grantId: monthly.id,
    startsAt: "2026-01-30T00:00:00.000Z",
    actorId: "actor-audit",
    reason: "fecha real documentada",
    idempotencyKey: "correct-monthly",
    recordedAt: "2026-02-20T00:00:00.000Z",
  });
  const redundantCorrection = await rejection(
    grants.correctGrantDates({
      grantId: monthly.id,
      startsAt: "2026-01-30T00:00:00.000Z",
      actorId: "actor-audit",
      reason: "repetida",
      idempotencyKey: "correct-monthly-redundant",
    }),
  );
  const historicalBeforeCorrection = await queries.getCoverage({
    grantId: monthly.id,
    at: "2026-02-15T00:00:00.000Z",
  });
  const snapshotAfter = await queries.getGrant(monthly.id);

  const deliveryA = await grants.registerGrant({
    direction: "issued",
    subject: quantitySubject({ physicalReferences: [] }),
    counterpartyId: "counterparty-3",
    snapshot: {
      source: "policy",
      policyId: "policy-quantity",
      policyVersion: 1,
      tracking: "quantity",
    },
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "partial-delivery",
      sourceDocumentId: "doc-partial",
      sourceLineId: "line-a",
    },
    recordedAt: "2026-01-01T00:00:00.000Z",
  });
  const deliveryB = await grants.registerGrant({
    direction: "issued",
    subject: quantitySubject({ physicalReferences: [] }),
    counterpartyId: "counterparty-3",
    snapshot: {
      source: "policy",
      policyId: "policy-quantity",
      policyVersion: 1,
      tracking: "quantity",
    },
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "partial-delivery",
      sourceDocumentId: "doc-partial",
      sourceLineId: "line-b",
    },
    recordedAt: "2026-01-01T00:00:00.000Z",
  });
  await grants.activateGrant({
    grantId: deliveryA.id,
    startsAt: "2026-03-01T00:00:00.000Z",
    fact: { ...INVOICE_FACT, factKind: "product-delivery", factId: "partial-delivery" },
    idempotencyKey: "act-delivery-a",
    recordedAt: "2026-02-28T00:00:00.000Z",
  });
  await grants.activateGrant({
    grantId: deliveryB.id,
    startsAt: "2026-03-20T00:00:00.000Z",
    fact: { ...INVOICE_FACT, factKind: "product-delivery", factId: "partial-delivery" },
    idempotencyKey: "act-delivery-b",
    recordedAt: "2026-03-19T00:00:00.000Z",
  });
  const firstDelivery = await queries.getCoverage({
    grantId: deliveryA.id,
    at: "2026-03-25T00:00:00.000Z",
  });

  const issuedUnit = await grants.registerGrant({
    direction: "issued",
    subject: unitSubject("unit-1"),
    counterpartyId: "counterparty-1",
    snapshot: {
      source: "policy",
      policyId: "policy-unit-issued",
      policyVersion: 1,
      tracking: "unit",
    },
    sourceFact: {
      producer: "billing",
      factKind: "invoice",
      factId: "unit-invoice-1",
      sourceDocumentId: "doc-unit-issued",
      sourceLineId: "line-1",
    },
    recordedAt: "2026-01-01T00:00:00.000Z",
  });
  const receivedUnit = await grants.registerGrant({
    direction: "received",
    subject: unitSubject("unit-1"),
    counterpartyId: "counterparty-2",
    snapshot: {
      source: "policy",
      policyId: "policy-unit-received",
      policyVersion: 1,
      tracking: "unit",
    },
    sourceFact: {
      producer: "billing",
      factKind: "goods-receipt",
      factId: "unit-receipt-1",
      sourceDocumentId: "doc-unit-received",
      sourceLineId: "line-1",
    },
    recordedAt: "2026-01-01T00:00:00.000Z",
  });
  await grants.activateGrant({
    grantId: issuedUnit.id,
    startsAt: "2026-02-01T00:00:00.000Z",
    fact: { ...INVOICE_FACT, factId: "inv-unit-issued" },
    idempotencyKey: "act-unit-issued",
    recordedAt: "2026-01-31T00:00:00.000Z",
  });
  await grants.activateGrant({
    grantId: receivedUnit.id,
    startsAt: "2026-02-01T00:00:00.000Z",
    fact: { ...INVOICE_FACT, factKind: "goods-receipt", factId: "inv-unit-received" },
    idempotencyKey: "act-unit-received",
    recordedAt: "2026-01-31T00:00:00.000Z",
  });

  const manual = await grants.registerCustomGrant({
    direction: "issued",
    subject: quantitySubject({
      quantity: "3.3333",
      physicalReferences: [{ type: "lot", value: "L-9" }],
    }),
    counterpartyId: "counterparty-1",
    snapshot: customSnapshot(),
    actorId: "actor-custom",
    reason: "alta manual",
    idempotencyKey: "custom-grant-1",
    recordedAt: "2026-01-01T00:00:00.000Z",
  });
  await grants.activateGrant({
    grantId: manual.id,
    startsAt: "2026-02-10T00:00:00.000Z",
    actorId: "actor-custom",
    reason: "activacion manual",
    idempotencyKey: "act-manual",
    recordedAt: "2026-01-09T00:00:00.000Z",
  });

  const cancelTarget = await grants.registerGrant({
    direction: "issued",
    subject: quantitySubject({ physicalReferences: [] }),
    counterpartyId: "counterparty-4",
    snapshot: {
      source: "policy",
      policyId: "policy-quantity",
      policyVersion: 1,
      tracking: "quantity",
    },
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "cancel-fact",
      sourceDocumentId: "doc-cancel",
      sourceLineId: "line-1",
    },
    recordedAt: "2026-01-01T00:00:00.000Z",
  });
  await grants.activateGrant({
    grantId: cancelTarget.id,
    startsAt: "2026-02-01T00:00:00.000Z",
    fact: { ...INVOICE_FACT, factId: "inv-cancel" },
    idempotencyKey: "act-cancel-target",
    recordedAt: "2026-01-31T00:00:00.000Z",
  });
  const cancelled = await grants.cancelGrant({
    grantId: cancelTarget.id,
    actorId: "actor-cancel",
    reason: "anulacion autorizada",
    idempotencyKey: "cancel-target",
    recordedAt: "2026-02-05T00:00:00.000Z",
  });
  const cancelledBeforeFact = await queries.getCoverage({
    grantId: cancelTarget.id,
    at: "2026-02-04T00:00:00.000Z",
  });
  const activateAfterCancel = await rejection(
    grants.activateGrant({
      grantId: cancelTarget.id,
      startsAt: "2026-03-01T00:00:00.000Z",
      fact: { ...INVOICE_FACT, factId: "inv-after-cancel" },
      idempotencyKey: "act-after-cancel",
    }),
  );
  const correctAfterCancel = await rejection(
    grants.correctGrantDates({
      grantId: cancelTarget.id,
      startsAt: "2026-03-01T00:00:00.000Z",
      actorId: "actor-audit",
      reason: "tarde",
      idempotencyKey: "correct-after-cancel",
    }),
  );
  const cancelAgain = await rejection(
    grants.cancelGrant({
      grantId: cancelTarget.id,
      actorId: "actor-cancel",
      reason: "otra",
      idempotencyKey: "cancel-target-again",
    }),
  );

  const at = "2026-02-15T00:00:00.000Z";
  const coverage = await queries.getCoverage({ grantId: manual.id, at });
  const missing = await queries.getCoverage({ grantId: "missing", at });
  const unitIds = (rows) => rows.map((row) => row.id).toSorted();
  const coverageIds = (rows) => rows.map((row) => row.grantId).toSorted();

  return {
    unknownCoverage,
    unresolved,
    pendingMissingReason,
    activated,
    beforeStart,
    atStart,
    atEnd,
    exactReplay,
    naturalReplay,
    activationDateConflict,
    activationFactConflict,
    corrected,
    redundantCorrection,
    historicalBeforeCorrection,
    snapshotUnchanged:
      JSON.stringify(snapshotBefore.snapshot) === JSON.stringify(snapshotAfter.snapshot),
    firstDelivery,
    coverage,
    missing,
    cancelled,
    cancelledBeforeFact,
    activateAfterCancel,
    correctAfterCancel,
    cancelAgain,
    unitIds: unitIds(await queries.findGrantsByUnit("unit-1")),
    serialIds: unitIds(await queries.findGrantsByPhysicalReference("serial", "SN-1")),
    lotIds: unitIds(await queries.findGrantsByPhysicalReference("lot", "L-9")),
    byCounterparty: coverageIds(
      await queries.listCoverage({ at, counterpartyId: "counterparty-1" }),
    ),
    byOrigin: coverageIds(await queries.listCoverage({ at, origin: "manual" })),
    bySourceDocument: coverageIds(
      await queries.listCoverage({ at, sourceDocumentId: "doc-unit-issued" }),
    ),
    byDirection: coverageIds(await queries.listCoverage({ at, direction: "received" })),
    byStatusActive: coverageIds(await queries.listCoverage({ at, status: "active" })),
    byStatusExpired: coverageIds(
      await queries.listCoverage({ at: "2026-04-15T00:00:00.000Z", status: "expired" }),
    ),
    byStatusCancelled: coverageIds(await queries.listCoverage({ at, status: "cancelled" })),
    byStatusPending: coverageIds(await queries.listCoverage({ at, status: "pending" })),
    byPhysicalFilter: coverageIds(
      await queries.listCoverage({ at, physicalReference: { type: "lot", value: "L-9" } }),
    ),
    listGrantsActiveUnit: unitIds(
      await queries.listGrants({ at, status: "active", unitId: "unit-1" }),
    ),
    expiringWindow: coverageIds(
      await queries.listExpiringGrants({
        from: "2026-03-01T00:00:00.000Z",
        to: "2026-03-12T00:00:00.000Z",
        at,
      }),
    ),
    expiringReceived: coverageIds(
      await queries.listExpiringGrants({
        from: "2026-03-01T00:00:00.000Z",
        to: "2026-03-12T00:00:00.000Z",
        at,
        direction: "received",
      }),
    ),
    invalidStatus: await rejection(queries.listCoverage({ at, status: "unknown" })),
    invalidAt: await rejection(queries.listCoverage({ at: "not-a-date" })),
    invalidWindow: await rejection(
      queries.listExpiringGrants({
        from: "2026-04-01T00:00:00.000Z",
        to: "2026-03-01T00:00:00.000Z",
        at,
      }),
    ),
  };
}

test("repository: Postgres matches memory for lifecycle, coverage and searches", async () => {
  const memoryScope = new CompanyScope("company-a", "actor-1");
  const memory = await lifecycleScenario(new InMemoryWarrantyPolicyStore(memoryScope));

  await withDatabase(async (_admin, app) => {
    const postgresScope = new CompanyScope("company-a", "actor-1");
    const postgres = await lifecycleScenario(new PostgresWarrantyPolicyStore(app, postgresScope));
    assert.deepEqual(postgres, memory);
    assert.equal(postgres.unknownCoverage.status, "pending");
    assert.equal(postgres.unresolved.pendingReason, "awaiting delivery date");
    assert.equal(postgres.activated.endsAt, "2026-02-28T09:30:00.000Z");
    assert.equal(postgres.beforeStart.status, "pending");
    assert.equal(postgres.atStart.status, "active");
    assert.equal(postgres.atEnd.status, "expired");
    assert.equal(postgres.exactReplay.status, postgres.activated.status);
    assert.equal(postgres.activationDateConflict.name, "GrantActivationConflictError");
    assert.equal(postgres.activationFactConflict.name, "GrantActivationConflictError");
    assert.equal(postgres.redundantCorrection.name, "RedundantGrantDateCorrectionError");
    assert.equal(
      postgres.corrected.history.dateCorrections[0].previousStartsAt,
      "2026-01-31T09:30:00.000Z",
    );
    assert.equal(postgres.snapshotUnchanged, true);
    assert.equal(postgres.historicalBeforeCorrection.endsAt, "2026-02-28T09:30:00.000Z");
    assert.equal(postgres.activateAfterCancel.name, "GrantCancelledError");
    assert.equal(postgres.correctAfterCancel.name, "GrantCancelledError");
    assert.equal(postgres.cancelAgain.name, "GrantAlreadyCancelledError");
    assert.equal(postgres.cancelled.status, "cancelled");
    assert.equal(postgres.cancelledBeforeFact.status, "active");
    assert.equal(postgres.coverage.balance.granted, "3.3333");
    assert.equal(postgres.coverage.balance.available, "3.3333");
    assert.equal(postgres.coverage.balance.reserved, "0");
    assert.equal(postgres.unitIds.length, 2);
    assert.deepEqual(postgres.lotIds, [postgres.coverage.grantId]);
    assert.equal(postgres.invalidStatus.name, "InvalidGrantStatusError");
    assert.equal(postgres.invalidAt.name, "InvalidGrantQueryError");
    assert.equal(postgres.invalidWindow.name, "InvalidGrantQueryError");
  });
});

test("repository: lifecycle command rollback releases idempotency and keeps state", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const policies = new PolicyCommands(store, { idGenerator: createIds("rb-policy") });
    let blocked = true;
    const blockedError = new Error("claims in progress");
    const grants = new GrantCommands(store, {
      idGenerator: createIds("rb-grant"),
      clock: fixedClock(),
      correctionGuard: {
        async assertDatesCorrectionAllowed() {
          if (blocked) throw blockedError;
        },
      },
    });
    const queries = new GrantQueries(store);
    await policies.createPolicy(policyInput({ id: "rb-policy" }));
    await policies.createPolicySnapshot({ policyId: "rb-policy", tracking: "quantity" });
    const grant = await grants.registerGrant({
      direction: "issued",
      subject: quantitySubject({ physicalReferences: [] }),
      counterpartyId: "counterparty-1",
      snapshot: { source: "policy", policyId: "rb-policy", policyVersion: 1, tracking: "quantity" },
      sourceFact: {
        producer: "billing",
        factKind: "product-delivery",
        factId: "rb-fact",
        sourceDocumentId: "rb-doc",
        sourceLineId: "line-1",
      },
    });
    await grants.activateGrant({
      grantId: grant.id,
      startsAt: "2026-01-31T00:00:00.000Z",
      fact: INVOICE_FACT,
      idempotencyKey: "rb-activate",
      recordedAt: "2026-01-30T00:00:00.000Z",
    });
    await assert.rejects(
      () =>
        grants.correctGrantDates({
          grantId: grant.id,
          startsAt: "2026-02-10T00:00:00.000Z",
          actorId: "actor-rb",
          reason: "correccion",
          idempotencyKey: "rb-correct",
          recordedAt: "2026-02-01T00:00:00.000Z",
        }),
      (error) => error === blockedError,
    );
    const unchanged = await queries.getCoverage({
      grantId: grant.id,
      at: "2026-02-05T00:00:00.000Z",
    });
    assert.equal(unchanged.startsAt, "2026-01-31T00:00:00.000Z");
    assert.equal(unchanged.history.dateCorrections.length, 0);

    blocked = false;
    const corrected = await grants.correctGrantDates({
      grantId: grant.id,
      startsAt: "2026-02-10T00:00:00.000Z",
      actorId: "actor-rb",
      reason: "correccion",
      idempotencyKey: "rb-correct",
      recordedAt: "2026-02-01T00:00:00.000Z",
    });
    assert.equal(corrected.startsAt, "2026-02-10T00:00:00.000Z");
    assert.equal(corrected.endsAt, "2026-03-10T00:00:00.000Z");
    assert.equal(corrected.history.dateCorrections.length, 1);
  });
});

test("repository: concurrent lifecycle commands with the same key produce one fact", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const grants = new GrantCommands(store, {
      idGenerator: createIds("concurrent-grant"),
      clock: fixedClock(),
    });
    const grant = await grants.registerCustomGrant({
      direction: "issued",
      subject: quantitySubject({ physicalReferences: [] }),
      counterpartyId: "counterparty-1",
      snapshot: customSnapshot(),
      actorId: "actor-custom",
      reason: "alta",
      idempotencyKey: "concurrent-grant-1",
    });
    const input = {
      grantId: grant.id,
      startsAt: "2026-01-10T00:00:00.000Z",
      actorId: "actor-custom",
      reason: "activacion",
      idempotencyKey: "concurrent-activate",
      recordedAt: "2026-01-09T00:00:00.000Z",
    };
    const [left, right] = await Promise.all([
      grants.activateGrant(input),
      grants.activateGrant(input),
    ]);
    assert.deepEqual(left, right);
    const coverage = await new GrantQueries(store).getCoverage({
      grantId: grant.id,
      at: "2026-01-15T00:00:00.000Z",
    });
    assert.equal(coverage.history.activations.length, 1);
  });
});

test("RLS: lifecycle facts isolate companies on a reused pool and reject cross-company writes", async () => {
  await withDatabase(
    async (admin, app) => {
      const scopeA = new CompanyScope("company-a", "actor-1");
      const scopeB = new CompanyScope("company-b", "actor-1");
      const storeA = new PostgresWarrantyPolicyStore(app, scopeA);
      const storeB = new PostgresWarrantyPolicyStore(app, scopeB);
      const grantsA = new GrantCommands(storeA, {
        idGenerator: createIds("a-grant"),
        clock: fixedClock(),
      });
      const grantsB = new GrantCommands(storeB, {
        idGenerator: createIds("b-grant"),
        clock: fixedClock(),
      });
      const queriesA = new GrantQueries(storeA);
      const queriesB = new GrantQueries(storeB);

      const customInput = (id) => ({
        id,
        direction: "issued",
        subject: quantitySubject({ physicalReferences: [] }),
        counterpartyId: "counterparty-1",
        snapshot: customSnapshot(),
        actorId: "actor-custom",
        reason: "alta aislada",
        idempotencyKey: `key-${id}`,
      });
      await grantsA.registerCustomGrant(customInput("shared-grant"));
      await grantsB.registerCustomGrant(customInput("shared-grant"));
      await grantsA.registerCustomGrant(customInput("only-a"));
      await grantsB.registerCustomGrant(customInput("only-b"));
      await grantsA.activateGrant({
        grantId: "shared-grant",
        startsAt: "2026-01-10T00:00:00.000Z",
        actorId: "actor-custom",
        reason: "activacion A",
        idempotencyKey: "shared-a",
        recordedAt: "2026-01-09T00:00:00.000Z",
      });
      await grantsB.activateGrant({
        grantId: "shared-grant",
        startsAt: "2026-02-10T00:00:00.000Z",
        actorId: "actor-custom",
        reason: "activacion B",
        idempotencyKey: "shared-b",
        recordedAt: "2026-02-09T00:00:00.000Z",
      });
      await grantsA.correctGrantDates({
        grantId: "shared-grant",
        startsAt: "2026-01-12T00:00:00.000Z",
        actorId: "actor-a",
        reason: "correccion A",
        idempotencyKey: "shared-a-correct",
        recordedAt: "2026-01-11T00:00:00.000Z",
      });
      await grantsB.cancelGrant({
        grantId: "shared-grant",
        actorId: "actor-b",
        reason: "anulacion B",
        idempotencyKey: "shared-b-cancel",
        recordedAt: "2026-02-11T00:00:00.000Z",
      });

      // Alternancia sobre una misma conexion del pool (max: 1).
      const aView = await queriesA.getCoverage({
        grantId: "shared-grant",
        at: "2026-01-15T00:00:00.000Z",
      });
      assert.equal(aView.startsAt, "2026-01-12T00:00:00.000Z");
      assert.equal(aView.status, "active");
      assert.equal(aView.history.dateCorrections.length, 1);
      assert.equal(aView.history.cancellation, undefined);
      const bView = await queriesB.getCoverage({
        grantId: "shared-grant",
        at: "2026-02-15T00:00:00.000Z",
      });
      assert.equal(bView.startsAt, "2026-02-10T00:00:00.000Z");
      assert.equal(bView.status, "cancelled");
      assert.equal(bView.history.dateCorrections.length, 0);
      assert.equal(bView.history.cancellation.reason, "anulacion B");
      const aAgain = await queriesA.getCoverage({
        grantId: "shared-grant",
        at: "2026-01-15T00:00:00.000Z",
      });
      assert.deepEqual(aAgain, aView);
      assert.equal(
        await queriesA.getCoverage({ grantId: "only-b", at: "2026-01-15T00:00:00.000Z" }),
        null,
      );
      assert.equal(
        await queriesB.getCoverage({ grantId: "only-a", at: "2026-01-15T00:00:00.000Z" }),
        null,
      );

      // Lectura sin contexto: cero filas en las tablas nuevas.
      const probe = await app.connect();
      try {
        for (const table of [
          "warranty.grant_activations",
          "warranty.grant_date_corrections",
          "warranty.grant_cancellations",
        ]) {
          const counted = await probe.query(`select count(*)::int as count from ${table}`);
          assert.equal(counted.rows[0].count, 0, `${table} without context`);
        }
        await assert.rejects(
          probe.query(
            `insert into warranty.grant_activations
               (company_id, id, grant_id, trigger_kind, starts_at, fact_key, recorded_at)
             values ('company-a', 'x', 'shared-grant', 'manual', now(), 'fk', now())`,
          ),
          (error) => {
            assert.equal(error.code, "42501");
            return true;
          },
        );
      } finally {
        probe.release();
      }

      // Contexto de A: escritura con company_id de B rechazada y FK cruzada rechazada.
      const cross = await app.connect();
      try {
        await cross.query("begin");
        await cross.query("select set_config('app.company_id', $1, true)", ["company-a"]);
        await cross.query("savepoint expected_error");
        await assert.rejects(
          cross.query(
            `insert into warranty.grant_activations
               (company_id, id, grant_id, trigger_kind, starts_at, fact_key, recorded_at)
             values ('company-b', 'x', 'shared-grant', 'manual', now(), 'fk', now())`,
          ),
          (error) => {
            assert.equal(error.code, "42501");
            return true;
          },
        );
        await cross.query("rollback to savepoint expected_error");
        await assert.rejects(
          cross.query(
            `insert into warranty.grant_activations
               (company_id, id, grant_id, trigger_kind, starts_at, fact_key, recorded_at)
             values ('company-a', 'x', 'only-b', 'manual', now(), 'fk', now())`,
          ),
          (error) => {
            assert.equal(error.code, "23503");
            assert.equal(error.constraint, "grant_activations_grant_fk");
            return true;
          },
        );
        await cross.query("rollback to savepoint expected_error");
        await assert.rejects(
          cross.query(
            `insert into warranty.grant_cancellations
               (company_id, id, grant_id, actor_id, reason, fact_key, recorded_at)
             values ('company-b', 'x', 'shared-grant', 'actor', 'reason', 'fk', now())`,
          ),
          (error) => {
            assert.equal(error.code, "42501");
            return true;
          },
        );
        await cross.query("rollback to savepoint expected_error");
        await assert.rejects(
          cross.query(
            `insert into warranty.grant_date_corrections
               (company_id, id, grant_id, new_starts_at, new_ends_at, actor_id, reason, fact_key,
                recorded_at)
             values ('company-a', 'x', 'only-b', now(), now() + interval '1 day', 'actor',
                     'reason', 'fk', now())`,
          ),
          (error) => {
            assert.equal(error.code, "23503");
            assert.equal(error.constraint, "grant_date_corrections_grant_fk");
            return true;
          },
        );
        await cross.query("rollback");
      } finally {
        cross.release();
      }

      // Alternancia despues de un rollback sin residuo de ambito.
      const rollback = await app.connect();
      try {
        await rollback.query("begin");
        await rollback.query("select set_config('app.company_id', $1, true)", ["company-a"]);
        const seen = await rollback.query(
          "select count(*)::int as count from warranty.grant_activations",
        );
        assert.equal(seen.rows[0].count, 1);
        await rollback.query("rollback");
      } finally {
        rollback.release();
      }
      assert.deepEqual(
        (await queriesA.listCoverage({ at: "2026-01-15T00:00:00.000Z" })).map((row) => row.grantId),
        ["only-a", "shared-grant"],
      );
      assert.deepEqual(
        (await queriesB.listCoverage({ at: "2026-02-15T00:00:00.000Z" })).map((row) => row.grantId),
        ["only-b", "shared-grant"],
      );

      const role = await admin.query(
        "select rolbypassrls, rolsuper from pg_roles where rolname = $1",
        [appRole],
      );
      assert.equal(role.rows[0].rolbypassrls, false);
      assert.equal(role.rows[0].rolsuper, false);
      for (const table of ["grant_activations", "grant_date_corrections", "grant_cancellations"]) {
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

test("lifecycle: pending activation completes with a new audited fact and historical expired stays expired", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const policies = new PolicyCommands(store, { idGenerator: createIds("lp") });
    const grants = new GrantCommands(store, { idGenerator: createIds("lg"), clock: fixedClock() });
    const queries = new GrantQueries(store);
    await policies.createPolicy(policyInput({ id: "lifecycle-review-policy" }));
    await policies.createPolicySnapshot({
      policyId: "lifecycle-review-policy",
      tracking: "quantity",
    });
    const base = {
      direction: "issued",
      subject: quantitySubject(),
      counterpartyId: "counterparty-1",
      snapshot: {
        source: "policy",
        policyId: "lifecycle-review-policy",
        policyVersion: 1,
        tracking: "quantity",
      },
    };
    const grant = await grants.registerGrant({
      ...base,
      sourceFact: { ...INVOICE_FACT, factId: "life-complete" },
      recordedAt: "2026-05-01T10:00:00.000Z",
    });
    const pending = await grants.activateGrant({
      grantId: grant.id,
      startsAt: null,
      pendingReason: "awaiting activation",
      idempotencyKey: "pg-pending-1",
      recordedAt: "2026-05-02T00:00:00.000Z",
    });
    assert.equal(pending.status, "pending");
    const completed = await grants.activateGrant({
      grantId: grant.id,
      startsAt: "2026-05-10T00:00:00.000Z",
      fact: { ...INVOICE_FACT, factId: "life-complete-act" },
      idempotencyKey: "pg-complete-1",
      recordedAt: "2026-05-03T00:00:00.000Z",
    });
    assert.equal(completed.startsAt, "2026-05-10T00:00:00.000Z");
    assert.equal(completed.history.activations.length, 2);
    assert.equal(
      (await queries.getCoverage({ grantId: grant.id, at: "2026-05-11T00:00:00.000Z" })).status,
      "active",
    );

    const expired = await grants.importGrant({
      ...base,
      sourceFact: { ...INVOICE_FACT, factId: "life-expired-import" },
      actorId: "actor-import",
      reason: "historico vencido",
      recordedAt: "2026-05-01T10:00:00.000Z",
      historicalState: "expired",
      historicalFactVerified: true,
    });
    assert.equal(
      (await queries.getCoverage({ grantId: expired.id, at: "2026-06-01T00:00:00.000Z" })).status,
      "expired",
    );
    const expiredActivate = await rejection(
      grants.activateGrant({
        grantId: expired.id,
        startsAt: "2026-05-15T00:00:00.000Z",
        idempotencyKey: "pg-expired-act",
      }),
    );
    assert.equal(expiredActivate.name, "GrantExpiredError");
  });
});

test("lifecycle: partial invoice slices accumulate without duplicating grant coverage", async () => {
  await withDatabase(async (admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const policies = new PolicyCommands(store, { idGenerator: createIds("ip") });
    const grants = new GrantCommands(store, { idGenerator: createIds("ig"), clock: fixedClock() });
    const queries = new GrantQueries(store);
    await policies.createPolicy(policyInput({ id: "invoice-slices-policy", startsOn: "invoice" }));
    await policies.createPolicySnapshot({
      policyId: "invoice-slices-policy",
      tracking: "quantity",
    });
    const grant = await grants.registerGrant({
      direction: "issued",
      subject: quantitySubject({ quantity: "10" }),
      counterpartyId: "counterparty-1",
      snapshot: {
        source: "policy",
        policyId: "invoice-slices-policy",
        policyVersion: 1,
        tracking: "quantity",
      },
      sourceFact: { ...INVOICE_FACT, factId: "delivery-partial-pg" },
      recordedAt: "2026-04-01T10:00:00.000Z",
    });
    const beforeSlices = await queries.getCoverage({
      grantId: grant.id,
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
    const first = await grants.activateFromInvoiceFact({
      grantId: grant.id,
      factId: "invoice-pg-1",
      sourceDocumentId: "sale-pg",
      sourceLineId: "line-pg",
      occurredAt: "2026-04-05T12:00:00.000Z",
      slice: { kind: "quantity", sellableId: "sellable-1", quantity: "4" },
      idempotencyKey: "warranty:invoice:pg:1",
      recordedAt: "2026-04-05T12:01:00.000Z",
    });
    assert.equal(first.startsAt, "2026-04-05T12:00:00.000Z");
    assert.deepEqual(first.balance, {
      granted: "10",
      pending: "6",
      reserved: "0",
      transferred: "0",
      terminated: "0",
      available: "4",
    });
    const second = await grants.activateFromInvoiceFact({
      grantId: grant.id,
      factId: "invoice-pg-2",
      sourceDocumentId: "sale-pg",
      sourceLineId: "line-pg",
      occurredAt: "2026-04-06T12:00:00.000Z",
      slice: { kind: "quantity", sellableId: "sellable-1", quantity: "6" },
      idempotencyKey: "warranty:invoice:pg:2",
      recordedAt: "2026-04-06T12:01:00.000Z",
    });
    assert.equal(second.status, "active");
    assert.equal(second.startsAt, "2026-04-05T12:00:00.000Z");
    assert.equal(second.endsAt, "2026-05-06T12:00:00.000Z");
    assert.deepEqual(second.balance, {
      granted: "10",
      pending: "0",
      reserved: "0",
      transferred: "0",
      terminated: "0",
      available: "10",
    });
    const afterFirstOnly = await queries.getCoverage({
      grantId: grant.id,
      at: "2026-04-05T13:00:00.000Z",
    });
    assert.equal(afterFirstOnly.balance.available, "4");
    assert.equal(afterFirstOnly.balance.pending, "6");
    const bothActive = await queries.getCoverage({
      grantId: grant.id,
      at: "2026-04-20T00:00:00.000Z",
    });
    assert.equal(bothActive.status, "active");
    assert.equal(bothActive.startsAt, "2026-04-05T12:00:00.000Z");
    assert.equal(bothActive.endsAt, "2026-05-06T12:00:00.000Z");
    assert.equal(bothActive.balance.available, "10");
    assert.equal(bothActive.balance.pending, "0");
    const afterFirstExpiry = await queries.getCoverage({
      grantId: grant.id,
      at: "2026-05-05T12:00:00.000Z",
    });
    assert.equal(afterFirstExpiry.status, "active");
    assert.equal(afterFirstExpiry.startsAt, "2026-04-05T12:00:00.000Z");
    assert.equal(afterFirstExpiry.endsAt, "2026-05-06T12:00:00.000Z");
    assert.equal(afterFirstExpiry.balance.available, "6");
    assert.equal(afterFirstExpiry.balance.pending, "0");
    const bothExpired = await queries.getCoverage({
      grantId: grant.id,
      at: "2026-05-06T12:00:00.000Z",
    });
    assert.equal(bothExpired.status, "expired");
    assert.equal(bothExpired.balance.available, "0");
    assert.equal(bothExpired.balance.pending, "0");
    const activatedRows = await admin.query(
      `select id, idempotency_key, payload
         from warranty.outbox_message
        where company_id = 'company-a' and topic = 'warranty.grant-activated'
        order by id`,
    );
    assert.equal(activatedRows.rows.length, 2);
    assert.deepEqual(
      activatedRows.rows.map((row) => row.id),
      [`grant-activated:${grant.id}:invoice-pg-1`, `grant-activated:${grant.id}:invoice-pg-2`],
    );
    assert.equal(activatedRows.rows[0].idempotency_key, `grant:${grant.id}:activated:invoice-pg-1`);
    assert.equal(activatedRows.rows[0].payload.factId, "invoice-pg-1");
    assert.equal(activatedRows.rows[0].payload.quantity, "4");
    assert.equal(activatedRows.rows[0].payload.trigger, "invoice");
    assert.equal(activatedRows.rows[0].payload.startsAt, "2026-04-05T12:00:00.000Z");
    assert.equal(activatedRows.rows[0].payload.endsAt, "2026-05-05T12:00:00.000Z");
    assert.equal(activatedRows.rows[0].payload.recordedAt, "2026-04-05T12:01:00.000Z");
    assert.equal(activatedRows.rows[0].payload.sourceDocumentId, "sale-pg");
    assert.equal(activatedRows.rows[0].payload.sourceLineId, "line-pg");
    assert.equal(activatedRows.rows[1].payload.factId, "invoice-pg-2");
    assert.equal(activatedRows.rows[1].payload.quantity, "6");
    assert.equal(activatedRows.rows[1].payload.startsAt, "2026-04-06T12:00:00.000Z");
    assert.equal(activatedRows.rows[1].payload.endsAt, "2026-05-06T12:00:00.000Z");
    const conflict = await rejection(
      grants.activateFromInvoiceFact({
        grantId: grant.id,
        factId: "invoice-pg-3",
        sourceDocumentId: "sale-pg",
        sourceLineId: "line-pg",
        occurredAt: "2026-04-07T12:00:00.000Z",
        slice: { kind: "quantity", sellableId: "sellable-1", quantity: "1" },
        idempotencyKey: "warranty:invoice:pg:3",
        recordedAt: "2026-04-07T12:01:00.000Z",
      }),
    );
    assert.equal(conflict.name, "InvalidWarrantyFactError");
  });
});

test("lifecycle: cancelled invoice grant rejects new slices without outbox or slice changes and replays processed facts", async () => {
  await withDatabase(async (admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const policies = new PolicyCommands(store, { idGenerator: createIds("icp") });
    const grants = new GrantCommands(store, { idGenerator: createIds("icg"), clock: fixedClock() });
    const queries = new GrantQueries(store);
    await policies.createPolicy(policyInput({ id: "invoice-cancel-policy", startsOn: "invoice" }));
    await policies.createPolicySnapshot({
      policyId: "invoice-cancel-policy",
      tracking: "quantity",
    });
    await grants.registerGrant({
      id: "invoice-cancel-grant",
      direction: "issued",
      subject: quantitySubject({ quantity: "10" }),
      counterpartyId: "counterparty-1",
      snapshot: {
        source: "policy",
        policyId: "invoice-cancel-policy",
        policyVersion: 1,
        tracking: "quantity",
      },
      sourceFact: { ...INVOICE_FACT, factId: "delivery-cancel-pg" },
      recordedAt: "2026-04-01T10:00:00.000Z",
    });
    const firstInput = {
      grantId: "invoice-cancel-grant",
      factId: "invoice-cancel-pg-1",
      sourceDocumentId: "sale-cancel-pg",
      sourceLineId: "line-pg",
      occurredAt: "2026-04-05T12:00:00.000Z",
      slice: { kind: "quantity", sellableId: "sellable-1", quantity: "4" },
      idempotencyKey: "warranty:invoice:pg-cancel:1",
      recordedAt: "2026-04-05T12:01:00.000Z",
    };
    const first = await grants.activateFromInvoiceFact(firstInput);
    assert.equal(first.balance.available, "4");
    const cancelled = await grants.cancelGrant({
      grantId: "invoice-cancel-grant",
      actorId: "actor-cancel",
      reason: "anulacion autorizada",
      idempotencyKey: "cancel-invoice-pg",
      recordedAt: "2026-04-05T13:00:00.000Z",
    });
    assert.equal(cancelled.status, "cancelled");
    const countSlices = async () =>
      (
        await admin.query(
          `select count(*)::int as count from warranty.grant_invoice_slices
            where company_id = 'company-a' and grant_id = 'invoice-cancel-grant'`,
        )
      ).rows[0].count;
    const countActivated = async () =>
      (
        await admin.query(
          `select count(*)::int as count from warranty.outbox_message
            where company_id = 'company-a' and topic = 'warranty.grant-activated'
              and aggregate_id = 'invoice-cancel-grant'`,
        )
      ).rows[0].count;
    assert.equal(await countSlices(), 1);
    assert.equal(await countActivated(), 1);
    const beforeReject = await queries.getCoverage({
      grantId: "invoice-cancel-grant",
      at: "2026-04-06T12:01:00.000Z",
    });
    const rejected = await rejection(
      grants.activateFromInvoiceFact({
        grantId: "invoice-cancel-grant",
        factId: "invoice-cancel-pg-2",
        sourceDocumentId: "sale-cancel-pg",
        sourceLineId: "line-pg",
        occurredAt: "2026-04-06T12:00:00.000Z",
        slice: { kind: "quantity", sellableId: "sellable-1", quantity: "6" },
        idempotencyKey: "warranty:invoice:pg-cancel:2",
        recordedAt: "2026-04-06T12:01:00.000Z",
      }),
    );
    assert.equal(rejected.name, "GrantCancelledError");
    assert.equal(await countSlices(), 1);
    assert.equal(await countActivated(), 1);
    const afterReject = await queries.getCoverage({
      grantId: "invoice-cancel-grant",
      at: "2026-04-06T12:01:00.000Z",
    });
    assert.deepEqual(afterReject, beforeReject);
    assert.equal(afterReject.status, "cancelled");
    assert.equal(afterReject.balance.available, "4");
    assert.equal(afterReject.balance.pending, "6");
    const replay = await grants.activateFromInvoiceFact({
      ...firstInput,
      recordedAt: "2026-04-07T12:01:00.000Z",
    });
    assert.deepEqual(replay, first);
    const sameFact = await grants.activateFromInvoiceFact({
      ...firstInput,
      idempotencyKey: "warranty:invoice:pg-cancel:1-natural",
      recordedAt: "2026-04-08T12:01:00.000Z",
    });
    assert.equal(sameFact.status, "cancelled");
    assert.equal(sameFact.balance.available, "4");
    assert.equal(sameFact.balance.pending, "6");
    assert.equal(await countSlices(), 1);
    assert.equal(await countActivated(), 1);
  });
});

test("lifecycle events: Postgres emits versioned activated and cancelled events atomically", async () => {
  await withDatabase(async (admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const grants = new GrantCommands(store, {
      idGenerator: createIds("event-grant"),
      clock: fixedClock(),
    });
    const grant = await grants.registerCustomGrant({
      id: "lifecycle-event-grant",
      direction: "issued",
      subject: quantitySubject({ physicalReferences: [] }),
      counterpartyId: "counterparty-1",
      snapshot: customSnapshot(),
      actorId: "actor-custom",
      reason: "alta evento",
      idempotencyKey: "lifecycle-event-grant-1",
      recordedAt: "2026-01-01T00:00:00.000Z",
    });
    await grants.activateGrant({
      grantId: grant.id,
      startsAt: null,
      pendingReason: "awaiting date",
      actorId: "actor-custom",
      reason: "activacion",
      idempotencyKey: "lifecycle-event-pending",
      recordedAt: "2026-01-02T00:00:00.000Z",
    });
    let activated = await admin.query(
      `select id from warranty.outbox_message
        where company_id = 'company-a' and topic = 'warranty.grant-activated'`,
    );
    assert.equal(activated.rows.length, 0);

    const completed = await grants.activateGrant({
      grantId: grant.id,
      startsAt: "2026-01-10T00:00:00.000Z",
      actorId: "actor-custom",
      reason: "activacion",
      idempotencyKey: "lifecycle-event-complete",
      recordedAt: "2026-01-03T00:00:00.000Z",
    });
    const activationId = completed.history.activations[1].id;
    activated = await admin.query(
      `select id, payload from warranty.outbox_message
        where company_id = 'company-a' and topic = 'warranty.grant-activated'`,
    );
    assert.equal(activated.rows.length, 1);
    assert.equal(activated.rows[0].id, `grant-activated:${grant.id}:${activationId}`);
    assert.equal(activated.rows[0].payload.startsAt, "2026-01-10T00:00:00.000Z");
    assert.equal(activated.rows[0].payload.endsAt, "2026-02-10T00:00:00.000Z");

    const cancelled = await grants.cancelGrant({
      grantId: grant.id,
      actorId: "actor-cancel",
      reason: "anulacion",
      idempotencyKey: "lifecycle-event-cancel",
      recordedAt: "2026-01-04T00:00:00.000Z",
    });
    const cancellationId = cancelled.history.cancellation.id;
    const cancelledRows = await admin.query(
      `select id, payload from warranty.outbox_message
        where company_id = 'company-a' and topic = 'warranty.grant-cancelled'`,
    );
    assert.equal(cancelledRows.rows.length, 1);
    assert.equal(cancelledRows.rows[0].id, `grant-cancelled:${grant.id}:${cancellationId}`);
    assert.equal(cancelledRows.rows[0].payload.cancellationId, cancellationId);
    assert.equal(
      (
        await admin.query(
          "select count(*)::int as count from warranty.outbox_message where company_id = 'company-a'",
        )
      ).rows[0].count,
      3,
    );
  });
});
