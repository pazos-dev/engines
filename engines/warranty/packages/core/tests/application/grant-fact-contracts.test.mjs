import test from "node:test";
import assert from "node:assert/strict";
import {
  CompanyScope,
  GrantCommands,
  GrantError,
  GrantQueries,
  IdempotencyError,
  InMemoryWarrantyPolicyStore,
  PolicyCommands,
  WarrantyIntegrationError,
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

function setup() {
  const scope = new CompanyScope("company-a", "scope-actor");
  const store = new InMemoryWarrantyPolicyStore(scope);
  return {
    store,
    policyCommands: new PolicyCommands(store, { idGenerator: createIds("policy") }),
    grantCommands: new GrantCommands(store, {
      idGenerator: createIds("grant"),
      clock: fixedClock(),
    }),
    grantQueries: new GrantQueries(store),
  };
}

function policyInput(overrides = {}) {
  return {
    name: "Contract policy",
    description: "Cobertura base",
    direction: "issued",
    startsOn: "invoice",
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
  const policy = await ctx.policyCommands.createPolicy(policyInput(overrides));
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
    physicalReferences: [],
    ...overrides,
  };
}

function unitSubject(unitId = "unit-1") {
  return {
    kind: "unit",
    sellableId: "sellable-1",
    unitId,
    physicalReferences: [],
  };
}

function deliveryInput(snapshot, overrides = {}) {
  return {
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot,
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: overrides.factId ?? "delivery-1",
      sourceDocumentId: "doc-1",
      sourceLineId: "line-1",
    },
    recordedAt: "2026-04-01T10:00:00.000Z",
    occurredAt: "2026-04-01T10:00:00.000Z",
    ...overrides,
  };
}

function assertPending(error) {
  assert.ok(error instanceof WarrantyIntegrationError);
  assert.equal(error.name, "WarrantyFactGrantPendingError");
  assert.equal(error.classification, "pending");
  return true;
}

test("invoice fact contract activates an invoice-start grant with replay, conflict and out-of-order handling", async () => {
  const ctx = setup();
  const { snapshot } = await createPolicySnapshot(ctx, { startsOn: "invoice" });
  const grant = await ctx.grantCommands.registerGrant(
    deliveryInput(snapshot, { id: "grant-invoice" }),
  );
  assert.equal(grant.startsAt, undefined);

  const invoiceFact = {
    grantId: "grant-invoice",
    factId: "invoice-1",
    sourceDocumentId: "sale-1",
    sourceLineId: "line-1",
    occurredAt: "2026-04-05T12:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "2.50" },
    idempotencyKey: "warranty:invoice:invoice-1:grant-invoice",
    recordedAt: "2026-04-05T12:01:00.000Z",
  };
  const activated = await ctx.grantCommands.activateFromInvoiceFact(invoiceFact);
  assert.equal(activated.status, "active");
  assert.equal(activated.startsAt, "2026-04-05T12:00:00.000Z");
  assert.equal(activated.endsAt, "2026-05-05T12:00:00.000Z");
  assert.equal(activated.history.activations.length, 1);
  assert.equal(activated.history.activations[0].trigger, "invoice");
  assert.equal(activated.history.activations[0].startsAt, "2026-04-05T12:00:00.000Z");
  assert.deepEqual(activated.balance, {
    granted: "2.50",
    pending: "0.00",
    reserved: "0",
    transferred: "0",
    terminated: "0",
    available: "2.50",
  });

  const activeAt = await ctx.grantQueries.getCoverage({
    grantId: "grant-invoice",
    at: "2026-04-06T00:00:00.000Z",
  });
  assert.equal(activeAt.status, "active");

  const replay = await ctx.grantCommands.activateFromInvoiceFact({
    ...invoiceFact,
    recordedAt: "2026-04-06T12:00:00.000Z",
  });
  assert.deepEqual(replay, activated);

  await assert.rejects(
    () =>
      ctx.grantCommands.activateFromInvoiceFact({
        ...invoiceFact,
        occurredAt: "2026-04-07T12:00:00.000Z",
      }),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
  );
  await assert.rejects(
    () =>
      ctx.grantCommands.activateFromInvoiceFact({
        ...invoiceFact,
        occurredAt: "2026-04-08T12:00:00.000Z",
        idempotencyKey: "warranty:invoice:invoice-2:grant-invoice",
        factId: "invoice-2",
      }),
    (error) => error instanceof GrantError && error.name === "GrantActivationConflictError",
  );

  // Slice que no coincide con el sujeto es un hecho malformado permanente.
  await assert.rejects(
    () =>
      ctx.grantCommands.activateFromInvoiceFact({
        ...invoiceFact,
        slice: { kind: "quantity", sellableId: "sellable-1", quantity: "3" },
        idempotencyKey: "warranty:invoice:bad-slice",
      }),
    (error) =>
      error instanceof WarrantyIntegrationError &&
      error.name === "InvalidWarrantyFactError" &&
      error.classification === "permanent",
  );

  // Out-of-order: la factura llega antes que la entrega; queda pendiente y reintenta despues.
  await assert.rejects(
    () => ctx.grantCommands.activateFromInvoiceFact({ ...invoiceFact, grantId: "grant-late" }),
    assertPending,
  );
  const late = await ctx.grantCommands.registerGrant(
    deliveryInput(snapshot, { id: "grant-late", factId: "delivery-late" }),
  );
  assert.equal(late.id, "grant-late");
  const lateActivated = await ctx.grantCommands.activateFromInvoiceFact({
    ...invoiceFact,
    grantId: "grant-late",
    idempotencyKey: "warranty:invoice:invoice-1:grant-late",
  });
  assert.equal(lateActivated.startsAt, "2026-04-05T12:00:00.000Z");
});

test("activation fact contract activates an activation-start grant with unit slices and out-of-order retry", async () => {
  const ctx = setup();
  const { snapshot } = await createPolicySnapshot(ctx, { startsOn: "activation" }, "unit");
  const grant = await ctx.grantCommands.registerGrant(
    deliveryInput(snapshot, { id: "grant-activation", subject: unitSubject("unit-1") }),
  );
  assert.equal(grant.startsAt, undefined);

  const activationFact = {
    grantId: "grant-activation",
    factId: "activation-1",
    sourceDocumentId: "activation-doc",
    sourceLineId: "line-1",
    occurredAt: "2026-04-10T08:00:00.000Z",
    slice: { kind: "unit", sellableId: "sellable-1", unitId: "unit-1" },
    actorId: "actor-activation",
    reason: "Activacion en mostrador",
    idempotencyKey: "warranty:activation:activation-1:grant-activation",
    recordedAt: "2026-04-10T08:01:00.000Z",
  };
  const activated = await ctx.grantCommands.activateFromActivationFact(activationFact);
  assert.equal(activated.startsAt, "2026-04-10T08:00:00.000Z");
  assert.equal(activated.endsAt, "2026-05-10T08:00:00.000Z");
  assert.equal(activated.subject.kind, "unit");
  assert.equal(activated.subject.unitId, "unit-1");
  assert.equal(activated.history.activations[0].trigger, "activation");
  assert.equal(activated.history.activations[0].actorId, "actor-activation");

  const replay = await ctx.grantCommands.activateFromActivationFact({
    ...activationFact,
    recordedAt: "2026-04-11T08:01:00.000Z",
  });
  assert.deepEqual(replay, activated);

  await assert.rejects(
    () =>
      ctx.grantCommands.activateFromActivationFact({
        ...activationFact,
        occurredAt: "2026-04-12T08:00:00.000Z",
      }),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
  );
  await assert.rejects(
    () =>
      ctx.grantCommands.activateFromActivationFact({
        ...activationFact,
        occurredAt: "2026-04-13T08:00:00.000Z",
        factId: "activation-2",
        idempotencyKey: "warranty:activation:activation-2:grant-activation",
      }),
    (error) => error instanceof GrantError && error.name === "GrantActivationConflictError",
  );

  await assert.rejects(
    () =>
      ctx.grantCommands.activateFromActivationFact({
        ...activationFact,
        grantId: "missing-activation-grant",
      }),
    assertPending,
  );
  const late = await ctx.grantCommands.registerGrant(
    deliveryInput(snapshot, {
      id: "grant-activation-late",
      subject: unitSubject("unit-2"),
      factId: "delivery-late-unit",
    }),
  );
  assert.equal(late.id, "grant-activation-late");
  const lateActivated = await ctx.grantCommands.activateFromActivationFact({
    ...activationFact,
    grantId: "grant-activation-late",
    slice: { kind: "unit", sellableId: "sellable-1", unitId: "unit-2" },
    idempotencyKey: "warranty:activation:activation-1:grant-activation-late",
  });
  assert.equal(lateActivated.startsAt, "2026-04-10T08:00:00.000Z");

  await assert.rejects(
    () =>
      ctx.grantCommands.activateFromActivationFact({
        ...activationFact,
        actorId: " ",
        idempotencyKey: "warranty:activation:bad-actor",
      }),
    (error) => error instanceof GrantError && error.name === "InvalidGrantActorIdError",
  );
});

test("invoice fact contract distributes partial quantity slices without duplicating coverage", async () => {
  const ctx = setup();
  const { snapshot } = await createPolicySnapshot(ctx, { startsOn: "invoice" }, "quantity");
  const grant = await ctx.grantCommands.registerGrant(
    deliveryInput(snapshot, {
      id: "grant-partial-invoice",
      subject: quantitySubject({ quantity: "10" }),
      factId: "delivery-partial",
    }),
  );
  assert.equal(grant.startsAt, undefined);
  const beforeSlices = await ctx.grantQueries.getCoverage({
    grantId: "grant-partial-invoice",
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

  const first = await ctx.grantCommands.activateFromInvoiceFact({
    grantId: "grant-partial-invoice",
    factId: "invoice-partial-1",
    sourceDocumentId: "sale-partial",
    sourceLineId: "line-1",
    occurredAt: "2026-04-05T12:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "4" },
    idempotencyKey: "warranty:invoice:partial-1",
    recordedAt: "2026-04-05T12:01:00.000Z",
  });
  assert.equal(first.startsAt, "2026-04-05T12:00:00.000Z");
  assert.equal(first.endsAt, "2026-05-05T12:00:00.000Z");
  assert.equal(first.history.activations.length, 1);
  assert.deepEqual(first.balance, {
    granted: "10",
    pending: "6",
    reserved: "0",
    transferred: "0",
    terminated: "0",
    available: "4",
  });

  const second = await ctx.grantCommands.activateFromInvoiceFact({
    grantId: "grant-partial-invoice",
    factId: "invoice-partial-2",
    sourceDocumentId: "sale-partial",
    sourceLineId: "line-1",
    occurredAt: "2026-04-06T12:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "6" },
    idempotencyKey: "warranty:invoice:partial-2",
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

  const bothActive = await ctx.grantQueries.getCoverage({
    grantId: "grant-partial-invoice",
    at: "2026-04-20T00:00:00.000Z",
  });
  assert.equal(bothActive.status, "active");
  assert.equal(bothActive.startsAt, "2026-04-05T12:00:00.000Z");
  assert.equal(bothActive.endsAt, "2026-05-06T12:00:00.000Z");
  assert.equal(bothActive.balance.available, "10");
  assert.equal(bothActive.balance.pending, "0");

  const afterFirstExpiry = await ctx.grantQueries.getCoverage({
    grantId: "grant-partial-invoice",
    at: "2026-05-05T12:00:00.000Z",
  });
  assert.equal(afterFirstExpiry.status, "active");
  assert.equal(afterFirstExpiry.startsAt, "2026-04-05T12:00:00.000Z");
  assert.equal(afterFirstExpiry.endsAt, "2026-05-06T12:00:00.000Z");
  assert.equal(afterFirstExpiry.balance.available, "6");
  assert.equal(afterFirstExpiry.balance.pending, "0");

  const bothExpired = await ctx.grantQueries.getCoverage({
    grantId: "grant-partial-invoice",
    at: "2026-05-06T12:00:00.000Z",
  });
  assert.equal(bothExpired.status, "expired");
  assert.equal(bothExpired.balance.available, "0");
  assert.equal(bothExpired.balance.pending, "0");

  const afterFirstOnly = await ctx.grantQueries.getCoverage({
    grantId: "grant-partial-invoice",
    at: "2026-04-05T13:00:00.000Z",
  });
  assert.equal(afterFirstOnly.balance.available, "4");
  assert.equal(afterFirstOnly.balance.pending, "6");
  const beforeFirstRecorded = await ctx.grantQueries.getCoverage({
    grantId: "grant-partial-invoice",
    at: "2026-04-05T12:00:30.000Z",
  });
  assert.equal(beforeFirstRecorded.balance.available, "0");
  assert.equal(beforeFirstRecorded.balance.pending, "10");
  const beforeSecondOccurred = await ctx.grantQueries.getCoverage({
    grantId: "grant-partial-invoice",
    at: "2026-04-06T11:00:00.000Z",
  });
  assert.equal(beforeSecondOccurred.balance.available, "4");
  assert.equal(beforeSecondOccurred.balance.pending, "6");

  await assert.rejects(
    () =>
      ctx.grantCommands.activateFromInvoiceFact({
        grantId: "grant-partial-invoice",
        factId: "invoice-partial-early",
        sourceDocumentId: "sale-partial",
        sourceLineId: "line-1",
        occurredAt: "2026-04-04T12:00:00.000Z",
        slice: { kind: "quantity", sellableId: "sellable-1", quantity: "1" },
        idempotencyKey: "warranty:invoice:partial-early",
        recordedAt: "2026-04-07T12:01:00.000Z",
      }),
    (error) => error instanceof GrantError && error.name === "GrantActivationConflictError",
  );

  await assert.rejects(
    () =>
      ctx.grantCommands.activateFromInvoiceFact({
        grantId: "grant-partial-invoice",
        factId: "invoice-partial-3",
        sourceDocumentId: "sale-partial",
        sourceLineId: "line-1",
        occurredAt: "2026-04-07T12:00:00.000Z",
        slice: { kind: "quantity", sellableId: "sellable-1", quantity: "1" },
        idempotencyKey: "warranty:invoice:partial-3",
        recordedAt: "2026-04-07T12:01:00.000Z",
      }),
    (error) =>
      error instanceof WarrantyIntegrationError &&
      error.name === "InvalidWarrantyFactError" &&
      error.classification === "permanent",
  );

  const replay = await ctx.grantCommands.activateFromInvoiceFact({
    grantId: "grant-partial-invoice",
    factId: "invoice-partial-1",
    sourceDocumentId: "sale-partial",
    sourceLineId: "line-1",
    occurredAt: "2026-04-05T12:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "4" },
    idempotencyKey: "warranty:invoice:partial-1",
    recordedAt: "2026-04-08T12:01:00.000Z",
  });
  assert.deepEqual(replay, first);
});

test("invoice fact contract rejects new slices on cancelled or annulled grants while replaying processed facts", async () => {
  const ctx = setup();
  const { snapshot } = await createPolicySnapshot(ctx, { startsOn: "invoice" }, "quantity");
  await ctx.grantCommands.registerGrant(
    deliveryInput(snapshot, {
      id: "grant-cancelled-invoice",
      subject: quantitySubject({ quantity: "10" }),
      factId: "delivery-cancelled-invoice",
    }),
  );
  const firstFact = {
    grantId: "grant-cancelled-invoice",
    factId: "cancelled-invoice-1",
    sourceDocumentId: "sale-cancelled",
    sourceLineId: "line-1",
    occurredAt: "2026-04-05T12:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "4" },
    idempotencyKey: "warranty:invoice:cancelled:1",
    recordedAt: "2026-04-05T12:01:00.000Z",
  };
  const first = await ctx.grantCommands.activateFromInvoiceFact(firstFact);
  assert.equal(first.balance.available, "4");
  const cancelled = await ctx.grantCommands.cancelGrant({
    grantId: "grant-cancelled-invoice",
    actorId: "actor-cancel",
    reason: "Anulacion autorizada",
    idempotencyKey: "cancel-invoice-grant",
    recordedAt: "2026-04-05T13:00:00.000Z",
  });
  assert.equal(cancelled.status, "cancelled");
  const activatedEvents = () =>
    ctx.store.outbox
      .listMessages()
      .filter(
        (message) =>
          message.topic === "warranty.grant-activated" &&
          message.aggregateId === "grant-cancelled-invoice",
      );
  assert.equal(activatedEvents().length, 1);
  const coverageBefore = await ctx.grantQueries.getCoverage({
    grantId: "grant-cancelled-invoice",
    at: "2026-04-06T12:01:00.000Z",
  });

  await assert.rejects(
    () =>
      ctx.grantCommands.activateFromInvoiceFact({
        ...firstFact,
        factId: "cancelled-invoice-2",
        idempotencyKey: "warranty:invoice:cancelled:2",
        occurredAt: "2026-04-06T12:00:00.000Z",
        recordedAt: "2026-04-06T12:01:00.000Z",
        slice: { kind: "quantity", sellableId: "sellable-1", quantity: "6" },
      }),
    (error) => error instanceof GrantError && error.name === "GrantCancelledError",
  );
  assert.equal(activatedEvents().length, 1);
  assert.deepEqual(
    await ctx.grantQueries.getCoverage({
      grantId: "grant-cancelled-invoice",
      at: "2026-04-06T12:01:00.000Z",
    }),
    coverageBefore,
  );
  assert.equal(coverageBefore.status, "cancelled");
  assert.equal(coverageBefore.balance.available, "4");
  assert.equal(coverageBefore.balance.pending, "6");

  const replay = await ctx.grantCommands.activateFromInvoiceFact({
    ...firstFact,
    recordedAt: "2026-04-07T12:01:00.000Z",
  });
  assert.deepEqual(replay, first);
  const sameFactReplay = await ctx.grantCommands.activateFromInvoiceFact({
    ...firstFact,
    idempotencyKey: "warranty:invoice:cancelled:1-natural",
    recordedAt: "2026-04-08T12:01:00.000Z",
  });
  assert.equal(sameFactReplay.status, "cancelled");
  assert.equal(sameFactReplay.balance.available, "4");
  assert.equal(sameFactReplay.balance.pending, "6");
  assert.equal(activatedEvents().length, 1);

  await ctx.grantCommands.importGrant({
    id: "grant-annulled-invoice",
    direction: "issued",
    subject: quantitySubject({ quantity: "10" }),
    counterpartyId: "counterparty-1",
    snapshot,
    actorId: "actor-import",
    reason: "Historical annulled grant",
    sourceFact: {
      producer: "host-import",
      factKind: "historical-order",
      factId: "annulled-invoice-grant",
      sourceDocumentId: "doc-annulled",
      sourceLineId: "line-1",
    },
    recordedAt: "2026-04-01T10:00:00.000Z",
    occurredAt: "2026-04-01T09:00:00.000Z",
    historicalState: "annulled",
    historicalFactVerified: true,
  });
  const annulledBefore = await ctx.grantQueries.getCoverage({
    grantId: "grant-annulled-invoice",
    at: "2026-04-06T12:01:00.000Z",
  });
  assert.equal(annulledBefore.status, "cancelled");
  await assert.rejects(
    () =>
      ctx.grantCommands.activateFromInvoiceFact({
        grantId: "grant-annulled-invoice",
        factId: "annulled-invoice-1",
        sourceDocumentId: "sale-annulled",
        sourceLineId: "line-1",
        occurredAt: "2026-04-05T12:00:00.000Z",
        slice: { kind: "quantity", sellableId: "sellable-1", quantity: "4" },
        idempotencyKey: "warranty:invoice:annulled:1",
        recordedAt: "2026-04-05T12:01:00.000Z",
      }),
    (error) => error instanceof GrantError && error.name === "GrantCancelledError",
  );
  assert.deepEqual(
    await ctx.grantQueries.getCoverage({
      grantId: "grant-annulled-invoice",
      at: "2026-04-06T12:01:00.000Z",
    }),
    annulledBefore,
  );
  assert.equal(
    ctx.store.outbox
      .listMessages()
      .filter(
        (message) =>
          message.topic === "warranty.grant-activated" &&
          message.aggregateId === "grant-annulled-invoice",
      ).length,
    0,
  );
});

test("invoice fact coverage honors effective date correction beyond original slice term", async () => {
  const ctx = setup();
  const { snapshot } = await createPolicySnapshot(ctx, { startsOn: "invoice" }, "quantity");
  await ctx.grantCommands.registerGrant(
    deliveryInput(snapshot, {
      id: "grant-corrected-invoice",
      subject: quantitySubject({ quantity: "10" }),
      factId: "delivery-corrected",
    }),
  );
  const first = await ctx.grantCommands.activateFromInvoiceFact({
    grantId: "grant-corrected-invoice",
    factId: "invoice-corrected-1",
    sourceDocumentId: "sale-corrected",
    sourceLineId: "line-1",
    occurredAt: "2026-04-05T12:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "4" },
    idempotencyKey: "warranty:invoice:corrected-1",
    recordedAt: "2026-04-05T12:01:00.000Z",
  });
  assert.equal(first.balance.available, "4");
  await ctx.grantCommands.correctGrantDates({
    grantId: "grant-corrected-invoice",
    startsAt: "2026-05-01T00:00:00.000Z",
    actorId: "actor-correction",
    reason: "fecha corregida",
    idempotencyKey: "correct-corrected-invoice",
    recordedAt: "2026-04-10T12:00:00.000Z",
  });
  const corrected = await ctx.grantQueries.getCoverage({
    grantId: "grant-corrected-invoice",
    at: "2026-05-15T00:00:00.000Z",
  });
  assert.equal(corrected.status, "active");
  assert.deepEqual(corrected.balance, {
    granted: "10",
    pending: "6",
    reserved: "0",
    transferred: "0",
    terminated: "0",
    available: "4",
  });
});
