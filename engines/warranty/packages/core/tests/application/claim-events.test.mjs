import test from "node:test";
import assert from "node:assert/strict";
import {
  ClaimCommands,
  ClaimId,
  ClaimQueries,
  CompanyScope,
  GrantCommands,
  GrantQueries,
  InMemoryWarrantyPolicyStore,
  OutboxError,
  PolicyCommands,
  buildResolutionRevisedEvent,
  resolutionRevisedPayload,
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

function fixedClock(iso = "2026-03-13T10:05:00.000Z") {
  const instant = new Date(iso);
  return { now: () => new Date(instant.getTime()) };
}

function setup() {
  const scope = new CompanyScope("company-events", "scope-actor");
  const store = new InMemoryWarrantyPolicyStore(scope);
  const policies = new PolicyCommands(store, { idGenerator: createIds("policy") });
  const grants = new GrantCommands(store, {
    idGenerator: createIds("grant"),
    clock: fixedClock("2026-01-01T00:00:00.000Z"),
  });
  const claims = new ClaimCommands(store, {
    idGenerator: createIds("exec"),
    clock: fixedClock(),
  });
  return {
    scope,
    store,
    policies,
    grants,
    claims,
    grantQueries: new GrantQueries(store),
    claimQueries: new ClaimQueries(store),
  };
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

function quantitySubject(quantity = "5") {
  return { kind: "quantity", sellableId: "sellable-1", quantity, physicalReferences: [] };
}

async function createActiveGrant(
  ctx,
  {
    id = "grant-1",
    policyId = "policy-1",
    tracking = "quantity",
    subject = quantitySubject(),
    replacementPolicy = "remaining",
  } = {},
) {
  await ctx.policies.createPolicy(policyInput({ id: policyId, replacementPolicy }));
  await ctx.policies.createPolicySnapshot({ policyId, tracking });
  return ctx.grants.registerManualGrant({
    id,
    direction: "issued",
    subject,
    counterpartyId: "counterparty-1",
    snapshot: { source: "policy", policyId, policyVersion: 1, tracking },
    actorId: "actor-grant",
    reason: "Alta manual",
    idempotencyKey: `manual-${id}`,
    recordedAt: "2026-02-01T00:00:00.000Z",
    startsAt: "2026-03-01T00:00:00.000Z",
  });
}

function line(kind, quantity, overrides = {}) {
  return { kind, quantity, ...overrides };
}

async function openReviewed(ctx, grantId, quantity, overrides = {}) {
  const id = overrides.id ?? "claim-1";
  const opened = await ctx.claims.openClaim({
    id,
    grantId,
    counterpartyId: "counterparty-1",
    quantity,
    description: "Falla de motor",
    actorId: "actor-open",
    openedAt: "2026-03-10T10:00:00.000Z",
    idempotencyKey: `open-${id}`,
    ...overrides,
  });
  return ctx.claims.startClaimReview({
    claimId: opened.id,
    expectedVersion: 1,
    actorId: "actor-review",
    at: "2026-03-11T09:00:00.000Z",
    idempotencyKey: `review-${opened.id}`,
  });
}

async function revise(ctx, claimId, expectedVersion, lines, overrides = {}) {
  return ctx.claims.reviseResolution({
    claimId,
    expectedVersion,
    actorId: "actor-resolution",
    reason: "Decision",
    lines,
    recordedAt: "2026-03-11T10:00:00.000Z",
    idempotencyKey: `res-${claimId}-${expectedVersion}`,
    ...overrides,
  });
}

async function approve(ctx, claimId, expectedVersion, overrides = {}) {
  return ctx.claims.approveClaim({
    claimId,
    expectedVersion,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: `approve-${claimId}-${expectedVersion}`,
    ...overrides,
  });
}

function executionInput(claimId, lineId, quantity, overrides = {}) {
  return {
    claimId,
    expectedVersion: 4,
    lineId,
    quantity,
    occurredAt: "2026-03-13T10:00:00.000Z",
    recordedAt: "2026-03-13T10:05:00.000Z",
    reference: {
      source: "workorder",
      resourceType: "work-order",
      resourceId: `wo-${claimId}-${lineId}-${quantity}`,
    },
    actorId: "actor-exec",
    idempotencyKey: `exec-${claimId}-${lineId}-${quantity}`,
    ...overrides,
  };
}

function messageOf(ctx, id) {
  return ctx.store.outbox.listMessages().find((message) => message.id === id);
}

function topics(ctx) {
  return ctx.store.outbox.listMessages().map((message) => message.topic);
}

function assertNoCompanyId(payload) {
  assert.equal("companyId" in payload, false);
}

test("claim events: openClaim emits a minimal deterministic event once and failures emit nothing", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, { id: "grant-open" });
  const input = {
    id: "claim-open",
    grantId: grant.id,
    counterpartyId: "counterparty-1",
    quantity: "2.50",
    description: "Falla de motor",
    evidence: [
      { documentId: "doc-b", kind: "photo" },
      { documentId: "doc-a", kind: "purchase-proof" },
    ],
    actorId: "actor-open",
    openedAt: "2026-03-10T10:00:00.000Z",
    idempotencyKey: "open-claim-open",
  };
  const claim = await ctx.claims.openClaim(input);
  const opened = messageOf(ctx, "claim-opened:claim-open");
  assert.ok(opened);
  assert.equal(opened.topic, "warranty.claim-opened");
  assert.equal(opened.aggregateId, claim.id);
  assert.equal(opened.idempotencyKey, "claim:claim-open:opened");
  assert.deepEqual(opened.payload, {
    payloadVersion: 1,
    claimId: "claim-open",
    grantId: "grant-open",
    counterpartyId: "counterparty-1",
    quantity: "2.50",
    status: "open",
    version: 1,
    actorId: "actor-open",
    openedAt: "2026-03-10T10:00:00.000Z",
    evidenceDocumentIds: ["doc-a", "doc-b"],
  });
  assertNoCompanyId(opened.payload);
  assert.equal("description" in opened.payload, false);
  assert.equal("history" in opened.payload, false);

  await ctx.claims.openClaim(input);
  assert.equal(
    ctx.store.outbox.listMessages().filter((message) => message.topic === "warranty.claim-opened")
      .length,
    1,
  );

  const related = await ctx.claims.openClaim({
    id: "claim-related-event",
    grantId: grant.id,
    counterpartyId: "counterparty-1",
    quantity: "1",
    description: "Relacionado",
    relatedClaimId: claim.id,
    actorId: "actor-open-2",
    openedAt: "2026-03-10T11:00:00.000Z",
    idempotencyKey: "open-related-event",
  });
  const relatedEvent = messageOf(ctx, "claim-opened:claim-related-event");
  assert.deepEqual(relatedEvent.payload, {
    payloadVersion: 1,
    claimId: related.id,
    grantId: "grant-open",
    counterpartyId: "counterparty-1",
    quantity: "1",
    status: "open",
    version: 1,
    actorId: "actor-open-2",
    openedAt: "2026-03-10T11:00:00.000Z",
    relatedClaimId: claim.id,
  });
  assert.equal("evidenceDocumentIds" in relatedEvent.payload, false);

  const before = ctx.store.outbox.listMessages().length;
  await assert.rejects(
    () =>
      ctx.claims.openClaim({
        ...input,
        id: "claim-over",
        quantity: "5.01",
        idempotencyKey: "open-over",
      }),
    (error) => error.name === "ClaimInsufficientCoverageError",
  );
  assert.equal(ctx.store.outbox.listMessages().length, before);
});

test("claim events: decisions emit approved, rejected and cancelled facts without execution facts", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, { id: "grant-decisions" });
  const claim = await openReviewed(ctx, grant.id, "2.50", { id: "claim-approve" });
  assert.equal(
    ctx.store.outbox.listMessages().filter((message) => message.topic === "warranty.claim-opened")
      .length,
    1,
  );
  const afterReview = ctx.store.outbox.listMessages().length;
  assert.equal(afterReview, 2);

  await revise(ctx, claim.id, 2, [
    line("repair", "1.50"),
    line("reject", "1", { description: "Sin cobertura" }),
  ]);
  const revised = messageOf(ctx, "claim-resolution-revised:claim-approve:1");
  assert.ok(revised);
  assert.equal(revised.topic, "warranty.resolution-revised");
  assert.equal(revised.aggregateId, claim.id);
  assert.equal(revised.idempotencyKey, "claim:claim-approve:resolution:1");
  assert.deepEqual(revised.payload, {
    payloadVersion: 1,
    claimId: "claim-approve",
    claimStatus: "inReview",
    version: 3,
    revision: 1,
    lines: [
      {
        lineId: "1",
        kind: "repair",
        quantity: "1.50",
        effect: "preserve",
        executedQuantity: "0",
        pendingQuantity: "1.50",
      },
      {
        lineId: "2",
        kind: "reject",
        quantity: "1",
        effect: "preserve",
        description: "Sin cobertura",
        executedQuantity: "0",
        pendingQuantity: "0",
      },
    ],
    effectiveQuantity: "1.50",
    allRejected: false,
    actorId: "actor-resolution",
    reason: "Decision",
    recordedAt: "2026-03-11T10:00:00.000Z",
  });
  assertNoCompanyId(revised.payload);

  const approved = await approve(ctx, claim.id, 3);
  assert.equal(approved.status, "approved");
  const approvedEvent = messageOf(ctx, "claim-approved:claim-approve:4");
  assert.ok(approvedEvent);
  assert.equal(approvedEvent.topic, "warranty.claim-approved");
  assert.equal(approvedEvent.aggregateId, claim.id);
  assert.equal(approvedEvent.idempotencyKey, "claim:claim-approve:approved:4");
  assert.deepEqual(approvedEvent.payload, {
    payloadVersion: 1,
    claimId: "claim-approve",
    grantId: "grant-decisions",
    status: "approved",
    version: 4,
    resolutionRevision: 1,
    lines: [
      {
        lineId: "1",
        kind: "repair",
        quantity: "1.50",
        effect: "preserve",
      },
    ],
    reservedQuantity: "1.50",
    actorId: "actor-approve",
    recordedAt: "2026-03-12T10:00:00.000Z",
  });
  assertNoCompanyId(approvedEvent.payload);
  assert.equal(topics(ctx).includes("warranty.execution-confirmed"), false);
  assert.equal(topics(ctx).includes("warranty.coverage-terminated"), false);
  assert.equal(topics(ctx).includes("warranty.claim-resolved"), false);

  const approvedCount = ctx.store.outbox.listMessages().length;
  await approve(ctx, claim.id, 3);
  assert.equal(ctx.store.outbox.listMessages().length, approvedCount);

  const cancelled = await ctx.claims.cancelClaim({
    claimId: claim.id,
    expectedVersion: 4,
    actorId: "actor-cancel",
    reason: "Desistimiento",
    at: "2026-03-12T12:00:00.000Z",
    idempotencyKey: "cancel-approve",
  });
  assert.equal(cancelled.status, "cancelled");
  const cancelledEvent = messageOf(ctx, "claim-cancelled:claim-approve:5");
  assert.ok(cancelledEvent);
  assert.equal(cancelledEvent.topic, "warranty.claim-cancelled");
  assert.equal(cancelledEvent.idempotencyKey, "claim:claim-approve:cancelled:5");
  assert.deepEqual(cancelledEvent.payload, {
    payloadVersion: 1,
    claimId: "claim-approve",
    grantId: "grant-decisions",
    status: "cancelled",
    version: 5,
    actorId: "actor-cancel",
    reason: "Desistimiento",
    closedAt: "2026-03-12T12:00:00.000Z",
  });
  assertNoCompanyId(cancelledEvent.payload);

  const rejectedClaim = await openReviewed(ctx, grant.id, "2", {
    id: "claim-reject",
    openedAt: "2026-03-10T12:00:00.000Z",
  });
  await revise(
    ctx,
    rejectedClaim.id,
    2,
    [line("reject", "2", { description: "Fuera de cobertura" })],
    {
      recordedAt: "2026-03-11T12:00:00.000Z",
      idempotencyKey: "res-reject",
    },
  );
  const rejected = await ctx.claims.rejectClaim({
    claimId: rejectedClaim.id,
    expectedVersion: 3,
    actorId: "actor-reject",
    reason: "Fuera de cobertura",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "reject-claim",
  });
  assert.equal(rejected.status, "rejected");
  const rejectedEvent = messageOf(ctx, "claim-rejected:claim-reject:4");
  assert.ok(rejectedEvent);
  assert.equal(rejectedEvent.topic, "warranty.claim-rejected");
  assert.equal(rejectedEvent.aggregateId, rejectedClaim.id);
  assert.equal(rejectedEvent.idempotencyKey, "claim:claim-reject:rejected:4");
  assert.deepEqual(rejectedEvent.payload, {
    payloadVersion: 1,
    claimId: "claim-reject",
    grantId: "grant-decisions",
    status: "rejected",
    version: 4,
    resolutionRevision: 1,
    actorId: "actor-reject",
    reason: "Fuera de cobertura",
    closedAt: "2026-03-12T10:00:00.000Z",
  });
  assertNoCompanyId(rejectedEvent.payload);
  assert.equal(topics(ctx).filter((topic) => topic === "warranty.claim-resolved").length, 0);
});

test("claim events: execution confirmation emits execution, terminate and resolved facts exactly once", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, { id: "grant-exec" });
  const claim = await openReviewed(ctx, grant.id, "3", { id: "claim-exec" });
  await revise(ctx, claim.id, 2, [
    line("refund", "1", { lineId: "1", effect: "terminate" }),
    line("repair", "2", { lineId: "2" }),
  ]);
  const approved = await approve(ctx, claim.id, 3);
  assert.equal(approved.version, 4);

  const beforeStart = ctx.store.outbox.listMessages().length;
  const started = await ctx.claims.startExecution({
    claimId: claim.id,
    expectedVersion: 4,
    actorId: "actor-start",
    at: "2026-03-12T11:00:00.000Z",
    idempotencyKey: "start-exec",
  });
  assert.equal(started.status, "inExecution");
  assert.equal(ctx.store.outbox.listMessages().length, beforeStart);

  const first = await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "1", {
      expectedVersion: 5,
      executionId: "exec-term-1",
      process: "worker-1",
      idempotencyKey: "exec-term-1",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-term-1",
      },
    }),
  );
  assert.equal(first.status, "inExecution");
  assert.equal(first.version, 6);

  const termConfirmed = messageOf(ctx, "claim-execution-confirmed:exec-term-1");
  assert.ok(termConfirmed);
  assert.equal(termConfirmed.topic, "warranty.execution-confirmed");
  assert.equal(termConfirmed.aggregateId, claim.id);
  assert.equal(termConfirmed.idempotencyKey, "execution:exec-term-1:confirmed");
  assert.deepEqual(termConfirmed.payload, {
    payloadVersion: 1,
    executionId: "exec-term-1",
    claimId: "claim-exec",
    grantId: "grant-exec",
    resolutionRevision: 1,
    lineId: "1",
    kind: "refund",
    effect: "terminate",
    quantity: "1",
    reference: {
      source: "billing",
      resourceType: "refund-confirmation",
      resourceId: "refund-term-1",
    },
    occurredAt: "2026-03-13T10:00:00.000Z",
    recordedAt: "2026-03-13T10:05:00.000Z",
    actorId: "actor-exec",
    process: "worker-1",
    claimStatus: "inExecution",
    claimVersion: 6,
  });
  assertNoCompanyId(termConfirmed.payload);

  const terminated = messageOf(ctx, "coverage-terminated:exec-term-1");
  assert.ok(terminated);
  assert.equal(terminated.topic, "warranty.coverage-terminated");
  assert.equal(terminated.aggregateId, "grant-exec");
  assert.equal(terminated.idempotencyKey, "execution:exec-term-1:coverage-terminated");
  assert.deepEqual(terminated.payload, {
    payloadVersion: 1,
    grantId: "grant-exec",
    claimId: "claim-exec",
    executionId: "exec-term-1",
    kind: "refund",
    effect: "terminate",
    quantity: "1",
    occurredAt: "2026-03-13T10:00:00.000Z",
    recordedAt: "2026-03-13T10:05:00.000Z",
    actorId: "actor-exec",
  });
  assertNoCompanyId(terminated.payload);
  assert.equal(
    ctx.store.outbox.listMessages().filter((message) => message.topic === "warranty.claim-resolved")
      .length,
    0,
  );

  const second = await ctx.claims.confirmExecution(
    executionInput(claim.id, "2", "2", {
      expectedVersion: 6,
      executionId: "exec-repair-2",
      occurredAt: "2026-03-13T11:00:00.000Z",
      recordedAt: "2026-03-13T11:05:00.000Z",
      idempotencyKey: "exec-repair-2",
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "wo-repair-2",
      },
    }),
  );
  assert.equal(second.status, "resolved");
  assert.equal(second.version, 7);
  const repairConfirmed = messageOf(ctx, "claim-execution-confirmed:exec-repair-2");
  assert.equal(repairConfirmed.payload.kind, "repair");
  assert.equal(repairConfirmed.payload.effect, "preserve");
  assert.equal(repairConfirmed.payload.claimStatus, "resolved");
  assert.equal(repairConfirmed.payload.claimVersion, 7);
  assert.equal(
    ctx.store.outbox
      .listMessages()
      .filter((message) => message.topic === "warranty.coverage-terminated").length,
    1,
  );
  const resolved = messageOf(ctx, "claim-resolved:claim-exec:7");
  assert.ok(resolved);
  assert.equal(resolved.topic, "warranty.claim-resolved");
  assert.equal(resolved.aggregateId, claim.id);
  assert.equal(resolved.idempotencyKey, "claim:claim-exec:resolved:7");
  assert.deepEqual(resolved.payload, {
    payloadVersion: 1,
    claimId: "claim-exec",
    grantId: "grant-exec",
    status: "resolved",
    version: 7,
    resolutionRevision: 1,
    closedAt: "2026-03-13T11:05:00.000Z",
    actorId: "actor-exec",
    cause: "execution",
    executionId: "exec-repair-2",
  });
  assertNoCompanyId(resolved.payload);

  const countBeforeReplay = ctx.store.outbox.listMessages().length;
  await ctx.claims.confirmExecution(
    executionInput(claim.id, "2", "2", {
      expectedVersion: 6,
      executionId: "exec-repair-2",
      occurredAt: "2026-03-13T11:00:00.000Z",
      recordedAt: "2026-03-13T11:05:00.000Z",
      idempotencyKey: "exec-repair-2",
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "wo-repair-2",
      },
    }),
  );
  assert.equal(ctx.store.outbox.listMessages().length, countBeforeReplay);

  const otherGrant = await createActiveGrant(ctx, {
    id: "grant-other-term",
    policyId: "policy-other-term",
    subject: quantitySubject("2"),
  });
  const otherClaim = await openReviewed(ctx, otherGrant.id, "1", {
    id: "claim-other-term",
    openedAt: "2026-03-10T12:00:00.000Z",
  });
  await revise(
    ctx,
    otherClaim.id,
    2,
    [line("other", "1", { effect: "terminate", description: "Descarte informado" })],
    {
      recordedAt: "2026-03-11T12:00:00.000Z",
      idempotencyKey: "res-other-term",
    },
  );
  await approve(ctx, otherClaim.id, 3, { idempotencyKey: "approve-other-term" });
  const immediate = await ctx.claims.confirmExecution(
    executionInput(otherClaim.id, "1", "1", {
      expectedVersion: 4,
      executionId: "exec-other-term",
      recordedAt: "2026-03-13T12:05:00.000Z",
      occurredAt: "2026-03-13T12:00:00.000Z",
      idempotencyKey: "exec-other-term",
      reference: {
        source: "host",
        resourceType: "evidence",
        resourceId: "evidence-other-term",
      },
    }),
  );
  assert.equal(immediate.status, "resolved");
  assert.equal(immediate.version, 5);
  const immediateConfirmed = messageOf(ctx, "claim-execution-confirmed:exec-other-term");
  assert.equal(immediateConfirmed.payload.claimStatus, "resolved");
  assert.equal(immediateConfirmed.payload.claimVersion, 5);
  const otherTerminated = messageOf(ctx, "coverage-terminated:exec-other-term");
  assert.ok(otherTerminated);
  assert.equal(otherTerminated.payload.kind, "other");
  assert.equal(otherTerminated.payload.effect, "terminate");
  const immediateResolved = messageOf(ctx, "claim-resolved:claim-other-term:5");
  assert.equal(immediateResolved.payload.cause, "execution");
  assert.equal(immediateResolved.payload.executionId, "exec-other-term");

  const invalidCount = ctx.store.outbox.listMessages().length;
  await assert.rejects(
    () =>
      ctx.claims.confirmExecution(
        executionInput(otherClaim.id, "1", "1", {
          expectedVersion: 5,
          executionId: "exec-other-term-after",
          idempotencyKey: "exec-other-term-after",
        }),
      ),
    (error) => error.name === "ClaimExecutionNotAllowedError",
  );
  assert.equal(ctx.store.outbox.listMessages().length, invalidCount);
});

test("claim events: confirmReplacement emits registered, transferred, execution and resolved facts atomically", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-replacement",
    subject: quantitySubject("2"),
  });
  const claim = await openReviewed(ctx, grant.id, "2", { id: "claim-replacement" });
  await revise(ctx, claim.id, 2, [line("replacement", "2")]);
  await approve(ctx, claim.id, 3);
  const input = {
    claimId: claim.id,
    expectedVersion: 4,
    lineId: "1",
    quantity: "2",
    occurredAt: "2026-03-13T10:00:00.000Z",
    recordedAt: "2026-03-13T10:05:00.000Z",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: "rd-event-1",
    },
    successorSubject: {
      kind: "quantity",
      sellableId: "sellable-2",
      quantity: "2",
      physicalReferences: [],
    },
    successorGrantId: "successor-event-1",
    executionId: "exec-replacement-1",
    transferId: "transfer-event-1",
    actorId: "actor-exec",
    idempotencyKey: "replace-event-1",
  };
  const result = await ctx.claims.confirmReplacement(input);
  assert.equal(result.claim.status, "resolved");
  assert.equal(result.claim.version, 5);

  const messages = ctx.store.outbox.listMessages();
  const relevantTopics = messages
    .map((message) => message.topic)
    .filter(
      (topic) =>
        topic === "warranty.grant-registered" ||
        topic === "warranty.coverage-transferred" ||
        topic === "warranty.execution-confirmed" ||
        topic === "warranty.claim-resolved",
    );
  assert.deepEqual(relevantTopics.toSorted(), [
    "warranty.claim-resolved",
    "warranty.coverage-transferred",
    "warranty.execution-confirmed",
    "warranty.grant-registered",
    "warranty.grant-registered",
  ]);

  const executionEvent = messageOf(ctx, "claim-execution-confirmed:exec-replacement-1");
  assert.ok(executionEvent);
  assert.equal(executionEvent.topic, "warranty.execution-confirmed");
  assert.equal(executionEvent.idempotencyKey, "execution:exec-replacement-1:confirmed");
  assert.deepEqual(executionEvent.payload, {
    payloadVersion: 1,
    executionId: "exec-replacement-1",
    claimId: "claim-replacement",
    grantId: "grant-replacement",
    resolutionRevision: 1,
    lineId: "1",
    kind: "replacement",
    effect: "transfer",
    quantity: "2",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: "rd-event-1",
    },
    occurredAt: "2026-03-13T10:00:00.000Z",
    recordedAt: "2026-03-13T10:05:00.000Z",
    actorId: "actor-exec",
    claimStatus: "resolved",
    claimVersion: 5,
    successorGrantId: "successor-event-1",
    transferId: "transfer-event-1",
  });
  assertNoCompanyId(executionEvent.payload);

  const resolvedEvent = messageOf(ctx, "claim-resolved:claim-replacement:5");
  assert.ok(resolvedEvent);
  assert.equal(resolvedEvent.topic, "warranty.claim-resolved");
  assert.equal(resolvedEvent.idempotencyKey, "claim:claim-replacement:resolved:5");
  assert.deepEqual(resolvedEvent.payload, {
    payloadVersion: 1,
    claimId: "claim-replacement",
    grantId: "grant-replacement",
    status: "resolved",
    version: 5,
    resolutionRevision: 1,
    closedAt: "2026-03-13T10:05:00.000Z",
    actorId: "actor-exec",
    cause: "replacement",
    executionId: "exec-replacement-1",
  });
  assert.equal(
    messages.filter((message) => message.topic === "warranty.coverage-transferred").length,
    1,
  );
  assert.equal(
    messages.filter((message) => message.topic === "warranty.coverage-terminated").length,
    0,
  );

  const countBeforeReplay = messages.length;
  await ctx.claims.confirmReplacement(input);
  assert.equal(ctx.store.outbox.listMessages().length, countBeforeReplay);

  const partialGrant = await createActiveGrant(ctx, {
    id: "grant-partial-replacement",
    policyId: "policy-partial-replacement",
    subject: quantitySubject("5"),
  });
  const partialClaim = await openReviewed(ctx, partialGrant.id, "2", {
    id: "claim-partial-replacement",
    openedAt: "2026-03-10T12:00:00.000Z",
  });
  await revise(ctx, partialClaim.id, 2, [line("replacement", "2")], {
    recordedAt: "2026-03-11T12:00:00.000Z",
    idempotencyKey: "res-partial-replacement",
  });
  await approve(ctx, partialClaim.id, 3, { idempotencyKey: "approve-partial-replacement" });
  const partial = await ctx.claims.confirmReplacement({
    ...input,
    claimId: partialClaim.id,
    expectedVersion: 4,
    quantity: "1",
    successorSubject: {
      kind: "quantity",
      sellableId: "sellable-2",
      quantity: "1",
      physicalReferences: [],
    },
    successorGrantId: "successor-partial-1",
    executionId: "exec-partial-replacement-1",
    transferId: "transfer-partial-1",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: "rd-partial-1",
    },
    idempotencyKey: "replace-partial-event-1",
  });
  assert.equal(partial.claim.status, "inExecution");
  const partialExecEvent = messageOf(ctx, "claim-execution-confirmed:exec-partial-replacement-1");
  assert.equal(partialExecEvent.payload.claimStatus, "inExecution");
  assert.equal(partialExecEvent.payload.successorGrantId, "successor-partial-1");
  assert.equal(partialExecEvent.payload.transferId, "transfer-partial-1");
  assert.equal(
    ctx.store.outbox
      .listMessages()
      .filter((message) => message.id === "claim-resolved:claim-partial-replacement:5").length,
    0,
  );
});

test("claim events: revising an inExecution claim to resolved emits revised and resolved once", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, { id: "grant-revise-events" });
  const claim = await openReviewed(ctx, grant.id, "3", { id: "claim-revise-events" });
  await revise(ctx, claim.id, 2, [
    line("refund", "2", { lineId: "1", effect: "terminate" }),
    line("repair", "1", { lineId: "2" }),
  ]);
  await approve(ctx, claim.id, 3);
  await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "2", {
      expectedVersion: 4,
      executionId: "exec-revise-refund",
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-revise-refund",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-revise-events",
      },
    }),
  );
  const revised = await revise(
    ctx,
    claim.id,
    5,
    [
      line("refund", "2", { lineId: "1", effect: "terminate" }),
      line("reject", "1", { lineId: "2", description: "Pendiente rechazado" }),
    ],
    {
      recordedAt: "2026-03-14T10:00:00.000Z",
      reason: "Rechazar pendiente",
      idempotencyKey: "res-revise-events-2",
    },
  );
  assert.equal(revised.revision, 2);

  const revisedEvent = messageOf(ctx, "claim-resolution-revised:claim-revise-events:2");
  assert.ok(revisedEvent);
  assert.equal(revisedEvent.idempotencyKey, "claim:claim-revise-events:resolution:2");
  assert.deepEqual(revisedEvent.payload, {
    payloadVersion: 1,
    claimId: "claim-revise-events",
    claimStatus: "resolved",
    version: 6,
    revision: 2,
    lines: [
      {
        lineId: "1",
        kind: "refund",
        quantity: "2",
        effect: "terminate",
        executedQuantity: "2",
        pendingQuantity: "0",
      },
      {
        lineId: "2",
        kind: "reject",
        quantity: "1",
        effect: "preserve",
        description: "Pendiente rechazado",
        executedQuantity: "0",
        pendingQuantity: "0",
      },
    ],
    effectiveQuantity: "2",
    allRejected: false,
    actorId: "actor-resolution",
    reason: "Rechazar pendiente",
    recordedAt: "2026-03-14T10:00:00.000Z",
  });

  const resolved = messageOf(ctx, "claim-resolved:claim-revise-events:6");
  assert.ok(resolved);
  assert.equal(resolved.topic, "warranty.claim-resolved");
  assert.equal(resolved.idempotencyKey, "claim:claim-revise-events:resolved:6");
  assert.deepEqual(resolved.payload, {
    payloadVersion: 1,
    claimId: "claim-revise-events",
    grantId: "grant-revise-events",
    status: "resolved",
    version: 6,
    resolutionRevision: 2,
    closedAt: "2026-03-14T10:00:00.000Z",
    actorId: "actor-resolution",
    cause: "resolution-revised",
  });
  assert.equal(
    ctx.store.outbox
      .listMessages()
      .filter((message) => message.topic === "warranty.execution-confirmed").length,
    1,
  );
  assert.equal(
    ctx.store.outbox
      .listMessages()
      .filter((message) => message.topic === "warranty.coverage-terminated").length,
    1,
  );

  const beforeReplay = ctx.store.outbox.listMessages().length;
  await revise(
    ctx,
    claim.id,
    5,
    [
      line("refund", "2", { lineId: "1", effect: "terminate" }),
      line("reject", "1", { lineId: "2", description: "Pendiente rechazado" }),
    ],
    {
      recordedAt: "2026-03-14T10:00:00.000Z",
      reason: "Rechazar pendiente",
      idempotencyKey: "res-revise-events-2",
    },
  );
  assert.equal(ctx.store.outbox.listMessages().length, beforeReplay);
});

test("claim events: resolution-revised reports resulting claim status/version and per-line executed/pending", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-revise-partial",
    subject: quantitySubject("6"),
  });
  const claim = await openReviewed(ctx, grant.id, "6", { id: "claim-revise-partial" });
  await revise(ctx, claim.id, 2, [
    line("repair", "5", { lineId: "1" }),
    line("reject", "1", { lineId: "2", description: "Sin cobertura" }),
  ]);
  await approve(ctx, claim.id, 3);
  await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "2", {
      expectedVersion: 4,
      executionId: "exec-partial-revise",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-partial-revise",
    }),
  );
  const revised = await revise(
    ctx,
    claim.id,
    5,
    [
      line("repair", "5", { lineId: "1" }),
      line("reject", "1", { lineId: "2", description: "Sin cobertura" }),
    ],
    {
      recordedAt: "2026-03-14T10:00:00.000Z",
      reason: "Mantener pendiente",
      idempotencyKey: "res-partial-revise-2",
    },
  );
  assert.equal(revised.revision, 2);
  const event = messageOf(ctx, "claim-resolution-revised:claim-revise-partial:2");
  assert.ok(event);
  assert.equal(event.topic, "warranty.resolution-revised");
  assert.equal(event.aggregateId, claim.id);
  assert.equal(event.idempotencyKey, "claim:claim-revise-partial:resolution:2");
  assert.deepEqual(event.payload, {
    payloadVersion: 1,
    claimId: "claim-revise-partial",
    claimStatus: "inExecution",
    version: 6,
    revision: 2,
    lines: [
      {
        lineId: "1",
        kind: "repair",
        quantity: "5",
        effect: "preserve",
        executedQuantity: "2",
        pendingQuantity: "3",
      },
      {
        lineId: "2",
        kind: "reject",
        quantity: "1",
        effect: "preserve",
        description: "Sin cobertura",
        executedQuantity: "0",
        pendingQuantity: "0",
      },
    ],
    effectiveQuantity: "5",
    allRejected: false,
    actorId: "actor-resolution",
    reason: "Mantener pendiente",
    recordedAt: "2026-03-14T10:00:00.000Z",
  });
  assertNoCompanyId(event.payload);
  assert.equal("history" in event.payload, false);
  const legacyResolution = await ctx.store.claims.findCurrentResolution(ClaimId.from(claim.id));
  const legacy = resolutionRevisedPayload(legacyResolution);
  assert.equal(legacy.claimId, "claim-revise-partial");
  assert.equal(legacy.revision, 2);
  assert.equal("claimStatus" in legacy || "version" in legacy, false);
  assert.equal(Object.keys(legacy).length, 9);
  assert.equal(legacy.lines[1].description, "Sin cobertura");
  assert.equal(Object.keys(legacy.lines[0]).join(","), "lineId,kind,quantity,effect");
  assert.deepEqual(buildResolutionRevisedEvent(legacyResolution).payload, legacy);
  assert.equal(
    ctx.store.outbox.listMessages().filter((message) => message.topic === "warranty.claim-resolved")
      .length,
    0,
  );
});

test("claim events: coverage-terminated ids and keys isolate opaque ids containing separators", async () => {
  const ctx = setup();
  const pairs = [
    {
      grantId: "grant:a:b",
      execId: "exec-c",
      policyId: "policy-colon-a",
      claimId: "claim-colon-a",
      refundId: "refund-colon-a",
    },
    {
      grantId: "grant:a",
      execId: "b:exec-c",
      policyId: "policy-colon-b",
      claimId: "claim-colon-b",
      refundId: "refund-colon-b",
    },
  ];
  for (const pair of pairs) {
    const grant = await createActiveGrant(ctx, {
      id: pair.grantId,
      policyId: pair.policyId,
      subject: quantitySubject("1"),
    });
    const claim = await openReviewed(ctx, grant.id, "1", { id: pair.claimId });
    await revise(ctx, claim.id, 2, [line("refund", "1", { lineId: "1", effect: "terminate" })], {
      idempotencyKey: `res-${pair.claimId}`,
    });
    await approve(ctx, claim.id, 3, { idempotencyKey: `approve-${pair.claimId}` });
    await ctx.claims.confirmExecution(
      executionInput(claim.id, "1", "1", {
        expectedVersion: 4,
        executionId: pair.execId,
        reference: {
          source: "billing",
          resourceType: "refund-confirmation",
          resourceId: pair.refundId,
        },
        idempotencyKey: `exec-${pair.claimId}`,
      }),
    );
  }
  const terminated = ctx.store.outbox
    .listMessages()
    .filter((message) => message.topic === "warranty.coverage-terminated");
  assert.equal(terminated.length, 2);
  assert.deepEqual(terminated.map((message) => [message.id, message.idempotencyKey]).toSorted(), [
    ["coverage-terminated:b:exec-c", "execution:b:exec-c:coverage-terminated"],
    ["coverage-terminated:exec-c", "execution:exec-c:coverage-terminated"],
  ]);
  const byExecution = new Map(terminated.map((message) => [message.payload.executionId, message]));
  assert.equal(byExecution.get("exec-c").payload.grantId, "grant:a:b");
  assert.equal(byExecution.get("b:exec-c").payload.grantId, "grant:a");
});

test("claim events: failed command rolls back claim, idempotency and outbox atomically", async () => {
  const ctx = setup();
  await createActiveGrant(ctx, { id: "grant-rollback" });
  await ctx.store.run(ctx.store.scope, () =>
    ctx.store.outbox.enqueue({
      id: "claim-opened:claim-atomic",
      topic: "warranty.claim-opened",
      aggregateId: "claim-atomic",
      idempotencyKey: "claim:claim-atomic:opened",
      payload: { payloadVersion: 1 },
    }),
  );
  const messagesBefore = ctx.store.outbox.listMessages().length;
  await assert.rejects(
    () =>
      ctx.claims.openClaim({
        id: "claim-atomic",
        grantId: "grant-rollback",
        counterpartyId: "counterparty-1",
        quantity: "1",
        description: "Falla",
        actorId: "actor-open",
        openedAt: "2026-03-10T10:00:00.000Z",
        idempotencyKey: "open-claim-atomic",
      }),
    (error) => error instanceof OutboxError && error.code === "OUTBOX_DUPLICATE_MESSAGE",
  );
  assert.equal(await ctx.claimQueries.getClaim("claim-atomic"), null);
  assert.equal(ctx.store.outbox.listMessages().length, messagesBefore);
});
