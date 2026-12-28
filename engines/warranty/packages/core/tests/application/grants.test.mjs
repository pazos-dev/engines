import test from "node:test";
import assert from "node:assert/strict";
import {
  ApplicationError,
  CompanyScope,
  DirectionError,
  EvidenceError,
  GrantApplicationError,
  GrantCommands,
  GrantError,
  GrantQueries,
  IdempotencyError,
  InMemoryWarrantyPolicyStore,
  PolicyCommands,
  PolicyApplicationError,
  PolicyQueries,
} from "../../dist/internal.js";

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

function setup(companyId = "company-a", prefix = "id") {
  const scope = new CompanyScope(companyId, "scope-actor");
  const store = new InMemoryWarrantyPolicyStore(scope);
  const policyCommands = new PolicyCommands(store, { idGenerator: createIds(`${prefix}-policy`) });
  const grantCommands = new GrantCommands(store, {
    idGenerator: createIds(`${prefix}-grant`),
    clock: fixedClock(),
  });
  return {
    scope,
    store,
    policyCommands,
    grantCommands,
    policyQueries: new PolicyQueries(store),
    grantQueries: new GrantQueries(store),
  };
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

async function createSnapshotCommands(setupResult) {
  const policy = await setupResult.policyCommands.createPolicy(createPolicyInput());
  await setupResult.policyCommands.createPolicySnapshot({
    policyId: policy.id,
    tracking: "quantity",
  });
  const received = await setupResult.policyCommands.createPolicy(
    createPolicyInput({ name: "Received 12 months", direction: "received" }),
  );
  await setupResult.policyCommands.createPolicySnapshot({
    policyId: received.id,
    tracking: "unit",
  });
  const issuedUnit = await setupResult.policyCommands.createPolicy(
    createPolicyInput({ name: "Issued unit 12 months" }),
  );
  await setupResult.policyCommands.createPolicySnapshot({
    policyId: issuedUnit.id,
    tracking: "unit",
  });
  return {
    policyId: policy.id,
    receivedPolicyId: received.id,
    issuedUnitPolicyId: issuedUnit.id,
  };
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

function unitSubject(unitId = "unit-1", overrides = {}) {
  return {
    kind: "unit",
    sellableId: "sellable-1",
    unitId,
    physicalReferences: [],
    ...overrides,
  };
}

function policySnapshotInput(policyId, tracking = "quantity") {
  return { source: "policy", policyId, policyVersion: 1, tracking };
}

function customSnapshotInput(overrides = {}) {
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

function billingInput(snapshot, overrides = {}) {
  return {
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot,
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "fact-1",
      sourceDocumentId: "doc-1",
      sourceLineId: "line-1",
    },
    ...overrides,
  };
}

function evidenceInput(overrides = {}) {
  return {
    documentId: "evidence-1",
    kind: "purchase-proof",
    description: "Factura",
    addedAt: "2026-05-01T09:00:00.000Z",
    actorId: "actor-evidence",
    ...overrides,
  };
}

test("registerGrant records billing facts idempotently per source fact and rejects conflicting payloads", async () => {
  const ctx = setup();
  const { policyId } = await createSnapshotCommands(ctx);
  const snapshot = policySnapshotInput(policyId);

  const first = await ctx.grantCommands.registerGrant(
    billingInput(snapshot, {
      recordedAt: "2026-05-01T10:00:00.000Z",
      evidence: [evidenceInput()],
    }),
  );
  assert.equal(first.id, "id-grant-1");
  assert.equal(first.origin, "billing");
  assert.equal(first.direction, "issued");
  assert.equal(first.startsOn, "invoice");
  assert.equal(first.recordedAt, "2026-05-01T10:00:00.000Z");
  assert.equal(first.occurredAt, undefined);
  assert.equal(first.startsAt, undefined);
  assert.equal(first.endsAt, undefined);
  assert.equal(first.subject.kind, "quantity");
  assert.equal(first.subject.quantity, "2.50");
  assert.equal(first.subject.physicalReferences[0].value, "  A-1  ");
  assert.equal(first.snapshot.policyId, policyId);
  assert.equal(first.snapshot.tracking, "quantity");
  assert.equal(first.evidence.length, 1);
  assert.equal("companyId" in first, false);
  assert.equal(Object.getPrototypeOf(first), Object.prototype);

  const replay = await ctx.grantCommands.registerGrant(
    billingInput(snapshot, {
      recordedAt: "2026-05-02T10:00:00.000Z",
      evidence: [evidenceInput()],
    }),
  );
  assert.deepEqual(replay, first);
  assert.equal((await ctx.grantQueries.listGrants()).length, 1);

  const partial = await ctx.grantCommands.registerGrant(
    billingInput(snapshot, {
      sourceFact: {
        producer: "billing",
        factKind: "product-delivery",
        factId: "fact-1",
        sourceDocumentId: "doc-1",
        sourceLineId: "line-2",
      },
    }),
  );
  assert.notEqual(partial.id, first.id);
  assert.equal((await ctx.grantQueries.listGrants()).length, 2);

  const otherFact = await ctx.grantCommands.registerGrant(
    billingInput(snapshot, {
      sourceFact: {
        producer: "billing",
        factKind: "product-delivery",
        factId: "fact-2",
        sourceDocumentId: "doc-1",
        sourceLineId: "line-1",
      },
    }),
  );
  assert.notEqual(otherFact.id, first.id);

  await assert.rejects(
    () =>
      ctx.grantCommands.registerGrant(
        billingInput(snapshot, {
          subject: quantitySubject({ quantity: "9" }),
        }),
      ),
    (error) => {
      assert.ok(error instanceof IdempotencyError);
      assert.ok(error instanceof ApplicationError);
      assert.equal(error.code, "IDEMPOTENCY_KEY_CONFLICT");
      assert.equal(error.name, "IdempotencyKeyConflictError");
      return true;
    },
  );
  assert.equal((await ctx.grantQueries.listGrants()).length, 3);
  assert.deepEqual(await ctx.grantQueries.getGrant(first.id), first);
});

test("registerGrant keeps unit facts distinct per unit and issued/received grants independent", async () => {
  const ctx = setup();
  const { issuedUnitPolicyId, receivedPolicyId } = await createSnapshotCommands(ctx);
  const issuedSnapshot = policySnapshotInput(issuedUnitPolicyId, "unit");
  const receivedSnapshot = policySnapshotInput(receivedPolicyId, "unit");

  const issued = await ctx.grantCommands.registerGrant(
    billingInput(issuedSnapshot, {
      subject: unitSubject("unit-1"),
      sourceFact: {
        producer: "billing",
        factKind: "product-delivery",
        factId: "delivery-1",
        sourceDocumentId: "doc-1",
        sourceLineId: "line-1",
      },
    }),
  );
  assert.equal(issued.subject.quantity, "1");
  assert.equal(issued.subject.unitId, "unit-1");

  const received = await ctx.grantCommands.registerGrant(
    billingInput(receivedSnapshot, {
      direction: "received",
      subject: unitSubject("unit-1"),
      sourceFact: {
        producer: "billing",
        factKind: "goods-receipt",
        factId: "receipt-1",
        sourceDocumentId: "doc-1",
        sourceLineId: "line-1",
      },
    }),
  );
  assert.equal(received.direction, "received");
  assert.equal(received.subject.unitId, "unit-1");
  assert.notEqual(received.id, issued.id);

  const secondUnit = await ctx.grantCommands.registerGrant(
    billingInput(issuedSnapshot, {
      subject: unitSubject("unit-2"),
      sourceFact: {
        producer: "billing",
        factKind: "product-delivery",
        factId: "delivery-1",
        sourceDocumentId: "doc-1",
        sourceLineId: "line-1",
      },
    }),
  );
  assert.notEqual(secondUnit.id, issued.id);
  assert.notEqual(secondUnit.id, received.id);

  const byUnit = await ctx.grantQueries.findGrantsByUnit("unit-1");
  assert.deepEqual(
    byUnit.map((grant) => [grant.id, grant.direction]),
    [
      [issued.id, "issued"],
      [received.id, "received"],
    ].toSorted((left, right) => left[0].localeCompare(right[0])),
  );
  assert.equal(byUnit[0].snapshot.tracking, "unit");
  assert.equal((await ctx.grantQueries.findGrantsByUnit("unit-2")).length, 1);
  assert.deepEqual(await ctx.grantQueries.findGrantsByUnit("missing-unit"), []);
});

test("manual and custom grants require actor/reason and idempotency keys without touching policies", async () => {
  const ctx = setup();
  const { policyId } = await createSnapshotCommands(ctx);
  const policiesBefore = await ctx.policyQueries.listPolicies();

  const manualInput = {
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot: policySnapshotInput(policyId),
    actorId: "actor-manual",
    reason: "Alta manual autorizada",
    idempotencyKey: "manual-key-1",
  };
  const manual = await ctx.grantCommands.registerManualGrant({
    ...manualInput,
    recordedAt: "2026-05-01T10:00:00.000Z",
  });
  assert.equal(manual.origin, "manual");
  assert.equal(manual.actorId, "actor-manual");
  assert.equal(manual.reason, "Alta manual autorizada");
  assert.equal(manual.sourceFact, undefined);
  assert.equal(manual.snapshot.policyId, policyId);

  const manualReplay = await ctx.grantCommands.registerManualGrant({
    ...manualInput,
    recordedAt: "2026-05-03T10:00:00.000Z",
  });
  assert.deepEqual(manualReplay, manual);

  await assert.rejects(
    () =>
      ctx.grantCommands.registerManualGrant({
        ...manualInput,
        subject: quantitySubject({ quantity: "1" }),
      }),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
  );
  assert.equal((await ctx.grantQueries.listGrants()).length, 1);

  for (const [overrides, name] of [
    [{ actorId: " " }, "InvalidGrantActorIdError"],
    [{ reason: "  " }, "InvalidGrantReasonError"],
  ]) {
    await assert.rejects(
      () =>
        ctx.grantCommands.registerManualGrant({
          ...manualInput,
          ...overrides,
          idempotencyKey: "invalid-manual-key",
        }),
      (error) => error instanceof GrantError && error.name === name,
      name,
    );
  }
  await assert.rejects(
    () => ctx.grantCommands.registerManualGrant({ ...manualInput, idempotencyKey: " " }),
    (error) => error instanceof GrantApplicationError && error.name === "InvalidGrantCommandError",
  );
  assert.equal((await ctx.grantQueries.listGrants()).length, 1);

  const custom = await ctx.grantCommands.registerCustomGrant({
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot: customSnapshotInput(),
    actorId: "actor-custom",
    reason: "Condiciones negociadas",
    idempotencyKey: "custom-key-1",
  });
  assert.equal(custom.origin, "manual");
  assert.equal(custom.snapshot.policyId, undefined);
  assert.equal(custom.snapshot.policyVersion, undefined);
  assert.equal(custom.snapshot.customActorId, "actor-custom");
  assert.equal(custom.snapshot.customReason, "Condiciones negociadas");
  assert.equal(custom.snapshot.startsOn, "manual");

  const customReplay = await ctx.grantCommands.registerCustomGrant({
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot: customSnapshotInput(),
    actorId: "actor-custom",
    reason: "Condiciones negociadas",
    idempotencyKey: "custom-key-1",
  });
  assert.deepEqual(customReplay, custom);

  await assert.rejects(
    () =>
      ctx.grantCommands.registerCustomGrant({
        direction: "issued",
        subject: quantitySubject(),
        counterpartyId: "counterparty-1",
        snapshot: customSnapshotInput({ name: "Different conditions" }),
        actorId: "actor-custom",
        reason: "Condiciones negociadas",
        idempotencyKey: "custom-key-1",
      }),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
  );
  await assert.rejects(
    () =>
      ctx.grantCommands.registerCustomGrant({
        direction: "issued",
        subject: quantitySubject(),
        counterpartyId: "counterparty-1",
        snapshot: customSnapshotInput(),
        actorId: "",
        reason: "Sin motivo",
        idempotencyKey: "custom-missing",
      }),
    (error) => error instanceof GrantError && error.name === "InvalidGrantActorIdError",
  );
  assert.deepEqual(await ctx.policyQueries.listPolicies(), policiesBefore);
  assert.equal((await ctx.grantQueries.listGrants()).length, 2);
});

test("importGrant separates historical dates from recordedAt and requires verified expired or annulled facts", async () => {
  const ctx = setup();
  const { policyId } = await createSnapshotCommands(ctx);
  const input = {
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot: policySnapshotInput(policyId),
    actorId: "actor-import",
    reason: "Migracion de historico",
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
  const imported = await ctx.grantCommands.importGrant(input);
  assert.equal(imported.origin, "import");
  assert.equal(imported.recordedAt, "2026-06-01T00:00:00.000Z");
  assert.equal(imported.occurredAt, "2024-01-15T00:00:00.000Z");
  assert.equal(imported.startsAt, "2024-01-15T00:00:00.000Z");
  assert.equal(imported.endsAt, "2025-01-15T00:00:00.000Z");
  assert.equal(imported.historicalState, "expired");
  assert.equal(imported.historicalFactVerified, true);
  assert.equal(imported.actorId, "actor-import");
  assert.equal(imported.reason, "Migracion de historico");

  const replay = await ctx.grantCommands.importGrant({
    ...input,
    recordedAt: "2026-07-01T00:00:00.000Z",
  });
  assert.deepEqual(replay, imported);

  await assert.rejects(
    () =>
      ctx.grantCommands.importGrant({
        ...input,
        historicalState: "annulled",
        historicalFactVerified: false,
      }),
    (error) => error instanceof GrantError && error.name === "GrantHistoricalFactNotVerifiedError",
  );
  const annulled = await ctx.grantCommands.importGrant({
    ...input,
    sourceFact: { ...input.sourceFact, factId: "order-2" },
    historicalState: "annulled",
    historicalFactVerified: true,
  });
  assert.equal(annulled.historicalState, "annulled");

  await assert.rejects(
    () => ctx.grantCommands.importGrant({ ...input, historicalFactVerified: false }),
    (error) => error instanceof GrantError && error.name === "GrantHistoricalFactNotVerifiedError",
  );
  await assert.rejects(
    () => ctx.grantCommands.importGrant({ ...input, sourceFact: undefined }),
    (error) => error instanceof GrantError && error.name === "InvalidGrantSourceFactError",
  );
  await assert.rejects(
    () => ctx.grantCommands.importGrant({ ...input, actorId: "" }),
    (error) => error instanceof GrantError && error.name === "InvalidGrantActorIdError",
  );
  await assert.rejects(
    () =>
      ctx.grantCommands.importGrant({
        ...input,
        sourceFact: { ...input.sourceFact, factId: "order-1" },
        historicalState: "annulled",
      }),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
  );
  assert.equal((await ctx.grantQueries.listGrants()).length, 2);
});

test("grant queries filter by unit, direction, origin, source document and physical reference", async () => {
  const ctx = setup();
  const { policyId, receivedPolicyId, issuedUnitPolicyId } = await createSnapshotCommands(ctx);
  const quantitySnapshot = policySnapshotInput(policyId);
  const issuedUnitSnapshot = policySnapshotInput(issuedUnitPolicyId, "unit");
  const receivedUnitSnapshot = policySnapshotInput(receivedPolicyId, "unit");

  const billingQuantity = await ctx.grantCommands.registerGrant(
    billingInput(quantitySnapshot, {
      sourceFact: {
        producer: "billing",
        factKind: "product-delivery",
        factId: "q-1",
        sourceDocumentId: "doc-q",
        sourceLineId: "line-1",
      },
    }),
  );
  const billingUnit = await ctx.grantCommands.registerGrant(
    billingInput(issuedUnitSnapshot, {
      subject: unitSubject("unit-1"),
      sourceFact: {
        producer: "billing",
        factKind: "product-delivery",
        factId: "u-1",
        sourceDocumentId: "doc-u",
        sourceLineId: "line-1",
      },
    }),
  );
  const receivedUnit = await ctx.grantCommands.registerGrant(
    billingInput(receivedUnitSnapshot, {
      direction: "received",
      subject: unitSubject("unit-1"),
      counterpartyId: "counterparty-2",
      sourceFact: {
        producer: "billing",
        factKind: "goods-receipt",
        factId: "r-1",
        sourceDocumentId: "doc-r",
        sourceLineId: "line-1",
      },
    }),
  );
  const manual = await ctx.grantCommands.registerCustomGrant({
    direction: "issued",
    subject: unitSubject("unit-2"),
    counterpartyId: "counterparty-1",
    snapshot: customSnapshotInput({ tracking: "unit" }),
    actorId: "actor-manual",
    reason: "Alta manual",
    idempotencyKey: "manual-query-1",
  });

  assert.deepEqual(await ctx.grantQueries.getGrant(billingUnit.id), billingUnit);
  assert.equal(await ctx.grantQueries.getGrant("missing-grant"), null);

  const list = async (filter) =>
    (await ctx.grantQueries.listGrants(filter)).map((grant) => grant.id);
  assert.deepEqual(
    await list(),
    [billingQuantity.id, billingUnit.id, receivedUnit.id, manual.id].toSorted(),
  );
  assert.deepEqual((await list({ direction: "received" })).toSorted(), [receivedUnit.id]);
  assert.deepEqual(
    (await list({ unitId: "unit-1" })).toSorted(),
    [billingUnit.id, receivedUnit.id].toSorted(),
  );
  assert.deepEqual((await list({ sellableId: "sellable-1", origin: "manual" })).toSorted(), [
    manual.id,
  ]);
  assert.deepEqual((await list({ counterpartyId: "counterparty-2" })).toSorted(), [
    receivedUnit.id,
  ]);
  assert.deepEqual((await list({ sourceDocumentId: "doc-q" })).toSorted(), [billingQuantity.id]);
  assert.deepEqual(
    (await list({ physicalReference: { type: "serial", value: "  A-1  " } })).toSorted(),
    [billingQuantity.id],
  );
  assert.deepEqual(
    (await ctx.grantQueries.findGrantsByUnit("unit-1")).map((grant) => grant.id).toSorted(),
    [billingUnit.id, receivedUnit.id].toSorted(),
  );

  await assert.rejects(
    () => ctx.grantQueries.listGrants(null),
    (error) => error instanceof GrantApplicationError && error.name === "InvalidGrantQueryError",
  );
  await assert.rejects(
    () => ctx.grantQueries.listGrants({ direction: "both" }),
    (error) => error instanceof DirectionError && error.name === "InvalidDirectionError",
  );
});

test("grant evidence can be attached and removed with validation, uniqueness and history", async () => {
  const ctx = setup();
  const { policyId } = await createSnapshotCommands(ctx);
  const grant = await ctx.grantCommands.registerGrant(
    billingInput(policySnapshotInput(policyId), { evidence: [evidenceInput()] }),
  );
  assert.equal(grant.evidence.length, 1);

  const withSecond = await ctx.grantCommands.addEvidence({
    grantId: grant.id,
    documentId: "evidence-2",
    kind: "photo",
    addedAt: "2026-05-02T09:00:00.000Z",
    actorId: "actor-evidence-2",
  });
  assert.deepEqual(
    withSecond.evidence.map((evidence) => evidence.documentId),
    ["evidence-1", "evidence-2"],
  );

  await assert.rejects(
    () =>
      ctx.grantCommands.addEvidence({
        grantId: grant.id,
        documentId: "evidence-2",
        kind: "photo",
        addedAt: "2026-05-02T09:00:00.000Z",
        actorId: "actor-evidence-2",
      }),
    (error) => error instanceof GrantError && error.name === "DuplicateGrantEvidenceError",
  );
  await assert.rejects(
    () =>
      ctx.grantCommands.addEvidence({
        grantId: grant.id,
        documentId: "evidence-3",
        kind: "unknown",
        addedAt: "2026-05-02T09:00:00.000Z",
        actorId: "actor-evidence-2",
      }),
    (error) => error instanceof EvidenceError && error.name === "InvalidEvidenceKindError",
  );
  await assert.rejects(
    () =>
      ctx.grantCommands.addEvidence({
        grantId: "missing-grant",
        documentId: "evidence-3",
        kind: "photo",
        addedAt: "2026-05-02T09:00:00.000Z",
        actorId: "actor-evidence-2",
      }),
    (error) => error instanceof GrantApplicationError && error.name === "GrantNotFoundError",
  );

  const removed = await ctx.grantCommands.removeEvidence({
    grantId: grant.id,
    documentId: "evidence-1",
    actorId: "actor-remove",
    reason: "Documento cargado por error",
    removedAt: "2026-05-03T09:00:00.000Z",
  });
  assert.deepEqual(
    removed.evidence.map((evidence) => evidence.documentId),
    ["evidence-2"],
  );
  await assert.rejects(
    () =>
      ctx.grantCommands.removeEvidence({
        grantId: grant.id,
        documentId: "evidence-1",
        actorId: "actor-remove",
        reason: "Repetido",
      }),
    (error) => error instanceof GrantError && error.name === "GrantEvidenceNotFoundError",
  );
  await assert.rejects(
    () =>
      ctx.grantCommands.addEvidence({
        grantId: grant.id,
        documentId: "evidence-1",
        kind: "purchase-proof",
        addedAt: "2026-05-04T09:00:00.000Z",
        actorId: "actor-evidence-2",
      }),
    (error) => error instanceof GrantError && error.name === "DuplicateGrantEvidenceError",
  );
  await assert.rejects(
    () =>
      ctx.grantCommands.removeEvidence({
        grantId: grant.id,
        documentId: "evidence-2",
        actorId: " ",
        reason: "Motivo",
      }),
    (error) => error instanceof EvidenceError && error.name === "InvalidEvidenceActorIdError",
  );
  assert.deepEqual(
    (await ctx.grantQueries.getGrant(grant.id)).evidence.map((item) => item.documentId),
    ["evidence-2"],
  );
});

test("in-memory grant store isolates companies and rolls back failed units of work", async () => {
  const companyA = setup("company-a", "a");
  const companyB = setup("company-b", "b");

  const customInput = (key) => ({
    direction: "issued",
    subject: unitSubject("unit-shared"),
    counterpartyId: "counterparty-1",
    snapshot: customSnapshotInput({ tracking: "unit" }),
    actorId: "actor-manual",
    reason: "Alta aislada",
    idempotencyKey: key,
  });
  const grantA = await companyA.grantCommands.registerCustomGrant(customInput("key-a"));
  const grantB = await companyB.grantCommands.registerCustomGrant(customInput("key-a"));
  assert.notEqual(grantA.id, grantB.id);
  assert.equal(await companyA.grantQueries.getGrant(grantB.id), null);
  assert.equal(await companyB.grantQueries.getGrant(grantA.id), null);
  assert.deepEqual(
    (await companyA.grantQueries.findGrantsByUnit("unit-shared")).map((grant) => grant.id),
    [grantA.id],
  );
  assert.deepEqual(
    (await companyB.grantQueries.findGrantsByUnit("unit-shared")).map((grant) => grant.id),
    [grantB.id],
  );
  await assert.rejects(
    () => companyA.store.run(companyB.scope, async () => "never"),
    (error) =>
      error instanceof PolicyApplicationError && error.name === "WarrantyCompanyScopeMismatchError",
  );

  const { policyId } = await createSnapshotCommands(companyB);
  const sourceFact = {
    producer: "billing",
    factKind: "product-delivery",
    factId: "rollback-fact",
    sourceDocumentId: "doc-rollback",
    sourceLineId: "line-1",
  };
  let failedId;
  await assert.rejects(
    companyB.store.run(companyB.scope, async () => {
      const inside = await companyB.grantCommands.registerGrant(
        billingInput(policySnapshotInput(policyId), { sourceFact }),
      );
      failedId = inside.id;
      throw new Error("force rollback");
    }),
    /force rollback/,
  );
  assert.equal(await companyB.grantQueries.getGrant(failedId), null);
  const retried = await companyB.grantCommands.registerGrant(
    billingInput(policySnapshotInput(policyId), { sourceFact }),
  );
  assert.notEqual(retried.id, failedId);
  assert.equal(
    (await companyB.grantQueries.listGrants({ sourceDocumentId: "doc-rollback" })).length,
    1,
  );

  // Rollback libera la clave idempotente manual igual que en PostgreSQL.
  let failedManualId;
  await assert.rejects(
    companyB.store.run(companyB.scope, async () => {
      const inside = await companyB.grantCommands.registerCustomGrant(customInput("rollback-key"));
      failedManualId = inside.id;
      throw new Error("force manual rollback");
    }),
    /force manual rollback/,
  );
  assert.equal(await companyB.grantQueries.getGrant(failedManualId), null);
  const manualRetried = await companyB.grantCommands.registerCustomGrant(
    customInput("rollback-key"),
  );
  assert.notEqual(manualRetried.id, failedManualId);
});

test("grant idempotency fingerprints explicit ids and actors instead of silently ignoring them", async () => {
  const ctx = setup();
  const { policyId } = await createSnapshotCommands(ctx);
  const snapshot = policySnapshotInput(policyId);

  const manualBase = {
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot,
    actorId: "actor-manual",
    reason: "Alta manual autorizada",
    idempotencyKey: "manual-explicit-id",
  };
  const manual = await ctx.grantCommands.registerManualGrant({
    ...manualBase,
    id: "grant-fixed-a",
  });
  assert.equal(manual.id, "grant-fixed-a");
  await assert.rejects(
    () => ctx.grantCommands.registerManualGrant({ ...manualBase, id: "grant-fixed-b" }),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
  );
  assert.deepEqual(
    await ctx.grantCommands.registerManualGrant({ ...manualBase, id: "grant-fixed-a" }),
    manual,
  );
  await assert.rejects(
    () =>
      ctx.grantCommands.registerManualGrant({
        ...manualBase,
        id: "grant-fixed-a",
        actorId: "actor-other",
      }),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
  );

  const customBase = {
    direction: "issued",
    subject: unitSubject("unit-custom"),
    counterpartyId: "counterparty-1",
    snapshot: customSnapshotInput({ tracking: "unit" }),
    actorId: "actor-custom",
    reason: "Condiciones negociadas",
    idempotencyKey: "custom-explicit-id",
  };
  const custom = await ctx.grantCommands.registerCustomGrant({ ...customBase, id: "custom-a" });
  assert.equal(custom.id, "custom-a");
  await assert.rejects(
    () => ctx.grantCommands.registerCustomGrant({ ...customBase, id: "custom-b" }),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
  );
});

test("billing source-fact replay rejects a different id or initial evidence but ignores audit time", async () => {
  const ctx = setup();
  const { policyId } = await createSnapshotCommands(ctx);
  const input = billingInput(policySnapshotInput(policyId), {
    id: "billing-explicit-id",
    recordedAt: "2026-05-01T08:00:00.000Z",
    evidence: [evidenceInput()],
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "fact-evidence",
      sourceDocumentId: "doc-evidence",
      sourceLineId: "line-evidence",
    },
  });
  const grant = await ctx.grantCommands.registerGrant(input);
  assert.deepEqual(await ctx.grantCommands.registerGrant(input), grant);
  assert.deepEqual(
    await ctx.grantCommands.registerGrant({ ...input, recordedAt: "2026-05-02T08:00:00.000Z" }),
    grant,
  );
  const conflict = (error) =>
    error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT";
  await assert.rejects(
    () => ctx.grantCommands.registerGrant({ ...input, id: "billing-other-id" }),
    conflict,
  );
  await assert.rejects(() => ctx.grantCommands.registerGrant({ ...input, evidence: [] }), conflict);
  await ctx.grantCommands.addEvidence({
    grantId: grant.id,
    ...evidenceInput({ documentId: "evidence-2" }),
  });
  const replayAfterEvidence = await ctx.grantCommands.registerGrant(input);
  assert.equal(replayAfterEvidence.id, grant.id);
  assert.equal(replayAfterEvidence.evidence.length, 2);
});

test("source-fact durable identity ignores the document while the fingerprint rejects a different one", async () => {
  const ctx = setup();
  const { policyId } = await createSnapshotCommands(ctx);
  const base = billingInput(policySnapshotInput(policyId), {
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "fact-doc-key",
      sourceDocumentId: "doc-a",
      sourceLineId: "line-doc",
    },
  });
  const grant = await ctx.grantCommands.registerGrant(base);
  const conflict = (error) =>
    error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT";
  await assert.rejects(
    () =>
      ctx.grantCommands.registerGrant({
        ...base,
        sourceFact: { ...base.sourceFact, sourceDocumentId: "doc-b" },
      }),
    conflict,
  );
  assert.deepEqual(
    (await ctx.grantQueries.listGrants()).map((item) => item.id),
    [grant.id],
  );
});

test("manual grant fails and rolls back when the idempotency claim cannot be completed", async () => {
  const base = setup();
  const { policyId } = await createSnapshotCommands(base);
  const failingStore = {
    scope: base.store.scope,
    policies: base.store.policies,
    assignments: base.store.assignments,
    snapshots: base.store.snapshots,
    grants: base.store.grants,
    outbox: base.store.outbox,
    run: (scope, work) => base.store.run(scope, work),
    idempotency: {
      claim: (request) => base.store.idempotency.claim(request),
      complete: async () => false,
    },
  };
  const commands = new GrantCommands(failingStore, {
    idGenerator: createIds("complete"),
    clock: fixedClock(),
  });
  await assert.rejects(
    () =>
      commands.registerManualGrant({
        direction: "issued",
        subject: quantitySubject(),
        counterpartyId: "counterparty-1",
        snapshot: policySnapshotInput(policyId),
        actorId: "actor-manual",
        reason: "Alta manual autorizada",
        idempotencyKey: "complete-lost",
      }),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_IN_PROGRESS",
  );
  assert.equal((await base.grantQueries.listGrants()).length, 0);
});
