import test from "node:test";
import assert from "node:assert/strict";
import {
  CompanyScope,
  GrantCommands,
  GrantError,
  GrantQueries,
  IdempotencyError,
  InMemoryWarrantyPolicyStore,
  OutboxError,
  PolicyCommands,
  WarrantyFactCommands,
} from "../../dist/internal.js";
import { quantityDeliveryEnvelope } from "../support/billing-warranty-fixtures.mjs";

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
  const policyCommands = new PolicyCommands(store, {
    idGenerator: createIds(`${prefix}-policy`),
  });
  const grantCommands = new GrantCommands(store, {
    idGenerator: createIds(`${prefix}-grant`),
    clock: fixedClock(),
  });
  return { scope, store, policyCommands, grantCommands };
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

async function createSnapshot(ctx, overrides = {}, tracking = "quantity") {
  const policy = await ctx.policyCommands.createPolicy(policyInput(overrides));
  await ctx.policyCommands.createPolicySnapshot({ policyId: policy.id, tracking });
  return { policyId: policy.id, policyVersion: 1, tracking };
}

function sourceFact(overrides = {}) {
  return {
    producer: "billing",
    factKind: "product-delivery",
    factId: "fact-1",
    sourceDocumentId: "doc-1",
    sourceLineId: "line-1",
    ...overrides,
  };
}

function quantitySubject(overrides = {}) {
  return { kind: "quantity", sellableId: "sellable-1", quantity: "2.50", ...overrides };
}

function unitSubject(unitId = "unit-1") {
  return { kind: "unit", sellableId: "sellable-1", unitId };
}

function registeredMessage(grantId) {
  return {
    id: `grant-registered:${grantId}`,
    topic: "warranty.grant-registered",
    aggregateId: grantId,
    idempotencyKey: `grant:${grantId}:registered`,
  };
}

test("grant events: registration emits a minimal deterministic event once", async () => {
  const ctx = setup();
  const snapshotRef = await createSnapshot(ctx);
  const input = {
    id: "grant-1",
    direction: "issued",
    subject: quantitySubject({
      physicalReferences: [{ type: "serial", value: "SN-1" }],
    }),
    counterpartyId: "counterparty-1",
    snapshot: { source: "policy", ...snapshotRef },
    sourceFact: sourceFact(),
    recordedAt: "2026-05-01T10:00:00.000Z",
    occurredAt: "2026-04-30T09:00:00.000Z",
    startsAt: "2026-05-02T12:00:00.000Z",
  };
  await ctx.grantCommands.registerGrant(input);

  const messages = ctx.store.outbox.listMessages();
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0], {
    ...registeredMessage("grant-1"),
    payload: {
      payloadVersion: 1,
      grantId: "grant-1",
      direction: "issued",
      origin: "billing",
      subject: { kind: "quantity", sellableId: "sellable-1", quantity: "2.50" },
      counterpartyId: "counterparty-1",
      sourceFact: {
        producer: "billing",
        factKind: "product-delivery",
        factId: "fact-1",
        sourceDocumentId: "doc-1",
        sourceLineId: "line-1",
      },
      snapshotRef: {
        policyId: snapshotRef.policyId,
        policyVersion: 1,
        schemaVersion: 1,
        tracking: "quantity",
      },
      occurredAt: "2026-04-30T09:00:00.000Z",
      startsAt: "2026-05-02T12:00:00.000Z",
      endsAt: "2026-06-02T12:00:00.000Z",
      recordedAt: "2026-05-01T10:00:00.000Z",
    },
    createdAt: messages[0].createdAt,
    updatedAt: messages[0].updatedAt,
    status: "pending",
  });
  const payload = messages[0].payload;
  assert.equal("snapshot" in payload, false);
  assert.equal("coverage" in payload, false);
  assert.equal("evidence" in payload, false);
  assert.equal("physicalReferences" in payload.subject, false);

  await ctx.grantCommands.registerGrant(input);
  assert.equal(ctx.store.outbox.listMessages().length, 1);

  const sameDocument = await ctx.grantCommands.registerGrant({
    ...input,
    id: "grant-2",
    sourceFact: sourceFact({ sourceLineId: "line-2" }),
  });
  assert.equal(sameDocument.id, "grant-2");
  const twoMessages = ctx.store.outbox.listMessages();
  assert.equal(twoMessages.length, 2);
  assert.deepEqual(
    twoMessages.map((message) => [message.topic, message.idempotencyKey]).toSorted(),
    [
      ["warranty.grant-registered", "grant:grant-1:registered"],
      ["warranty.grant-registered", "grant:grant-2:registered"],
    ],
  );

  await assert.rejects(
    () =>
      ctx.grantCommands.registerGrant({
        ...input,
        subject: quantitySubject({ quantity: "9" }),
      }),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
  );
  assert.equal(ctx.store.outbox.listMessages().length, 2);

  const unitSnapshot = await createSnapshot(
    ctx,
    { id: "policy-unit", name: "Unit policy" },
    "unit",
  );
  await ctx.grantCommands.registerGrant({
    id: "grant-unit",
    direction: "issued",
    subject: unitSubject("unit-1"),
    counterpartyId: "counterparty-1",
    snapshot: { source: "policy", ...unitSnapshot },
    sourceFact: sourceFact({ factId: "unit-fact", unitId: "unit-1" }),
    recordedAt: "2026-05-01T10:00:00.000Z",
  });
  const unitMessage = ctx.store.outbox
    .listMessages()
    .find((message) => message.id === "grant-registered:grant-unit");
  assert.deepEqual(unitMessage.payload.subject, {
    kind: "unit",
    sellableId: "sellable-1",
    unitId: "unit-1",
  });
  assert.equal("quantity" in unitMessage.payload.subject, false);
  assert.deepEqual(unitMessage.payload.sourceFact, {
    producer: "billing",
    factKind: "product-delivery",
    factId: "unit-fact",
    sourceDocumentId: "doc-1",
    sourceLineId: "line-1",
    unitId: "unit-1",
  });
});

test("grant events: manual, custom and import registrations emit once and replay silently", async () => {
  const ctx = setup();
  const snapshotRef = await createSnapshot(ctx);

  const manualInput = {
    id: "grant-manual",
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot: { source: "policy", ...snapshotRef },
    actorId: "actor-manual",
    reason: "Alta manual autorizada",
    idempotencyKey: "manual-key-1",
    recordedAt: "2026-05-01T10:00:00.000Z",
  };
  await ctx.grantCommands.registerManualGrant(manualInput);
  await ctx.grantCommands.registerManualGrant({
    ...manualInput,
    recordedAt: "2026-05-02T10:00:00.000Z",
  });
  let messages = ctx.store.outbox.listMessages();
  assert.equal(messages.length, 1);
  assert.equal(messages[0].id, "grant-registered:grant-manual");
  assert.equal(messages[0].payload.origin, "manual");
  assert.deepEqual(messages[0].payload.snapshotRef, {
    policyId: snapshotRef.policyId,
    policyVersion: 1,
    schemaVersion: 1,
    tracking: "quantity",
  });
  assert.equal("sourceFact" in messages[0].payload, false);
  assert.equal("occurredAt" in messages[0].payload, false);
  assert.equal("startsAt" in messages[0].payload, false);

  const customInput = {
    id: "grant-custom",
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot: {
      source: "custom",
      name: "Custom 1 month",
      startsOn: "manual",
      term: { length: 1, unit: "month" },
      coverage: { description: "Cobertura a medida" },
      replacementPolicy: "manual",
      tracking: "quantity",
    },
    actorId: "actor-custom",
    reason: "Condiciones negociadas",
    idempotencyKey: "custom-key-1",
    recordedAt: "2026-05-01T10:00:00.000Z",
  };
  await ctx.grantCommands.registerCustomGrant(customInput);
  await ctx.grantCommands.registerCustomGrant(customInput);
  messages = ctx.store.outbox.listMessages();
  assert.equal(messages.length, 2);
  const custom = messages.find((message) => message.id === "grant-registered:grant-custom");
  assert.equal(custom.payload.origin, "manual");
  assert.deepEqual(custom.payload.snapshotRef, { schemaVersion: 1, tracking: "quantity" });

  const importInput = {
    id: "grant-import",
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot: { source: "policy", ...snapshotRef },
    actorId: "actor-import",
    reason: "Migracion historica",
    sourceFact: sourceFact({
      producer: "host-import",
      factKind: "historical-order",
      factId: "order-1",
      sourceDocumentId: "doc-old-1",
    }),
    recordedAt: "2026-06-01T00:00:00.000Z",
    occurredAt: "2024-01-15T00:00:00.000Z",
    startsAt: "2024-01-15T00:00:00.000Z",
    historicalState: "expired",
    historicalFactVerified: true,
  };
  await ctx.grantCommands.importGrant(importInput);
  await ctx.grantCommands.importGrant({
    ...importInput,
    recordedAt: "2026-07-01T00:00:00.000Z",
  });
  messages = ctx.store.outbox.listMessages();
  assert.equal(messages.length, 3);
  const imported = messages.find((message) => message.id === "grant-registered:grant-import");
  assert.equal(imported.payload.origin, "import");
  assert.equal(imported.payload.occurredAt, "2024-01-15T00:00:00.000Z");
  assert.equal(imported.payload.startsAt, "2024-01-15T00:00:00.000Z");
  assert.equal(imported.payload.endsAt, "2024-02-15T00:00:00.000Z");
  assert.equal(imported.payload.recordedAt, "2026-06-01T00:00:00.000Z");
});

test("grant events: activation emits only when a concrete activation fact is created", async () => {
  const ctx = setup();
  const snapshotRef = await createSnapshot(ctx);
  const grant = await ctx.grantCommands.registerGrant({
    id: "grant-activate",
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot: { source: "policy", ...snapshotRef },
    sourceFact: sourceFact({ factId: "act-grant-fact" }),
    recordedAt: "2026-05-01T10:00:00.000Z",
  });
  assert.equal(
    ctx.store.outbox.listMessages().filter((message) => message.id.startsWith("grant-activated:"))
      .length,
    0,
  );

  const pending = await ctx.grantCommands.activateGrant({
    grantId: grant.id,
    startsAt: null,
    pendingReason: "awaiting delivery date",
    idempotencyKey: "act-pending",
    recordedAt: "2026-05-02T00:00:00.000Z",
  });
  assert.equal(pending.status, "pending");
  assert.equal(
    ctx.store.outbox.listMessages().filter((message) => message.id.startsWith("grant-activated:"))
      .length,
    0,
  );

  const completed = await ctx.grantCommands.activateGrant({
    grantId: grant.id,
    startsAt: "2026-05-10T00:00:00.000Z",
    fact: sourceFact({ factId: "act-complete-fact" }),
    idempotencyKey: "act-complete",
    recordedAt: "2026-05-03T00:00:00.000Z",
  });
  const activation = completed.history.activations[1];
  let activatedMessages = ctx.store.outbox
    .listMessages()
    .filter((message) => message.id.startsWith("grant-activated:"));
  assert.equal(activatedMessages.length, 1);
  assert.deepEqual(activatedMessages[0], {
    id: `grant-activated:${grant.id}:${activation.id}`,
    topic: "warranty.grant-activated",
    aggregateId: grant.id,
    idempotencyKey: `grant:${grant.id}:activated:${activation.id}`,
    payload: {
      payloadVersion: 1,
      grantId: grant.id,
      activationId: activation.id,
      trigger: "delivery",
      startsAt: "2026-05-10T00:00:00.000Z",
      endsAt: "2026-06-10T00:00:00.000Z",
      recordedAt: "2026-05-03T00:00:00.000Z",
    },
    createdAt: activatedMessages[0].createdAt,
    updatedAt: activatedMessages[0].updatedAt,
    status: "pending",
  });

  await ctx.grantCommands.activateGrant({
    grantId: grant.id,
    startsAt: "2026-05-10T00:00:00.000Z",
    fact: sourceFact({ factId: "act-complete-fact" }),
    idempotencyKey: "act-complete",
    recordedAt: "2026-05-04T00:00:00.000Z",
  });
  await ctx.grantCommands.activateGrant({
    grantId: grant.id,
    startsAt: "2026-05-10T00:00:00.000Z",
    fact: sourceFact({ factId: "act-complete-fact" }),
    idempotencyKey: "act-complete-natural",
    recordedAt: "2026-05-05T00:00:00.000Z",
  });
  activatedMessages = ctx.store.outbox
    .listMessages()
    .filter((message) => message.id.startsWith("grant-activated:"));
  assert.equal(activatedMessages.length, 1);
});

test("grant events: partial invoice slices emit one deterministic activated event per slice and replay silently", async () => {
  const ctx = setup("company-partial-events", "partial");
  const snapshotRef = await createSnapshot(ctx, { startsOn: "invoice" });
  const grant = await ctx.grantCommands.registerGrant({
    id: "grant-partial-events",
    direction: "issued",
    subject: quantitySubject({ quantity: "10" }),
    counterpartyId: "counterparty-1",
    snapshot: { source: "policy", ...snapshotRef },
    sourceFact: sourceFact({ factKind: "invoice", factId: "partial-grant-fact" }),
    recordedAt: "2026-05-01T10:00:00.000Z",
  });
  const first = await ctx.grantCommands.activateFromInvoiceFact({
    grantId: grant.id,
    factId: "slice-1",
    sourceDocumentId: "doc-partial",
    sourceLineId: "line-1",
    occurredAt: "2026-04-05T12:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "4" },
    idempotencyKey: "partial-key-1",
    recordedAt: "2026-04-05T12:01:00.000Z",
  });
  assert.deepEqual(first.balance, {
    granted: "10",
    pending: "6",
    reserved: "0",
    transferred: "0",
    terminated: "0",
    available: "4",
  });
  const second = await ctx.grantCommands.activateFromInvoiceFact({
    grantId: grant.id,
    factId: "slice-2",
    sourceDocumentId: "doc-partial",
    sourceLineId: "line-1",
    occurredAt: "2026-04-06T12:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "6" },
    idempotencyKey: "partial-key-2",
    recordedAt: "2026-04-06T12:01:00.000Z",
  });
  assert.deepEqual(second.balance, {
    granted: "10",
    pending: "0",
    reserved: "0",
    transferred: "0",
    terminated: "0",
    available: "10",
  });
  assert.equal(first.history.activations.length, 1);
  assert.equal(second.history.activations.length, 1);

  const activationId = first.history.activations[0].id;
  const events = ctx.store.outbox
    .listMessages()
    .filter((message) => message.topic === "warranty.grant-activated");
  assert.equal(events.length, 2);
  const firstEvent = events.find((message) => message.id === `grant-activated:${grant.id}:slice-1`);
  const secondEvent = events.find(
    (message) => message.id === `grant-activated:${grant.id}:slice-2`,
  );
  assert.ok(firstEvent);
  assert.ok(secondEvent);
  assert.equal(firstEvent.idempotencyKey, `grant:${grant.id}:activated:slice-1`);
  assert.equal(firstEvent.aggregateId, grant.id);
  assert.deepEqual(firstEvent.payload, {
    payloadVersion: 1,
    grantId: grant.id,
    activationId,
    trigger: "invoice",
    startsAt: "2026-04-05T12:00:00.000Z",
    endsAt: "2026-05-05T12:00:00.000Z",
    recordedAt: "2026-04-05T12:01:00.000Z",
    factId: "slice-1",
    quantity: "4",
    sourceDocumentId: "doc-partial",
    sourceLineId: "line-1",
  });
  assert.equal(secondEvent.idempotencyKey, `grant:${grant.id}:activated:slice-2`);
  assert.equal(secondEvent.aggregateId, grant.id);
  assert.deepEqual(secondEvent.payload, {
    payloadVersion: 1,
    grantId: grant.id,
    activationId,
    trigger: "invoice",
    startsAt: "2026-04-06T12:00:00.000Z",
    endsAt: "2026-05-06T12:00:00.000Z",
    recordedAt: "2026-04-06T12:01:00.000Z",
    factId: "slice-2",
    quantity: "6",
    sourceDocumentId: "doc-partial",
    sourceLineId: "line-1",
  });

  await ctx.grantCommands.activateFromInvoiceFact({
    grantId: grant.id,
    factId: "slice-1",
    sourceDocumentId: "doc-partial",
    sourceLineId: "line-1",
    occurredAt: "2026-04-05T12:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "4" },
    idempotencyKey: "partial-key-1",
    recordedAt: "2026-04-07T12:01:00.000Z",
  });
  await ctx.grantCommands.activateFromInvoiceFact({
    grantId: grant.id,
    factId: "slice-1",
    sourceDocumentId: "doc-partial",
    sourceLineId: "line-1",
    occurredAt: "2026-04-05T12:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "4" },
    idempotencyKey: "partial-key-1-natural",
    recordedAt: "2026-04-08T12:01:00.000Z",
  });
  assert.equal(
    ctx.store.outbox
      .listMessages()
      .filter((message) => message.topic === "warranty.grant-activated").length,
    2,
  );
  assert.equal(ctx.store.outbox.listMessages().length, 3);
});

test("grant events: unit invoice slice reports implicit quantity one and unitId", async () => {
  const ctx = setup("company-unit-invoice", "unit-inv");
  const snapshotRef = await createSnapshot(ctx, { startsOn: "invoice" }, "unit");
  const queries = new GrantQueries(ctx.store);
  const grant = await ctx.grantCommands.registerGrant({
    id: "grant-unit-invoice",
    direction: "issued",
    subject: unitSubject("unit-1"),
    counterpartyId: "counterparty-1",
    snapshot: { source: "policy", ...snapshotRef },
    sourceFact: sourceFact({ factId: "unit-grant-fact", unitId: "unit-1" }),
    recordedAt: "2026-05-01T10:00:00.000Z",
  });
  const beforeSlices = await queries.getCoverage({
    grantId: grant.id,
    at: "2026-05-02T00:00:00.000Z",
  });
  assert.deepEqual(beforeSlices.balance, {
    granted: "1",
    pending: "1",
    reserved: "0",
    transferred: "0",
    terminated: "0",
    available: "0",
  });

  const coverage = await ctx.grantCommands.activateFromInvoiceFact({
    grantId: grant.id,
    factId: "unit-slice-1",
    sourceDocumentId: "doc-unit-invoice",
    occurredAt: "2026-05-03T00:00:00.000Z",
    slice: { kind: "unit", sellableId: "sellable-1", unitId: "unit-1" },
    idempotencyKey: "unit-invoice-1",
    recordedAt: "2026-05-03T01:00:00.000Z",
  });
  assert.deepEqual(coverage.balance, {
    granted: "1",
    pending: "0",
    reserved: "0",
    transferred: "0",
    terminated: "0",
    available: "1",
  });
  const beforeRecorded = await queries.getCoverage({
    grantId: grant.id,
    at: "2026-05-03T00:30:00.000Z",
  });
  assert.deepEqual(beforeRecorded.balance, {
    granted: "1",
    pending: "1",
    reserved: "0",
    transferred: "0",
    terminated: "0",
    available: "0",
  });
  const justBeforeExpiry = await queries.getCoverage({
    grantId: grant.id,
    at: "2026-06-02T23:59:59.999Z",
  });
  assert.equal(justBeforeExpiry.status, "active");
  assert.equal(justBeforeExpiry.balance.available, "1");
  assert.equal(justBeforeExpiry.balance.pending, "0");
  const atExpiry = await queries.getCoverage({
    grantId: grant.id,
    at: "2026-06-03T00:00:00.000Z",
  });
  assert.equal(atExpiry.status, "expired");
  assert.equal(atExpiry.balance.available, "0");
  assert.equal(atExpiry.balance.pending, "0");

  const events = ctx.store.outbox
    .listMessages()
    .filter((message) => message.topic === "warranty.grant-activated");
  assert.equal(events.length, 1);
  assert.equal(events[0].id, `grant-activated:${grant.id}:unit-slice-1`);
  assert.equal(events[0].idempotencyKey, `grant:${grant.id}:activated:unit-slice-1`);
  assert.deepEqual(events[0].payload, {
    payloadVersion: 1,
    grantId: grant.id,
    activationId: coverage.history.activations[0].id,
    trigger: "invoice",
    startsAt: "2026-05-03T00:00:00.000Z",
    endsAt: "2026-06-03T00:00:00.000Z",
    recordedAt: "2026-05-03T01:00:00.000Z",
    factId: "unit-slice-1",
    quantity: "1",
    unitId: "unit-1",
    sourceDocumentId: "doc-unit-invoice",
  });
  assert.equal("sourceLineId" in events[0].payload, false);
});

test("grant events: cancellation emits once on creation and replay is silent", async () => {
  const ctx = setup();
  const snapshotRef = await createSnapshot(ctx);
  const grant = await ctx.grantCommands.registerGrant({
    id: "grant-cancel",
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot: { source: "policy", ...snapshotRef },
    sourceFact: sourceFact({ factId: "cancel-grant-fact" }),
    recordedAt: "2026-05-01T10:00:00.000Z",
  });
  const cancelled = await ctx.grantCommands.cancelGrant({
    grantId: grant.id,
    actorId: "actor-cancel",
    reason: "Anulacion autorizada",
    idempotencyKey: "cancel-1",
    recordedAt: "2026-05-03T00:00:00.000Z",
  });
  const cancellationId = cancelled.history.cancellation.id;
  const messages = ctx.store.outbox
    .listMessages()
    .filter((message) => message.id.startsWith("grant-cancelled:"));
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0], {
    id: `grant-cancelled:${grant.id}:${cancellationId}`,
    topic: "warranty.grant-cancelled",
    aggregateId: grant.id,
    idempotencyKey: `grant:${grant.id}:cancelled:${cancellationId}`,
    payload: {
      payloadVersion: 1,
      grantId: grant.id,
      cancellationId,
      actorId: "actor-cancel",
      reason: "Anulacion autorizada",
      recordedAt: "2026-05-03T00:00:00.000Z",
    },
    createdAt: messages[0].createdAt,
    updatedAt: messages[0].updatedAt,
    status: "pending",
  });

  await ctx.grantCommands.cancelGrant({
    grantId: grant.id,
    actorId: "actor-cancel",
    reason: "Anulacion autorizada",
    idempotencyKey: "cancel-1",
    recordedAt: "2026-05-04T00:00:00.000Z",
  });
  await assert.rejects(
    () =>
      ctx.grantCommands.cancelGrant({
        grantId: grant.id,
        actorId: "actor-other",
        reason: "Otra",
        idempotencyKey: "cancel-2",
      }),
    (error) => error instanceof GrantError && error.name === "GrantAlreadyCancelledError",
  );
  assert.equal(
    ctx.store.outbox.listMessages().filter((message) => message.id.startsWith("grant-cancelled:"))
      .length,
    1,
  );
});

test("grant events: invoice and inbox paths emit registered and activated facts atomically", async () => {
  const invoiceCtx = setup("company-invoice", "inv");
  const invoiceSnapshot = await createSnapshot(invoiceCtx, { startsOn: "invoice" });
  const invoiceGrant = await invoiceCtx.grantCommands.registerGrant({
    id: "grant-invoice",
    direction: "issued",
    subject: quantitySubject(),
    counterpartyId: "counterparty-1",
    snapshot: { source: "policy", ...invoiceSnapshot },
    sourceFact: sourceFact({ factKind: "invoice", factId: "invoice-1" }),
    recordedAt: "2026-05-01T10:00:00.000Z",
  });
  assert.equal(invoiceCtx.store.outbox.listMessages().length, 1);
  const invoiceCoverage = await invoiceCtx.grantCommands.activateFromInvoiceFact({
    grantId: invoiceGrant.id,
    factId: "invoice-fact-1",
    sourceDocumentId: "doc-invoice",
    sourceLineId: "line-1",
    occurredAt: "2026-05-02T00:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "2.50" },
    idempotencyKey: "invoice-activate-1",
    recordedAt: "2026-05-02T01:00:00.000Z",
  });
  assert.deepEqual(invoiceCoverage.balance, {
    granted: "2.50",
    pending: "0.00",
    reserved: "0",
    transferred: "0",
    terminated: "0",
    available: "2.50",
  });
  const invoiceMessages = invoiceCtx.store.outbox.listMessages();
  assert.equal(invoiceMessages.length, 2);
  assert.deepEqual(invoiceMessages.map((message) => message.topic).toSorted(), [
    "warranty.grant-activated",
    "warranty.grant-registered",
  ]);
  const activatedMessage = invoiceMessages.find(
    (message) => message.topic === "warranty.grant-activated",
  );
  assert.ok(activatedMessage);
  const invoiceActivation = invoiceCoverage.history.activations[0];
  assert.equal(activatedMessage.id, `grant-activated:${invoiceGrant.id}:invoice-fact-1`);
  assert.equal(
    activatedMessage.idempotencyKey,
    `grant:${invoiceGrant.id}:activated:invoice-fact-1`,
  );
  assert.equal(activatedMessage.aggregateId, invoiceGrant.id);
  assert.deepEqual(activatedMessage.payload, {
    payloadVersion: 1,
    grantId: invoiceGrant.id,
    activationId: invoiceActivation.id,
    trigger: "invoice",
    startsAt: "2026-05-02T00:00:00.000Z",
    endsAt: "2026-06-02T00:00:00.000Z",
    recordedAt: "2026-05-02T01:00:00.000Z",
    factId: "invoice-fact-1",
    quantity: "2.50",
    sourceDocumentId: "doc-invoice",
    sourceLineId: "line-1",
  });
  assert.equal("unitId" in activatedMessage.payload, false);

  const inboxCtx = setup("company-a", "inbox");
  const factCommands = new WarrantyFactCommands(inboxCtx.store, {
    idGenerator: createIds("inbox"),
    clock: fixedClock("2026-04-01T10:10:00.000Z"),
  });
  const envelope = quantityDeliveryEnvelope();
  const consumed = await factCommands.consumeBillingFact(envelope);
  assert.equal(consumed.outcome, "grant");
  let inboxMessages = inboxCtx.store.outbox.listMessages();
  assert.equal(inboxMessages.length, 1);
  assert.equal(inboxMessages[0].id, `grant-registered:${consumed.grantId}`);
  assert.equal(inboxMessages[0].topic, "warranty.grant-registered");
  assert.equal(inboxMessages[0].payload.origin, "billing");
  assert.equal(inboxMessages[0].payload.direction, "issued");

  await factCommands.consumeBillingFact(envelope);
  inboxMessages = inboxCtx.store.outbox.listMessages();
  assert.equal(inboxMessages.length, 1);

  const pendingSnapshot = quantityDeliveryEnvelope(
    {
      deliveryId: "del-pending",
      sourceLineId: "line-pending",
      warrantyPolicy: { policyId: "missing-policy", tracking: "quantity" },
    },
    { messageId: "warranty:pending-outbox" },
  );
  await assert.rejects(() => factCommands.consumeBillingFact(pendingSnapshot));
  assert.equal(inboxCtx.store.outbox.listMessages().length, 1);
});

test("grant events: failed unit of work rolls back outbox and grant fact atomically", async () => {
  const ctx = setup();
  const snapshotRef = await createSnapshot(ctx);
  const queries = new GrantQueries(ctx.store);

  await assert.rejects(
    () =>
      ctx.store.run(ctx.store.scope, async () => {
        await ctx.store.outbox.enqueue({
          id: "rollback:1",
          topic: "warranty.test-event",
          aggregateId: "agg",
          idempotencyKey: "fact:rollback",
          payload: { payloadVersion: 1 },
        });
        throw new Error("abort");
      }),
    /abort/,
  );
  assert.equal(ctx.store.outbox.listMessages().length, 0);

  await ctx.store.run(ctx.store.scope, () =>
    ctx.store.outbox.enqueue({
      id: "grant-registered:grant-atomic",
      topic: "warranty.grant-registered",
      aggregateId: "grant-atomic",
      idempotencyKey: "grant:grant-atomic:registered",
      payload: { payloadVersion: 1 },
    }),
  );
  await assert.rejects(
    () =>
      ctx.grantCommands.registerGrant({
        id: "grant-atomic",
        direction: "issued",
        subject: quantitySubject(),
        counterpartyId: "counterparty-1",
        snapshot: { source: "policy", ...snapshotRef },
        sourceFact: sourceFact({ factId: "atomic-fact" }),
      }),
    (error) => error instanceof OutboxError && error.code === "OUTBOX_DUPLICATE_MESSAGE",
  );
  assert.equal(await queries.getGrant("grant-atomic"), null);
  assert.equal(ctx.store.outbox.listMessages().length, 1);
});
