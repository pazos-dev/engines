import test from "node:test";
import assert from "node:assert/strict";
import {
  CompanyScope,
  GrantCommands,
  GrantError,
  GrantQueries,
  InMemoryWarrantyPolicyStore,
  PolicyCommands,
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

function setup(companyId = "company-a", prefix = "id", options = {}) {
  const scope = new CompanyScope(companyId, "scope-actor");
  const store = new InMemoryWarrantyPolicyStore(scope);
  const policyCommands = new PolicyCommands(store, {
    idGenerator: createIds(`${prefix}-policy`),
  });
  const grantCommands = new GrantCommands(store, {
    idGenerator: createIds(`${prefix}-grant`),
    clock: fixedClock(),
    ...options,
  });
  return {
    scope,
    store,
    policyCommands,
    grantCommands,
    grantQueries: new GrantQueries(store),
  };
}

function createPolicyInput(overrides = {}) {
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

async function createPolicySnapshot(ctx, overrides = {}, tracking = "quantity") {
  const policy = await ctx.policyCommands.createPolicy(createPolicyInput(overrides));
  await ctx.policyCommands.createPolicySnapshot({ policyId: policy.id, tracking });
  return {
    policyId: policy.id,
    snapshot: { source: "policy", policyId: policy.id, policyVersion: 1, tracking },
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
    physicalReferences: [{ type: "serial", value: `serial-${unitId}` }],
    ...overrides,
  };
}

async function registerPendingGrant(ctx, snapshot, overrides = {}) {
  return ctx.grantCommands.registerGrant({
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot,
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: overrides.factId ?? "fact-1",
      sourceDocumentId: overrides.sourceDocumentId ?? "doc-1",
      sourceLineId: overrides.sourceLineId ?? "line-1",
    },
    recordedAt: overrides.recordedAt ?? "2026-05-01T10:00:00.000Z",
    ...overrides,
  });
}

const SOURCE_FACT = {
  producer: "billing",
  factKind: "invoice",
  factId: "invoice-1",
  sourceDocumentId: "doc-invoice-1",
  sourceLineId: "line-1",
};

test("unknown and future dates stay pending and activation derives half-open UTC vigencia", async () => {
  const ctx = setup();
  const { snapshot } = await createPolicySnapshot(ctx, { term: { length: 1, unit: "month" } });
  const pending = await registerPendingGrant(ctx, snapshot);

  const unknown = await ctx.grantQueries.getCoverage({
    grantId: pending.id,
    at: "2026-06-15T00:00:00.000Z",
  });
  assert.equal(unknown.status, "pending");
  assert.equal(typeof unknown.pendingReason, "string");
  assert.equal(unknown.startsAt, undefined);
  assert.equal(unknown.endsAt, undefined);
  assert.deepEqual(unknown.balance, {
    granted: "2.50",
    pending: "0",
    reserved: "0",
    transferred: "0",
    terminated: "0",
    available: "2.50",
  });

  await assert.rejects(
    () =>
      ctx.grantCommands.activateGrant({
        grantId: pending.id,
        startsAt: null,
        idempotencyKey: "act-missing-reason",
        recordedAt: "2026-05-02T00:00:00.000Z",
      }),
    (error) => error instanceof GrantError && error.name === "GrantPendingReasonRequiredError",
  );
  const unresolved = await ctx.grantCommands.activateGrant({
    grantId: pending.id,
    startsAt: null,
    pendingReason: "awaiting delivery date",
    idempotencyKey: "act-unresolved",
    recordedAt: "2026-05-02T00:00:00.000Z",
  });
  assert.equal(unresolved.status, "pending");
  assert.equal(unresolved.pendingReason, "awaiting delivery date");
  assert.equal(unresolved.startsAt, undefined);
  assert.equal(unresolved.endsAt, undefined);
  assert.equal(unresolved.history.activations.length, 1);
  assert.equal(unresolved.history.activations[0].pendingReason, "awaiting delivery date");
  const stillUnknown = await ctx.grantQueries.getCoverage({
    grantId: pending.id,
    at: "2027-01-01T00:00:00.000Z",
  });
  assert.equal(stillUnknown.status, "pending");
  assert.equal(stillUnknown.pendingReason, "awaiting delivery date");
  assert.equal(stillUnknown.startsAt, undefined);

  const monthly = await registerPendingGrant(ctx, snapshot, { factId: "fact-monthly" });
  const activated = await ctx.grantCommands.activateGrant({
    grantId: monthly.id,
    startsAt: "2026-01-31T09:30:00.000Z",
    fact: SOURCE_FACT,
    idempotencyKey: "act-monthly",
    recordedAt: "2026-01-30T00:00:00.000Z",
  });
  assert.equal(activated.status, "pending");
  assert.equal(activated.pendingReason, "starts at 2026-01-31T09:30:00.000Z");
  assert.equal(activated.startsAt, "2026-01-31T09:30:00.000Z");
  assert.equal(activated.endsAt, "2026-02-28T09:30:00.000Z");

  const beforeStart = await ctx.grantQueries.getCoverage({
    grantId: monthly.id,
    at: "2026-01-31T09:29:59.999Z",
  });
  assert.equal(beforeStart.status, "pending");
  assert.equal(beforeStart.startsAt, "2026-01-31T09:30:00.000Z");
  assert.equal(beforeStart.endsAt, "2026-02-28T09:30:00.000Z");

  const atStart = await ctx.grantQueries.getCoverage({
    grantId: monthly.id,
    at: "2026-01-31T09:30:00.000Z",
  });
  assert.equal(atStart.status, "active");
  assert.equal(atStart.pendingReason, undefined);

  const justBeforeEnd = await ctx.grantQueries.getCoverage({
    grantId: monthly.id,
    at: "2026-02-28T09:29:59.999Z",
  });
  assert.equal(justBeforeEnd.status, "active");

  const atEnd = await ctx.grantQueries.getCoverage({
    grantId: monthly.id,
    at: "2026-02-28T09:30:00.000Z",
  });
  assert.equal(atEnd.status, "expired");

  // Bisiesto: 29 de febrero de 2028 + 1 ano -> 28 de febrero de 2029.
  const yearly = await createPolicySnapshot(
    ctx,
    { startsOn: "invoice", term: { length: 1, unit: "year" } },
    "quantity",
  );
  const leapGrant = await registerPendingGrant(ctx, yearly.snapshot, {
    factId: "fact-leap",
    factKind: "invoice",
  });
  const leapActivated = await ctx.grantCommands.activateGrant({
    grantId: leapGrant.id,
    startsAt: "2028-02-29T12:00:00.000Z",
    fact: SOURCE_FACT,
    idempotencyKey: "act-leap",
    recordedAt: "2028-02-28T00:00:00.000Z",
  });
  assert.equal(leapActivated.endsAt, "2029-02-28T12:00:00.000Z");
});

test("activation replays, conflicts, preserves out-of-order attempts and keeps partial deliveries independent", async () => {
  const ctx = setup();
  const { snapshot } = await createPolicySnapshot(ctx, { term: { length: 1, unit: "month" } });
  const grant = await registerPendingGrant(ctx, snapshot, { factId: "act-fact-1" });

  const first = await ctx.grantCommands.activateGrant({
    grantId: grant.id,
    startsAt: "2026-03-15T00:00:00.000Z",
    fact: SOURCE_FACT,
    idempotencyKey: "activate-1",
    recordedAt: "2026-03-01T00:00:00.000Z",
  });
  assert.equal(first.status, "pending");
  assert.equal(first.startsAt, "2026-03-15T00:00:00.000Z");
  assert.equal(first.endsAt, "2026-04-15T00:00:00.000Z");
  assert.equal(first.history.activations.length, 1);

  // Replay exacto con la misma clave: mismo DTO guardado, sin hechos nuevos.
  assert.deepEqual(
    await ctx.grantCommands.activateGrant({
      grantId: grant.id,
      startsAt: "2026-03-15T00:00:00.000Z",
      fact: SOURCE_FACT,
      idempotencyKey: "activate-1",
      recordedAt: "2026-03-20T00:00:00.000Z",
    }),
    first,
  );

  // Replay natural con otra clave pero mismo hecho y fecha: no cambia ni duplica.
  const naturalReplay = await ctx.grantCommands.activateGrant({
    grantId: grant.id,
    startsAt: "2026-03-15T00:00:00.000Z",
    fact: SOURCE_FACT,
    idempotencyKey: "activate-1-natural",
    recordedAt: "2026-03-21T00:00:00.000Z",
  });
  assert.equal(naturalReplay.startsAt, first.startsAt);
  assert.equal(naturalReplay.history.activations.length, 1);
  assert.equal(naturalReplay.history.activations[0].recordedAt, "2026-03-01T00:00:00.000Z");

  // Distinta fecha: conflicto tipado y el estado previo se conserva.
  await assert.rejects(
    () =>
      ctx.grantCommands.activateGrant({
        grantId: grant.id,
        startsAt: "2026-03-10T00:00:00.000Z",
        fact: SOURCE_FACT,
        idempotencyKey: "activate-2",
        recordedAt: "2026-03-02T00:00:00.000Z",
      }),
    (error) => error instanceof GrantError && error.name === "GrantActivationConflictError",
  );
  // Distinto hecho con la misma fecha: conflicto, no se reinicia.
  await assert.rejects(
    () =>
      ctx.grantCommands.activateGrant({
        grantId: grant.id,
        startsAt: "2026-03-15T00:00:00.000Z",
        fact: { ...SOURCE_FACT, factId: "invoice-2" },
        idempotencyKey: "activate-3",
        recordedAt: "2026-03-02T00:00:00.000Z",
      }),
    (error) => error instanceof GrantError && error.name === "GrantActivationConflictError",
  );
  const unchanged = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-20T00:00:00.000Z",
  });
  assert.equal(unchanged.startsAt, "2026-03-15T00:00:00.000Z");
  assert.equal(unchanged.history.activations.length, 1);

  // Ocurrencia fuera de orden (fecha anterior) no pisa la activacion; se corrige auditada.
  await assert.rejects(
    () =>
      ctx.grantCommands.activateGrant({
        grantId: grant.id,
        startsAt: "2026-03-10T00:00:00.000Z",
        fact: { ...SOURCE_FACT, factId: "invoice-late" },
        idempotencyKey: "activate-out-of-order",
        recordedAt: "2026-03-02T00:00:00.000Z",
      }),
    (error) => error instanceof GrantError && error.name === "GrantActivationConflictError",
  );
  const corrected = await ctx.grantCommands.correctGrantDates({
    grantId: grant.id,
    startsAt: "2026-03-10T00:00:00.000Z",
    actorId: "actor-correction",
    reason: "fecha real de entrega",
    idempotencyKey: "correct-out-of-order",
    recordedAt: "2026-03-03T00:00:00.000Z",
  });
  assert.equal(corrected.startsAt, "2026-03-10T00:00:00.000Z");
  assert.equal(corrected.endsAt, "2026-04-10T00:00:00.000Z");
  assert.equal(corrected.history.activations[0].recordedAt, "2026-03-01T00:00:00.000Z");
  assert.equal(corrected.history.dateCorrections.length, 1);

  // Entregas parciales con fechas independientes: activar una no reinicia la otra.
  const deliveryA = await registerPendingGrant(ctx, snapshot, {
    factId: "partial-delivery",
    sourceDocumentId: "doc-partial",
    sourceLineId: "line-a",
  });
  const deliveryB = await registerPendingGrant(ctx, snapshot, {
    factId: "partial-delivery",
    sourceDocumentId: "doc-partial",
    sourceLineId: "line-b",
  });
  const activatedA = await ctx.grantCommands.activateGrant({
    grantId: deliveryA.id,
    startsAt: "2026-03-01T00:00:00.000Z",
    fact: { ...SOURCE_FACT, factKind: "product-delivery", factId: "partial-delivery" },
    idempotencyKey: "activate-a",
    recordedAt: "2026-02-28T00:00:00.000Z",
  });
  const activatedB = await ctx.grantCommands.activateGrant({
    grantId: deliveryB.id,
    startsAt: "2026-03-20T00:00:00.000Z",
    fact: { ...SOURCE_FACT, factKind: "product-delivery", factId: "partial-delivery" },
    idempotencyKey: "activate-b",
    recordedAt: "2026-03-19T00:00:00.000Z",
  });
  assert.equal(activatedA.startsAt, "2026-03-01T00:00:00.000Z");
  assert.equal(activatedB.startsAt, "2026-03-20T00:00:00.000Z");
  const afterB = await ctx.grantQueries.getCoverage({
    grantId: deliveryA.id,
    at: "2026-03-25T00:00:00.000Z",
  });
  assert.equal(afterB.startsAt, "2026-03-01T00:00:00.000Z");
  assert.equal(afterB.endsAt, "2026-04-01T00:00:00.000Z");
  assert.equal(afterB.history.activations.length, 1);
});

test("date corrections are audited and recompute endsAt; cancellation is audited terminal", async () => {
  const ctx = setup();
  const { snapshot } = await createPolicySnapshot(ctx, { term: { length: 1, unit: "month" } });
  const grant = await registerPendingGrant(ctx, snapshot, { factId: "audit-fact" });
  await ctx.grantCommands.activateGrant({
    grantId: grant.id,
    startsAt: "2026-01-31T00:00:00.000Z",
    fact: SOURCE_FACT,
    idempotencyKey: "audit-activate",
    recordedAt: "2026-01-30T00:00:00.000Z",
  });
  const before = await ctx.grantQueries.getGrant(grant.id);

  const corrected = await ctx.grantCommands.correctGrantDates({
    grantId: grant.id,
    startsAt: "2026-03-31T00:00:00.000Z",
    actorId: "actor-audit",
    reason: "correccion de fecha documentada",
    idempotencyKey: "audit-correct",
    recordedAt: "2026-04-02T12:00:00.000Z",
  });
  assert.equal(corrected.startsAt, "2026-03-31T00:00:00.000Z");
  assert.equal(corrected.endsAt, "2026-04-30T00:00:00.000Z");
  assert.equal(corrected.history.dateCorrections.length, 1);
  assert.deepEqual(corrected.history.dateCorrections[0], {
    id: corrected.history.dateCorrections[0].id,
    previousStartsAt: "2026-01-31T00:00:00.000Z",
    previousEndsAt: "2026-02-28T00:00:00.000Z",
    newStartsAt: "2026-03-31T00:00:00.000Z",
    newEndsAt: "2026-04-30T00:00:00.000Z",
    actorId: "actor-audit",
    reason: "correccion de fecha documentada",
    factKey: "correction:audit-correct",
    recordedAt: "2026-04-02T12:00:00.000Z",
  });
  const after = await ctx.grantQueries.getGrant(grant.id);
  assert.deepEqual(after.snapshot, before.snapshot);
  assert.equal(after.startsAt, undefined);
  assert.equal(after.endsAt, undefined);

  // La consulta historica anterior a la correccion conserva la vigencia previa.
  const historical = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-02-15T00:00:00.000Z",
  });
  assert.equal(historical.status, "active");
  assert.equal(historical.endsAt, "2026-02-28T00:00:00.000Z");
  assert.equal(historical.history.dateCorrections.length, 0);

  await assert.rejects(
    () =>
      ctx.grantCommands.correctGrantDates({
        grantId: grant.id,
        startsAt: "2026-03-31T00:00:00.000Z",
        actorId: "actor-audit",
        reason: "repetida",
        idempotencyKey: "audit-correct-redundant",
        recordedAt: "2026-04-03T00:00:00.000Z",
      }),
    (error) => error instanceof GrantError && error.name === "RedundantGrantDateCorrectionError",
  );
  await assert.rejects(
    () =>
      ctx.grantCommands.correctGrantDates({
        grantId: grant.id,
        startsAt: "2026-05-01T00:00:00.000Z",
        actorId: " ",
        reason: "sin actor",
        idempotencyKey: "audit-correct-no-actor",
      }),
    (error) => error instanceof GrantError && error.name === "InvalidGrantActorIdError",
  );
  await assert.rejects(
    () =>
      ctx.grantCommands.correctGrantDates({
        grantId: grant.id,
        startsAt: "2026-05-01T00:00:00.000Z",
        actorId: "actor-audit",
        reason: " ",
        idempotencyKey: "audit-correct-no-reason",
      }),
    (error) => error instanceof GrantError && error.name === "InvalidGrantReasonError",
  );

  const cancelled = await ctx.grantCommands.cancelGrant({
    grantId: grant.id,
    actorId: "actor-cancel",
    reason: "anulacion autorizada",
    idempotencyKey: "audit-cancel",
    recordedAt: "2026-04-05T00:00:00.000Z",
  });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.cancelledAt, "2026-04-05T00:00:00.000Z");
  assert.equal(cancelled.cancellationReason, "anulacion autorizada");
  assert.deepEqual(cancelled.history.cancellation, {
    id: cancelled.history.cancellation.id,
    actorId: "actor-cancel",
    reason: "anulacion autorizada",
    factKey: "cancel:audit-cancel",
    recordedAt: "2026-04-05T00:00:00.000Z",
  });
  const beforeCancel = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-04-04T00:00:00.000Z",
  });
  assert.equal(beforeCancel.status, "active");
  assert.equal(beforeCancel.history.cancellation, undefined);

  await assert.rejects(
    () =>
      ctx.grantCommands.activateGrant({
        grantId: grant.id,
        startsAt: "2026-06-01T00:00:00.000Z",
        fact: SOURCE_FACT,
        idempotencyKey: "after-cancel-activate",
      }),
    (error) => error instanceof GrantError && error.name === "GrantCancelledError",
  );
  await assert.rejects(
    () =>
      ctx.grantCommands.correctGrantDates({
        grantId: grant.id,
        startsAt: "2026-05-01T00:00:00.000Z",
        actorId: "actor-audit",
        reason: "intento tras anulacion",
        idempotencyKey: "after-cancel-correct",
      }),
    (error) => error instanceof GrantError && error.name === "GrantCancelledError",
  );
  await assert.rejects(
    () =>
      ctx.grantCommands.cancelGrant({
        grantId: grant.id,
        actorId: "actor-cancel",
        reason: "otra anulacion",
        idempotencyKey: "after-cancel-cancel",
      }),
    (error) => error instanceof GrantError && error.name === "GrantAlreadyCancelledError",
  );
  const terminal = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-12-31T00:00:00.000Z",
  });
  assert.equal(terminal.status, "cancelled");
  assert.equal(terminal.history.cancellation.actorId, "actor-cancel");
});

test("coverage queries filter by identifiers, derived status and expiration window", async () => {
  const ctx = setup();
  const issuedUnit = await createPolicySnapshot(
    ctx,
    { startsOn: "invoice", term: { length: 1, unit: "month" }, direction: "issued" },
    "unit",
  );
  const receivedUnit = await createPolicySnapshot(
    ctx,
    { startsOn: "invoice", term: { length: 2, unit: "month" }, direction: "received" },
    "unit",
  );
  const { snapshot: quantitySnapshot } = await createPolicySnapshot(ctx, {
    startsOn: "delivery",
    term: { length: 1, unit: "month" },
  });

  const issuedGrant = await ctx.grantCommands.registerGrant({
    direction: "issued",
    subject: unitSubject("unit-1", { physicalReferences: [{ type: "serial", value: "SN-1" }] }),
    counterpartyId: "counterparty-1",
    snapshot: issuedUnit.snapshot,
    sourceFact: {
      producer: "billing",
      factKind: "invoice",
      factId: "q-invoice-1",
      sourceDocumentId: "doc-issued",
      sourceLineId: "line-1",
    },
    recordedAt: "2026-01-01T00:00:00.000Z",
  });
  const receivedGrant = await ctx.grantCommands.registerGrant({
    direction: "received",
    subject: unitSubject("unit-1", { physicalReferences: [{ type: "serial", value: "SN-1" }] }),
    counterpartyId: "counterparty-2",
    snapshot: receivedUnit.snapshot,
    sourceFact: {
      producer: "billing",
      factKind: "goods-receipt",
      factId: "r-invoice-1",
      sourceDocumentId: "doc-received",
      sourceLineId: "line-1",
    },
    recordedAt: "2026-01-01T00:00:00.000Z",
  });
  const quantityGrant = await ctx.grantCommands.registerCustomGrant({
    direction: "issued",
    subject: quantitySubject({
      quantity: "3.3333",
      physicalReferences: [{ type: "lot", value: "L-9" }],
    }),
    counterpartyId: "counterparty-1",
    snapshot: {
      source: "custom",
      name: "Custom 1 month",
      startsOn: "manual",
      term: { length: 1, unit: "month" },
      coverage: { description: "Cobertura manual" },
      replacementPolicy: "manual",
      tracking: "quantity",
    },
    actorId: "actor-custom",
    reason: "alta manual",
    idempotencyKey: "query-custom-1",
    recordedAt: "2026-01-01T00:00:00.000Z",
  });
  const cancelledGrant = await registerPendingGrant(ctx, quantitySnapshot, {
    factId: "q-cancel",
    sourceDocumentId: "doc-cancel",
    counterpartyId: "counterparty-4",
    subject: quantitySubject({ physicalReferences: [] }),
  });
  const futureGrant = await registerPendingGrant(ctx, quantitySnapshot, {
    factId: "q-future",
    sourceDocumentId: "doc-future",
    counterpartyId: "counterparty-3",
    subject: quantitySubject({ physicalReferences: [] }),
  });

  await ctx.grantCommands.activateGrant({
    grantId: issuedGrant.id,
    startsAt: "2026-02-01T00:00:00.000Z",
    fact: { ...SOURCE_FACT, factId: "inv-issued" },
    idempotencyKey: "q-act-issued",
    recordedAt: "2026-01-31T00:00:00.000Z",
  });
  await ctx.grantCommands.activateGrant({
    grantId: receivedGrant.id,
    startsAt: "2026-02-01T00:00:00.000Z",
    fact: { ...SOURCE_FACT, factId: "inv-received" },
    idempotencyKey: "q-act-received",
    recordedAt: "2026-01-31T00:00:00.000Z",
  });
  await ctx.grantCommands.activateGrant({
    grantId: quantityGrant.id,
    startsAt: "2026-02-10T00:00:00.000Z",
    idempotencyKey: "q-act-quantity",
    actorId: "actor-custom",
    reason: "activacion manual",
    recordedAt: "2026-01-09T00:00:00.000Z",
  });
  await ctx.grantCommands.activateGrant({
    grantId: futureGrant.id,
    startsAt: "2026-12-01T00:00:00.000Z",
    fact: { ...SOURCE_FACT, factId: "inv-future" },
    idempotencyKey: "q-act-future",
    recordedAt: "2026-01-09T00:00:00.000Z",
  });
  await ctx.grantCommands.cancelGrant({
    grantId: cancelledGrant.id,
    actorId: "actor-cancel",
    reason: "anulada",
    idempotencyKey: "q-cancel",
    recordedAt: "2026-01-05T00:00:00.000Z",
  });

  const at = "2026-02-15T00:00:00.000Z";
  const coverage = await ctx.grantQueries.getCoverage({ grantId: quantityGrant.id, at });
  assert.deepEqual(coverage.balance, {
    granted: "3.3333",
    pending: "0",
    reserved: "0",
    transferred: "0",
    terminated: "0",
    available: "3.3333",
  });
  assert.equal(coverage.status, "active");
  assert.equal(await ctx.grantQueries.getCoverage({ grantId: "missing", at }), null);

  const ids = (rows) => rows.map((row) => row.grantId).toSorted();
  const grantIds = (rows) => rows.map((row) => row.id).toSorted();

  assert.deepEqual(
    grantIds(await ctx.grantQueries.findGrantsByUnit("unit-1")),
    [issuedGrant.id, receivedGrant.id].toSorted(),
  );
  assert.deepEqual(
    grantIds(await ctx.grantQueries.findGrantsByPhysicalReference("serial", "SN-1")),
    [issuedGrant.id, receivedGrant.id].toSorted(),
  );
  assert.deepEqual(grantIds(await ctx.grantQueries.findGrantsByPhysicalReference("lot", "L-9")), [
    quantityGrant.id,
  ]);

  assert.deepEqual(
    ids(await ctx.grantQueries.listCoverage({ at, counterpartyId: "counterparty-1" })),
    [issuedGrant.id, quantityGrant.id].toSorted(),
  );
  assert.deepEqual(ids(await ctx.grantQueries.listCoverage({ at, origin: "manual" })), [
    quantityGrant.id,
  ]);
  assert.deepEqual(
    ids(await ctx.grantQueries.listCoverage({ at, sourceDocumentId: "doc-issued" })),
    [issuedGrant.id],
  );
  assert.deepEqual(
    ids(
      await ctx.grantQueries.listCoverage({ at, sellableId: "sellable-1", direction: "received" }),
    ),
    [receivedGrant.id],
  );
  assert.deepEqual(
    ids(await ctx.grantQueries.listCoverage({ at, status: "active" })),
    [issuedGrant.id, receivedGrant.id, quantityGrant.id].toSorted(),
  );
  assert.deepEqual(
    ids(await ctx.grantQueries.listCoverage({ at: "2026-04-15T00:00:00.000Z", status: "expired" })),
    [issuedGrant.id, receivedGrant.id, quantityGrant.id].toSorted(),
  );
  assert.deepEqual(ids(await ctx.grantQueries.listCoverage({ at, status: "cancelled" })), [
    cancelledGrant.id,
  ]);
  assert.deepEqual(ids(await ctx.grantQueries.listCoverage({ at, status: "pending" })), [
    futureGrant.id,
  ]);
  assert.deepEqual(
    ids(
      await ctx.grantQueries.listCoverage({
        at,
        physicalReference: { type: "lot", value: "L-9" },
      }),
    ),
    [quantityGrant.id],
  );
  assert.deepEqual(
    grantIds(await ctx.grantQueries.listGrants({ at, status: "active", unitId: "unit-1" })),
    [issuedGrant.id, receivedGrant.id].toSorted(),
  );

  assert.deepEqual(
    ids(
      await ctx.grantQueries.listExpiringGrants({
        from: "2026-03-01T00:00:00.000Z",
        to: "2026-03-12T00:00:00.000Z",
        at,
      }),
    ),
    [issuedGrant.id, quantityGrant.id].toSorted(),
  );
  assert.deepEqual(
    ids(
      await ctx.grantQueries.listExpiringGrants({
        from: "2026-03-01T00:00:00.000Z",
        to: "2026-03-12T00:00:00.000Z",
        at,
        direction: "received",
      }),
    ),
    [],
  );
  await assert.rejects(
    () =>
      ctx.grantQueries.listExpiringGrants({
        from: "2026-04-01T00:00:00.000Z",
        to: "2026-03-01T00:00:00.000Z",
        at,
      }),
    (error) => error.name === "InvalidGrantQueryError",
  );
  await assert.rejects(
    () => ctx.grantQueries.listCoverage({ at, status: "unknown" }),
    (error) => error instanceof GrantError && error.name === "InvalidGrantStatusError",
  );
  await assert.rejects(
    () => ctx.grantQueries.listCoverage({ at: "not-a-date" }),
    (error) => error.name === "InvalidGrantQueryError",
  );
});

test("date correction guard is an extension point that blocks and rolls back corrections", async () => {
  const blocked = new Error("incompatible claims");
  const ctx = setup("company-a", "guard", {
    correctionGuard: {
      async assertDatesCorrectionAllowed() {
        throw blocked;
      },
    },
  });
  const { snapshot } = await createPolicySnapshot(ctx);
  const grant = await registerPendingGrant(ctx, snapshot, { factId: "guard-fact" });
  await ctx.grantCommands.activateGrant({
    grantId: grant.id,
    startsAt: "2026-01-10T00:00:00.000Z",
    fact: SOURCE_FACT,
    idempotencyKey: "guard-activate",
    recordedAt: "2026-01-09T00:00:00.000Z",
  });
  await assert.rejects(
    () =>
      ctx.grantCommands.correctGrantDates({
        grantId: grant.id,
        startsAt: "2026-01-20T00:00:00.000Z",
        actorId: "actor-guard",
        reason: "bloqueada",
        idempotencyKey: "guard-correct",
        recordedAt: "2026-01-11T00:00:00.000Z",
      }),
    (error) => error === blocked,
  );
  const unchanged = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-01-15T00:00:00.000Z",
  });
  assert.equal(unchanged.startsAt, "2026-01-10T00:00:00.000Z");
  assert.equal(unchanged.history.dateCorrections.length, 0);
});

test("lifecycle enforces terminal annulled state, dated activation facts, correction order and actor fingerprints", async () => {
  const ctx = setup();
  const { snapshot } = await createPolicySnapshot(ctx);
  const baseFact = {
    producer: "billing",
    factKind: "invoice",
    factId: "fact-annulled",
    sourceDocumentId: "doc-annulled",
    sourceLineId: "line-annulled",
  };
  const annulled = await ctx.grantCommands.importGrant({
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot,
    sourceFact: baseFact,
    actorId: "actor-import",
    reason: "Importacion historica anulada",
    recordedAt: "2026-05-01T10:00:00.000Z",
    startsAt: "2026-04-01T00:00:00.000Z",
    endsAt: "2026-05-01T00:00:00.000Z",
    historicalState: "annulled",
    historicalFactVerified: true,
  });
  const nameIs = (name) => (error) => error instanceof GrantError && error.name === name;
  await assert.rejects(
    () =>
      ctx.grantCommands.activateGrant({
        grantId: annulled.id,
        startsAt: "2026-04-02T00:00:00.000Z",
        idempotencyKey: "annulled-activate",
      }),
    nameIs("GrantCancelledError"),
  );
  await assert.rejects(
    () =>
      ctx.grantCommands.correctGrantDates({
        grantId: annulled.id,
        startsAt: "2026-04-03T00:00:00.000Z",
        actorId: "actor-a",
        reason: "motivo",
        idempotencyKey: "annulled-correct",
      }),
    nameIs("GrantCancelledError"),
  );
  await assert.rejects(
    () =>
      ctx.grantCommands.cancelGrant({
        grantId: annulled.id,
        actorId: "actor-a",
        reason: "motivo",
        idempotencyKey: "annulled-cancel",
      }),
    nameIs("GrantAlreadyCancelledError"),
  );

  const dated = await ctx.grantCommands.importGrant({
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot,
    sourceFact: { ...baseFact, factId: "fact-dated" },
    actorId: "actor-import",
    reason: "Importacion con fecha",
    recordedAt: "2026-05-01T10:00:00.000Z",
    startsAt: "2026-04-01T00:00:00.000Z",
    endsAt: "2026-05-01T00:00:00.000Z",
  });
  const datedFact = { ...baseFact, factId: "fact-dated" };
  const activated = await ctx.grantCommands.activateGrant({
    grantId: dated.id,
    startsAt: "2026-04-01T00:00:00.000Z",
    fact: datedFact,
    idempotencyKey: "dated-activate",
    actorId: "actor-act",
    reason: "confirmacion",
    recordedAt: "2026-05-02T00:00:00.000Z",
  });
  assert.equal(activated.history.activations.length, 1);
  await assert.rejects(
    () =>
      ctx.grantCommands.activateGrant({
        grantId: dated.id,
        startsAt: "2026-04-01T00:00:00.000Z",
        fact: { ...datedFact, factId: "fact-other" },
        idempotencyKey: "dated-activate-other",
        recordedAt: "2026-05-02T00:00:00.000Z",
      }),
    nameIs("GrantActivationConflictError"),
  );
  await assert.rejects(
    () =>
      ctx.grantCommands.activateGrant({
        grantId: dated.id,
        startsAt: "2026-04-01T00:00:00.000Z",
        fact: datedFact,
        idempotencyKey: "dated-activate",
        actorId: "actor-other",
        reason: "confirmacion",
        recordedAt: "2026-05-02T00:00:00.000Z",
      }),
    (error) => error.name === "IdempotencyKeyConflictError",
  );

  const pending = await registerPendingGrant(ctx, snapshot, { factId: "fact-order" });
  await assert.rejects(
    () =>
      ctx.grantCommands.correctGrantDates({
        grantId: pending.id,
        startsAt: "2026-03-01T00:00:00.000Z",
        actorId: "actor-order",
        reason: "sin fecha efectiva",
        idempotencyKey: "undated-correct",
      }),
    nameIs("GrantDateCorrectionRequiresDatesError"),
  );
  const orderFact = { ...SOURCE_FACT, factId: "order-invoice" };
  await ctx.grantCommands.activateGrant({
    grantId: pending.id,
    startsAt: "2026-03-10T00:00:00.000Z",
    fact: orderFact,
    idempotencyKey: "order-activate",
    recordedAt: "2026-03-01T00:00:00.000Z",
  });
  await assert.rejects(
    () =>
      ctx.grantCommands.correctGrantDates({
        grantId: pending.id,
        startsAt: "2026-03-11T00:00:00.000Z",
        actorId: "actor-order",
        reason: "correccion anterior a la activacion",
        idempotencyKey: "order-correct-before-activation",
        recordedAt: "2026-03-01T00:00:00.000Z",
      }),
    nameIs("GrantDateCorrectionOutOfOrderError"),
  );
  await ctx.grantCommands.correctGrantDates({
    grantId: pending.id,
    startsAt: "2026-03-15T00:00:00.000Z",
    actorId: "actor-order",
    reason: "correccion 1",
    idempotencyKey: "order-correct-1",
    recordedAt: "2026-03-05T00:00:00.000Z",
  });
  await assert.rejects(
    () =>
      ctx.grantCommands.correctGrantDates({
        grantId: pending.id,
        startsAt: "2026-03-20T00:00:00.000Z",
        actorId: "actor-order",
        reason: "correccion 2",
        idempotencyKey: "order-correct-2",
        recordedAt: "2026-03-05T00:00:00.000Z",
      }),
    nameIs("GrantDateCorrectionOutOfOrderError"),
  );
});

test("pending activation can be completed with a new audited fact and consistent dedupe", async () => {
  const ctx = setup();
  const { snapshot } = await createPolicySnapshot(ctx);
  const pending = await registerPendingGrant(ctx, snapshot, { factId: "fact-completion" });
  const unresolved = await ctx.grantCommands.activateGrant({
    grantId: pending.id,
    startsAt: null,
    pendingReason: "awaiting activation",
    idempotencyKey: "pending-1",
    recordedAt: "2026-05-02T00:00:00.000Z",
  });
  assert.equal(unresolved.status, "pending");
  const completed = await ctx.grantCommands.activateGrant({
    grantId: pending.id,
    startsAt: "2026-05-10T00:00:00.000Z",
    fact: SOURCE_FACT,
    idempotencyKey: "complete-1",
    actorId: "actor-complete",
    reason: "activacion real",
    recordedAt: "2026-05-03T00:00:00.000Z",
  });
  assert.equal(completed.startsAt, "2026-05-10T00:00:00.000Z");
  assert.equal(completed.history.activations.length, 2);
  assert.equal(completed.history.activations[0].pendingReason, "awaiting activation");

  const replay = await ctx.grantCommands.activateGrant({
    grantId: pending.id,
    startsAt: "2026-05-10T00:00:00.000Z",
    fact: SOURCE_FACT,
    idempotencyKey: "complete-2",
    actorId: "actor-complete",
    reason: "activacion real",
    recordedAt: "2026-05-04T00:00:00.000Z",
  });
  assert.equal(replay.startsAt, "2026-05-10T00:00:00.000Z");
  assert.equal(replay.history.activations.length, 2);

  await assert.rejects(
    () =>
      ctx.grantCommands.activateGrant({
        grantId: pending.id,
        startsAt: "2026-05-10T00:00:00.000Z",
        fact: SOURCE_FACT,
        idempotencyKey: "complete-3",
        actorId: "actor-other",
        reason: "activacion real",
        recordedAt: "2026-05-04T00:00:00.000Z",
      }),
    (error) => error instanceof GrantError && error.name === "GrantActivationConflictError",
  );
});

test("historical expired grants stay expired and cannot be activated without an authorized correction", async () => {
  const ctx = setup();
  const { snapshot } = await createPolicySnapshot(ctx);
  const baseFact = {
    producer: "billing",
    factKind: "invoice",
    factId: "fact-expired",
    sourceDocumentId: "doc-expired",
    sourceLineId: "line-expired",
  };
  const imported = await ctx.grantCommands.importGrant({
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot,
    sourceFact: baseFact,
    actorId: "actor-import",
    reason: "Importacion historica vencida",
    recordedAt: "2026-05-01T10:00:00.000Z",
    historicalState: "expired",
    historicalFactVerified: true,
  });
  const coverage = await ctx.grantQueries.getCoverage({
    grantId: imported.id,
    at: "2026-06-01T00:00:00.000Z",
  });
  assert.equal(coverage.status, "expired");
  await assert.rejects(
    () =>
      ctx.grantCommands.activateGrant({
        grantId: imported.id,
        startsAt: "2026-05-15T00:00:00.000Z",
        idempotencyKey: "expired-activate",
      }),
    (error) => error instanceof GrantError && error.name === "GrantExpiredError",
  );
  await assert.rejects(
    () =>
      ctx.grantCommands.importGrant({
        direction: "issued",
        subject: quantitySubject(),
        counterpartyId: "counterparty-1",
        snapshot,
        sourceFact: { ...baseFact, factId: "fact-expired-contradictory" },
        actorId: "actor-import",
        reason: "Importacion contradictoria",
        recordedAt: "2026-05-01T10:00:00.000Z",
        startsAt: "2026-04-25T00:00:00.000Z",
        endsAt: "2026-05-25T00:00:00.000Z",
        historicalState: "expired",
        historicalFactVerified: true,
      }),
    (error) => error instanceof GrantError && error.name === "InvalidGrantHistoricalStateError",
  );
  const corrected = await ctx.grantCommands.correctGrantDates({
    grantId: imported.id,
    startsAt: "2026-06-01T00:00:00.000Z",
    actorId: "actor-fix",
    reason: "correccion autorizada",
    idempotencyKey: "expired-correct",
    recordedAt: "2026-06-15T00:00:00.000Z",
  });
  assert.equal(corrected.status, "active");
});

test("lifecycle events: pending activation emits no activated event and cancellation emits once", async () => {
  const ctx = setup();
  const { snapshot } = await createPolicySnapshot(ctx, { term: { length: 1, unit: "month" } });
  const grant = await registerPendingGrant(ctx, snapshot, { factId: "event-fact-1" });
  assert.equal(
    ctx.store.outbox
      .listMessages()
      .filter((message) => message.topic === "warranty.grant-activated").length,
    0,
  );

  await ctx.grantCommands.activateGrant({
    grantId: grant.id,
    startsAt: null,
    pendingReason: "awaiting activation",
    idempotencyKey: "event-pending",
    recordedAt: "2026-05-02T00:00:00.000Z",
  });
  assert.equal(
    ctx.store.outbox
      .listMessages()
      .filter((message) => message.topic === "warranty.grant-activated").length,
    0,
  );

  await ctx.grantCommands.activateGrant({
    grantId: grant.id,
    startsAt: "2026-05-10T00:00:00.000Z",
    fact: SOURCE_FACT,
    idempotencyKey: "event-complete",
    recordedAt: "2026-05-03T00:00:00.000Z",
  });
  let activated = ctx.store.outbox
    .listMessages()
    .filter((message) => message.topic === "warranty.grant-activated");
  assert.equal(activated.length, 1);
  assert.equal(activated[0].aggregateId, grant.id);
  assert.equal(activated[0].payload.payloadVersion, 1);
  assert.equal(activated[0].payload.startsAt, "2026-05-10T00:00:00.000Z");

  await ctx.grantCommands.cancelGrant({
    grantId: grant.id,
    actorId: "actor-cancel",
    reason: "anulacion",
    idempotencyKey: "event-cancel",
    recordedAt: "2026-05-04T00:00:00.000Z",
  });
  const cancelled = ctx.store.outbox
    .listMessages()
    .filter((message) => message.topic === "warranty.grant-cancelled");
  assert.equal(cancelled.length, 1);
  assert.equal(cancelled[0].aggregateId, grant.id);
  activated = ctx.store.outbox
    .listMessages()
    .filter((message) => message.topic === "warranty.grant-activated");
  assert.equal(activated.length, 1);
});
