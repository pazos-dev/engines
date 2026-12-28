import test from "node:test";
import assert from "node:assert/strict";
import {
  ClaimCommands,
  ClaimId,
  ClaimQueries,
  CompanyScope,
  GrantCommands,
  GrantQueries,
  IdempotencyError,
  InMemoryWarrantyPolicyStore,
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

function fixedClock(iso = "2026-03-13T10:05:00.000Z") {
  const instant = new Date(iso);
  return { now: () => new Date(instant.getTime()) };
}

function setup() {
  const scope = new CompanyScope("company-a", "scope-actor");
  const store = new InMemoryWarrantyPolicyStore(scope);
  const policies = new PolicyCommands(store, { idGenerator: createIds("policy") });
  const grants = new GrantCommands(store, {
    idGenerator: createIds("grant"),
    clock: fixedClock("2026-01-01T00:00:00.000Z"),
  });
  const claims = new ClaimCommands(store, {
    idGenerator: createIds("replacement"),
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

function quantitySubject(quantity = "5", sellableId = "sellable-1") {
  return { kind: "quantity", sellableId, quantity, physicalReferences: [] };
}

function unitSubject(unitId = "unit-1", sellableId = "sellable-1") {
  return { kind: "unit", sellableId, unitId, physicalReferences: [] };
}

function rejection(promise) {
  return promise.then(
    () => ({ name: "resolved", message: "", instance: null }),
    (error) => ({
      name: error instanceof Error ? error.name : "unknown",
      message: error instanceof Error ? error.message : String(error),
      instance: error,
    }),
  );
}

async function createActiveGrant(
  ctx,
  {
    id = "grant-1",
    policyId = "policy-1",
    tracking = "quantity",
    subject = quantitySubject(),
    startsAt = "2026-03-01T00:00:00.000Z",
    direction = "issued",
    counterpartyId = "counterparty-1",
    replacementPolicy = "remaining",
    term = { length: 1, unit: "month" },
  } = {},
) {
  await ctx.policies.createPolicy(
    policyInput({ id: policyId, direction, replacementPolicy, term }),
  );
  await ctx.policies.createPolicySnapshot({ policyId, tracking });
  return ctx.grants.registerManualGrant({
    id,
    direction,
    subject,
    counterpartyId,
    snapshot: { source: "policy", policyId, policyVersion: 1, tracking },
    actorId: "actor-grant",
    reason: "Alta manual",
    idempotencyKey: `manual-${id}`,
    recordedAt: "2026-02-01T00:00:00.000Z",
    startsAt,
  });
}

function line(kind, quantity, overrides = {}) {
  return { kind, quantity, ...overrides };
}

async function openReviewed(ctx, grantId, quantity, id, overrides = {}) {
  const { reviewAt = "2026-03-11T09:00:00.000Z", ...openOverrides } = overrides;
  const opened = await ctx.claims.openClaim({
    id,
    grantId,
    counterpartyId: "counterparty-1",
    quantity,
    description: "Falla de motor",
    actorId: "actor-open",
    openedAt: "2026-03-10T10:00:00.000Z",
    idempotencyKey: `open-${id}`,
    ...openOverrides,
  });
  return ctx.claims.startClaimReview({
    claimId: opened.id,
    expectedVersion: 1,
    actorId: "actor-review",
    at: reviewAt,
    idempotencyKey: `review-${opened.id}`,
  });
}

async function prepareReplacementClaim(
  ctx,
  grantId,
  quantity,
  id,
  {
    lines = [line("replacement", quantity)],
    openedAt,
    reviewAt,
    approveAt = "2026-03-12T10:00:00.000Z",
    approve = true,
  } = {},
) {
  const claim = await openReviewed(ctx, grantId, quantity, id, {
    ...(openedAt ? { openedAt } : {}),
    ...(reviewAt ? { reviewAt } : {}),
  });
  await ctx.claims.reviseResolution({
    claimId: claim.id,
    expectedVersion: 2,
    actorId: "actor-resolution",
    reason: "Reemplazo aprobado",
    lines,
    recordedAt: "2026-03-11T10:00:00.000Z",
    idempotencyKey: `res-${claim.id}`,
  });
  if (!approve) return claim;
  return ctx.claims.approveClaim({
    claimId: claim.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: approveAt,
    idempotencyKey: `approve-${claim.id}`,
  });
}

function replacementInput(claimId, quantity, overrides = {}) {
  return {
    claimId,
    expectedVersion: 4,
    lineId: "1",
    quantity,
    occurredAt: "2026-03-13T10:00:00.000Z",
    recordedAt: "2026-03-13T10:05:00.000Z",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: `rd-${claimId}-${quantity}`,
    },
    successorSubject: quantitySubject(quantity, "sellable-2"),
    actorId: "actor-exec",
    idempotencyKey: `replace-${claimId}-${quantity}`,
    ...overrides,
  };
}

async function messages(ctx) {
  return ctx.store.outbox.listMessages();
}

test("confirmReplacement fully transfers coverage, creates successor and emits both events atomically", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, { subject: quantitySubject("2") });
  const claim = await prepareReplacementClaim(ctx, grant.id, "2", "claim-full");

  assert.deepEqual(await ctx.grantQueries.listGrants({ origin: "replacement" }), []);
  assert.deepEqual(await ctx.claimQueries.getClaimExecutions(claim.id), []);
  assert.deepEqual(await ctx.claimQueries.listCoverageTransfersByClaim(claim.id), []);

  const input = replacementInput(claim.id, "2", {
    successorGrantId: "successor-1",
    executionId: "exec-replacement-1",
    transferId: "transfer-1",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: "rd-full-1",
    },
  });
  const result = await ctx.claims.confirmReplacement(input);

  assert.deepEqual(Object.keys(result).toSorted(), [
    "claim",
    "execution",
    "sourceBalance",
    "successorGrant",
    "transfer",
  ]);
  assert.equal(result.claim.id, claim.id);
  assert.equal(result.claim.status, "resolved");
  assert.equal(result.claim.version, 5);
  assert.equal(result.claim.closedAt, "2026-03-13T10:05:00.000Z");
  assert.equal(result.claim.history.at(-1).newStatus, "resolved");
  assert.equal(result.claim.history.at(-1).previousStatus, "approved");

  assert.deepEqual(result.execution, {
    id: "exec-replacement-1",
    grantId: grant.id,
    claimId: claim.id,
    revision: 1,
    lineId: "1",
    kind: "replacement",
    effect: "transfer",
    quantity: "2",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: "rd-full-1",
    },
    occurredAt: "2026-03-13T10:00:00.000Z",
    recordedAt: "2026-03-13T10:05:00.000Z",
    actorId: "actor-exec",
  });

  assert.equal(result.successorGrant.id, "successor-1");
  assert.equal(result.successorGrant.origin, "replacement");
  assert.equal(result.successorGrant.direction, "issued");
  assert.equal(result.successorGrant.counterpartyId, "counterparty-1");
  assert.deepEqual(result.successorGrant.subject, {
    kind: "quantity",
    sellableId: "sellable-2",
    quantity: "2",
    physicalReferences: [],
  });
  assert.deepEqual(result.successorGrant.snapshot, grant.snapshot);
  assert.equal(result.successorGrant.startsAt, "2026-03-13T10:00:00.000Z");
  assert.equal(result.successorGrant.endsAt, "2026-04-01T00:00:00.000Z");
  assert.deepEqual(result.successorGrant.replacementProvenance, {
    previousGrantId: grant.id,
    claimId: claim.id,
    resolutionRevision: 1,
    lineId: "1",
    executionId: "exec-replacement-1",
    transferId: "transfer-1",
    effectiveAt: "2026-03-13T10:05:00.000Z",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: "rd-full-1",
    },
  });

  assert.deepEqual(result.transfer, {
    id: "transfer-1",
    sourceGrantId: grant.id,
    successorGrantId: "successor-1",
    claimId: claim.id,
    resolutionRevision: 1,
    lineId: "1",
    executionId: "exec-replacement-1",
    quantity: "2",
    occurredAt: "2026-03-13T10:00:00.000Z",
    recordedAt: "2026-03-13T10:05:00.000Z",
    continuityPolicy: "remaining",
    successorStartsAt: "2026-03-13T10:00:00.000Z",
    successorEndsAt: "2026-04-01T00:00:00.000Z",
    actorId: "actor-exec",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: "rd-full-1",
    },
  });
  assert.deepEqual(result.sourceBalance, {
    granted: "2",
    pending: "0",
    reserved: "0",
    transferred: "2",
    terminated: "0",
    available: "0",
  });
  assert.equal(Object.getPrototypeOf(result.transfer), Object.prototype);
  assert.equal(Object.keys(result.transfer).includes("companyId"), false);
  assert.equal(Object.keys(result.successorGrant).includes("companyId"), false);

  const sourceCoverage = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-13T10:05:00.000Z",
  });
  assert.equal(sourceCoverage.status, "replaced");
  assert.deepEqual(sourceCoverage.balance, result.sourceBalance);
  assert.equal(await ctx.grantQueries.getGrant(grant.id).then((g) => g.origin), "manual");
  assert.equal(
    await ctx.grantQueries.getGrant(grant.id).then((g) => g.replacementProvenance),
    undefined,
  );
  assert.equal((await ctx.grantQueries.getGrant(grant.id)).subject.quantity, "2");
  assert.equal((await ctx.claimQueries.getClaimExecutions(claim.id)).length, 1);
  assert.equal((await ctx.claimQueries.getClaimExecutions(claim.id))[0].kind, "replacement");
  assert.deepEqual(await ctx.claimQueries.getCoverageTransfer("transfer-1"), result.transfer);
  assert.deepEqual(await ctx.claimQueries.listCoverageTransfersByGrant(grant.id), [
    result.transfer,
  ]);
  assert.equal(await ctx.claimQueries.getCoverageTransfer("missing"), null);

  const outbox = await messages(ctx);
  const coverageEvents = outbox.filter(
    (message) => message.topic === "warranty.coverage-transferred",
  );
  assert.equal(coverageEvents.length, 1);
  assert.equal(coverageEvents[0].id, "coverage-transferred:transfer-1");
  assert.equal(coverageEvents[0].idempotencyKey, "coverage:transfer-1:transferred");
  assert.equal(coverageEvents[0].aggregateId, grant.id);
  assert.deepEqual(coverageEvents[0].payload, {
    payloadVersion: 1,
    transferId: "transfer-1",
    sourceGrantId: grant.id,
    successorGrantId: "successor-1",
    claimId: claim.id,
    resolutionRevision: 1,
    lineId: "1",
    executionId: "exec-replacement-1",
    quantity: "2",
    occurredAt: "2026-03-13T10:00:00.000Z",
    recordedAt: "2026-03-13T10:05:00.000Z",
    continuityPolicy: "remaining",
    startsAt: "2026-03-13T10:00:00.000Z",
    endsAt: "2026-04-01T00:00:00.000Z",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: "rd-full-1",
    },
  });
  const registered = outbox.filter(
    (message) =>
      message.topic === "warranty.grant-registered" && message.aggregateId === "successor-1",
  );
  assert.equal(registered.length, 1);
  assert.equal(registered[0].id, "grant-registered:successor-1");
  const executionEvent = outbox.find(
    (message) => message.id === "claim-execution-confirmed:exec-replacement-1",
  );
  assert.ok(executionEvent);
  assert.equal(executionEvent.topic, "warranty.execution-confirmed");
  assert.equal(executionEvent.payload.successorGrantId, "successor-1");
  assert.equal(executionEvent.payload.transferId, "transfer-1");
  const resolvedEvent = outbox.find((message) => message.id === `claim-resolved:${claim.id}:5`);
  assert.ok(resolvedEvent);
  assert.equal(resolvedEvent.topic, "warranty.claim-resolved");
  assert.equal(resolvedEvent.payload.cause, "replacement");

  const replay = await ctx.claims.confirmReplacement(input);
  assert.deepEqual(replay, result);
  assert.equal((await ctx.claimQueries.listCoverageTransfersByClaim(claim.id)).length, 1);
  assert.equal(
    (await messages(ctx)).filter((message) => message.topic === "warranty.coverage-transferred")
      .length,
    1,
  );
  const conflict = await rejection(
    ctx.claims.confirmReplacement({
      ...input,
      successorSubject: quantitySubject("2", "sellable-other"),
    }),
  );
  assert.equal(conflict.name, "IdempotencyKeyConflictError");
});

test("partial replacements create exact successor quantities, keep reservation active and complete on the second delivery", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, { subject: quantitySubject("5") });
  const claim = await prepareReplacementClaim(ctx, grant.id, "2", "claim-partial");

  const first = await ctx.claims.confirmReplacement(
    replacementInput(claim.id, "1", {
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-partial-1",
      },
      idempotencyKey: "replace-partial-1",
    }),
  );
  assert.equal(first.claim.status, "inExecution");
  assert.equal(first.claim.version, 5);
  assert.equal(first.successorGrant.subject.quantity, "1");
  assert.equal(first.transfer.quantity, "1");
  assert.deepEqual(first.sourceBalance, {
    granted: "5",
    pending: "0",
    reserved: "1",
    transferred: "1",
    terminated: "0",
    available: "3",
  });
  const activeReservations = await ctx.store.claims.listActiveReservationsByClaim(
    ClaimId.from(claim.id),
  );
  assert.equal(activeReservations.length, 1);
  const sourceCoverage = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-13T10:05:00.000Z",
  });
  assert.equal(sourceCoverage.status, "active");
  assert.equal(sourceCoverage.balance.transferred, "1");
  assert.equal(sourceCoverage.balance.reserved, "1");
  assert.equal(sourceCoverage.balance.available, "3");

  const second = await ctx.claims.confirmReplacement(
    replacementInput(claim.id, "1", {
      expectedVersion: 5,
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-partial-2",
      },
      successorSubject: quantitySubject("1", "sellable-3"),
      occurredAt: "2026-03-14T10:00:00.000Z",
      recordedAt: "2026-03-14T10:05:00.000Z",
      idempotencyKey: "replace-partial-2",
    }),
  );
  assert.equal(second.claim.status, "resolved");
  assert.equal(second.claim.version, 6);
  assert.equal(second.successorGrant.subject.quantity, "1");
  assert.equal(second.successorGrant.subject.sellableId, "sellable-3");
  assert.equal(second.sourceBalance.transferred, "2");
  assert.equal(second.sourceBalance.reserved, "0");
  assert.equal(second.sourceBalance.available, "3");
  const finalCoverage = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-14T10:05:00.000Z",
  });
  assert.equal(finalCoverage.status, "active");
  assert.equal(finalCoverage.balance.transferred, "2");
  assert.equal((await ctx.claimQueries.listCoverageTransfersByClaim(claim.id)).length, 2);
  assert.equal((await ctx.claimQueries.getClaimExecutions(claim.id)).length, 2);
});

test("multiple replacement generations chain provenance, support different sellables/units and reject cycles or ancestors", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, { subject: quantitySubject("2") });
  const firstClaim = await prepareReplacementClaim(ctx, grant.id, "2", "claim-gen-1");
  const first = await ctx.claims.confirmReplacement(
    replacementInput(firstClaim.id, "2", {
      successorGrantId: "grant-gen-2",
      executionId: "exec-gen-1",
      transferId: "transfer-gen-1",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-gen-1",
      },
    }),
  );
  assert.equal(first.successorGrant.id, "grant-gen-2");

  const secondClaim = await prepareReplacementClaim(ctx, "grant-gen-2", "2", "claim-gen-2", {
    openedAt: "2026-03-13T11:00:00.000Z",
    reviewAt: "2026-03-13T12:00:00.000Z",
    approveAt: "2026-03-14T10:00:00.000Z",
  });
  const second = await ctx.claims.confirmReplacement(
    replacementInput(secondClaim.id, "2", {
      successorGrantId: "grant-gen-3",
      executionId: "exec-gen-2",
      transferId: "transfer-gen-2",
      occurredAt: "2026-03-15T10:00:00.000Z",
      recordedAt: "2026-03-15T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-gen-2",
      },
      idempotencyKey: "replace-gen-2",
    }),
  );
  assert.equal(second.successorGrant.replacementProvenance.previousGrantId, "grant-gen-2");
  assert.equal(
    (await ctx.grantQueries.getGrant("grant-gen-2")).replacementProvenance.previousGrantId,
    grant.id,
  );
  assert.equal((await ctx.claimQueries.listCoverageTransfersByGrant("grant-gen-2")).length, 1);

  const chainGrant = await createActiveGrant(ctx, {
    id: "grant-chain",
    policyId: "policy-chain",
    subject: quantitySubject("1"),
  });
  const chainClaim = await prepareReplacementClaim(ctx, chainGrant.id, "1", "claim-cycle", {
    approveAt: "2026-03-14T10:00:00.000Z",
  });
  const selfCycle = await rejection(
    ctx.claims.confirmReplacement(
      replacementInput(chainClaim.id, "1", { successorGrantId: chainGrant.id }),
    ),
  );
  assert.equal(selfCycle.name, "ClaimReplacementCycleError");
  const ancestorClaim = await prepareReplacementClaim(ctx, "grant-gen-3", "2", "claim-ancestor", {
    openedAt: "2026-03-15T11:00:00.000Z",
    reviewAt: "2026-03-15T12:00:00.000Z",
    approveAt: "2026-03-16T10:00:00.000Z",
  });
  const ancestorCycle = await rejection(
    ctx.claims.confirmReplacement(
      replacementInput(ancestorClaim.id, "1", {
        occurredAt: "2026-03-17T10:00:00.000Z",
        recordedAt: "2026-03-17T10:05:00.000Z",
        successorGrantId: "grant-gen-2",
        idempotencyKey: "ancestor-cycle-key",
      }),
    ),
  );
  assert.equal(ancestorCycle.name, "ClaimReplacementCycleError");

  const unitGrant = await createActiveGrant(ctx, {
    id: "grant-unit",
    policyId: "policy-unit",
    tracking: "unit",
    subject: unitSubject("unit-1"),
  });
  const unitClaim = await prepareReplacementClaim(ctx, unitGrant.id, "1", "claim-unit");
  const fraction = await rejection(
    ctx.claims.confirmReplacement(
      replacementInput(unitClaim.id, "0.5", {
        successorSubject: {
          kind: "unit",
          sellableId: "sellable-2",
          unitId: "unit-2",
          physicalReferences: [],
        },
      }),
    ),
  );
  assert.equal(fraction.name, "ClaimExecutionUnitQuantityError");
  const unitResult = await ctx.claims.confirmReplacement(
    replacementInput(unitClaim.id, "1", {
      successorSubject: {
        kind: "unit",
        sellableId: "sellable-2",
        unitId: "unit-2",
        physicalReferences: [],
      },
    }),
  );
  assert.deepEqual(unitResult.successorGrant.subject, {
    kind: "unit",
    sellableId: "sellable-2",
    quantity: "1",
    unitId: "unit-2",
    physicalReferences: [],
  });
});

test("remaining, restart and manual continuities follow the frozen replacement policy", async () => {
  const ctx = setup();
  const expiredRemaining = await createActiveGrant(ctx, {
    id: "grant-remaining-expired",
    policyId: "policy-remaining-expired",
    subject: quantitySubject("1"),
    replacementPolicy: "remaining",
  });
  const expiredClaim = await prepareReplacementClaim(
    ctx,
    expiredRemaining.id,
    "1",
    "claim-remaining-expired",
  );
  const expiredResult = await ctx.claims.confirmReplacement(
    replacementInput(expiredClaim.id, "1", {
      occurredAt: "2026-04-05T10:00:00.000Z",
      recordedAt: "2026-04-06T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-expired-remaining",
      },
    }),
  );
  assert.equal(expiredResult.successorGrant.startsAt, "2026-04-05T10:00:00.000Z");
  assert.equal(expiredResult.successorGrant.endsAt, "2026-04-01T00:00:00.000Z");
  const expiredCoverage = await ctx.grantQueries.getCoverage({
    grantId: expiredResult.successorGrant.id,
    at: "2026-04-06T10:05:00.000Z",
  });
  assert.equal(expiredCoverage.status, "expired");
  assert.ok(
    Date.parse(expiredResult.successorGrant.endsAt) <=
      Date.parse(expiredResult.successorGrant.startsAt),
  );

  const restartGrant = await createActiveGrant(ctx, {
    id: "grant-restart",
    policyId: "policy-restart",
    subject: quantitySubject("1"),
    replacementPolicy: "restart",
  });
  const restartClaim = await prepareReplacementClaim(ctx, restartGrant.id, "1", "claim-restart");
  const restartResult = await ctx.claims.confirmReplacement(
    replacementInput(restartClaim.id, "1", {
      occurredAt: "2026-04-05T10:00:00.000Z",
      recordedAt: "2026-04-06T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-restart",
      },
    }),
  );
  assert.equal(restartResult.successorGrant.startsAt, "2026-04-05T10:00:00.000Z");
  assert.equal(restartResult.successorGrant.endsAt, "2026-05-05T10:00:00.000Z");
  assert.equal(
    (
      await ctx.grantQueries.getCoverage({
        grantId: restartResult.successorGrant.id,
        at: "2026-04-06T10:05:00.000Z",
      })
    ).status,
    "active",
  );

  const manualGrant = await createActiveGrant(ctx, {
    id: "grant-manual-policy",
    policyId: "policy-manual",
    subject: quantitySubject("1"),
    replacementPolicy: "manual",
  });
  const manualClaim = await prepareReplacementClaim(
    ctx,
    manualGrant.id,
    "1",
    "claim-manual-policy",
  );
  const missingContinuity = await rejection(
    ctx.claims.confirmReplacement(
      replacementInput(manualClaim.id, "1", {
        reference: {
          source: "host",
          resourceType: "replacement-delivery",
          resourceId: "rd-manual-missing",
        },
      }),
    ),
  );
  assert.equal(missingContinuity.name, "ClaimReplacementContinuityRequiredError");
  const zeroPeriod = await rejection(
    ctx.claims.confirmReplacement(
      replacementInput(manualClaim.id, "1", {
        continuity: {
          startsAt: "2026-04-10T00:00:00.000Z",
          endsAt: "2026-04-10T00:00:00.000Z",
          reason: "Manual adjustment",
        },
        reference: {
          source: "host",
          resourceType: "replacement-delivery",
          resourceId: "rd-manual-zero",
        },
      }),
    ),
  );
  assert.equal(zeroPeriod.name, "CoverageTransferInvalidPeriodError");
  const negativePeriod = await rejection(
    ctx.claims.confirmReplacement(
      replacementInput(manualClaim.id, "1", {
        continuity: {
          startsAt: "2026-04-10T00:00:00.000Z",
          endsAt: "2026-04-09T00:00:00.000Z",
          reason: "Manual adjustment",
        },
        reference: {
          source: "host",
          resourceType: "replacement-delivery",
          resourceId: "rd-manual-negative",
        },
      }),
    ),
  );
  assert.equal(negativePeriod.name, "CoverageTransferInvalidPeriodError");
  const manualResult = await ctx.claims.confirmReplacement(
    replacementInput(manualClaim.id, "1", {
      continuity: {
        startsAt: "2026-04-10T00:00:00.000Z",
        endsAt: "2026-05-10T00:00:00.000Z",
        actorId: "actor-manual",
        reason: "Manual adjustment",
      },
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-manual-valid",
      },
    }),
  );
  assert.equal(manualResult.successorGrant.startsAt, "2026-04-10T00:00:00.000Z");
  assert.equal(manualResult.successorGrant.endsAt, "2026-05-10T00:00:00.000Z");
  assert.equal(manualResult.successorGrant.actorId, "actor-manual");
  assert.equal(manualResult.successorGrant.reason, "Manual adjustment");
  assert.equal(manualResult.transfer.continuityPolicy, "manual");
  assert.equal(manualResult.transfer.actorId, "actor-manual");
  assert.equal(manualResult.transfer.reason, "Manual adjustment");
});

test("confirmReplacement validates lines, status, quantity, subject tracking and explicit identifiers without side effects", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, { subject: quantitySubject("100") });
  const repairClaim = await prepareReplacementClaim(ctx, grant.id, "1", "claim-repair", {
    lines: [line("repair", "1")],
  });
  const notReplacement = await rejection(
    ctx.claims.confirmReplacement(replacementInput(repairClaim.id, "1")),
  );
  assert.equal(notReplacement.name, "ClaimReplacementLineRequiredError");

  const rejectClaim = await prepareReplacementClaim(ctx, grant.id, "2", "claim-reject", {
    lines: [
      line("reject", "1", { description: "No cubierto" }),
      line("replacement", "1", { lineId: "2" }),
    ],
  });
  const rejectedLine = await rejection(
    ctx.claims.confirmReplacement(replacementInput(rejectClaim.id, "1", { lineId: "1" })),
  );
  assert.equal(rejectedLine.name, "ClaimReplacementLineRequiredError");

  const claim = await prepareReplacementClaim(ctx, grant.id, "3", "claim-validation");
  const stale = await rejection(
    ctx.claims.confirmReplacement(replacementInput(claim.id, "1", { expectedVersion: 3 })),
  );
  assert.equal(stale.name, "ClaimVersionConflictError");
  const tooMuch = await rejection(
    ctx.claims.confirmReplacement(replacementInput(claim.id, "3.01")),
  );
  assert.equal(tooMuch.name, "ClaimExecutionOverQuantityError");
  const quantityMismatch = await rejection(
    ctx.claims.confirmReplacement(
      replacementInput(claim.id, "1", {
        successorSubject: quantitySubject("2", "sellable-2"),
      }),
    ),
  );
  assert.equal(quantityMismatch.name, "ClaimReplacementSubjectMismatchError");
  const kindMismatch = await rejection(
    ctx.claims.confirmReplacement(
      replacementInput(claim.id, "1", {
        successorSubject: unitSubject("unit-9", "sellable-2"),
      }),
    ),
  );
  assert.equal(kindMismatch.name, "ClaimReplacementSubjectMismatchError");
  const badReference = await rejection(
    ctx.claims.confirmReplacement(
      replacementInput(claim.id, "1", {
        reference: { source: "workorder", resourceType: "work-order", resourceId: "wo-1" },
      }),
    ),
  );
  assert.equal(badReference.name, "ExecutionReferenceContractError");
  assert.equal((await ctx.claimQueries.getClaim(claim.id)).version, 4);
  assert.deepEqual(await ctx.claimQueries.listCoverageTransfersByClaim(claim.id), []);
  assert.equal(await ctx.grantQueries.getGrant(claim.id), null);

  const accepted = await ctx.claims.confirmReplacement(
    replacementInput(claim.id, "1", {
      expectedVersion: 4,
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-validation-ok",
      },
    }),
  );
  assert.equal(accepted.claim.status, "inExecution");
  const remaining = await prepareReplacementClaim(ctx, grant.id, "1", "claim-duplicate-ref");
  const duplicateReference = await rejection(
    ctx.claims.confirmReplacement(
      replacementInput(remaining.id, "1", {
        expectedVersion: 4,
        reference: {
          source: "host",
          resourceType: "replacement-delivery",
          resourceId: "rd-validation-ok",
        },
        idempotencyKey: "duplicate-ref-key",
      }),
    ),
  );
  assert.equal(duplicateReference.name, "ExecutionReferenceConflictError");
  assert.equal((await ctx.claimQueries.getClaim(remaining.id)).status, "approved");
  const existingSuccessor = await rejection(
    ctx.claims.confirmReplacement(
      replacementInput(remaining.id, "1", {
        successorGrantId: accepted.successorGrant.id,
        reference: {
          source: "host",
          resourceType: "replacement-delivery",
          resourceId: "rd-successor-exists",
        },
        idempotencyKey: "successor-exists-key",
      }),
    ),
  );
  assert.equal(existingSuccessor.name, "ClaimReplacementSuccessorExistsError");
  assert.equal((await ctx.claimQueries.listCoverageTransfersByGrant(grant.id)).length, 1);
  const recovered = await ctx.claims.confirmReplacement(
    replacementInput(remaining.id, "1", {
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-validation-recovered",
      },
      idempotencyKey: "duplicate-ref-key",
    }),
  );
  assert.equal(recovered.claim.status, "resolved");
});

test("confirmReplacement correlates commercial fact with sourceFact and blocks generic Billing duplicates", async () => {
  const fact = {
    producer: "billing",
    factKind: "product-delivery",
    factId: "del-repl-shared",
    sourceDocumentId: "sale-repl",
    sourceLineId: "l1",
  };
  const envelope = quantityDeliveryEnvelope(
    {
      deliveryId: "del-repl-shared",
      sourceDocumentId: "sale-repl",
      sourceLineId: "l1",
      sellableId: "sellable-2",
      quantity: "2",
      partyId: "counterparty-1",
    },
    { messageId: "billing:repl-shared" },
  );

  // Orden 1: confirmReplacement primero; un hecho Billing generico con la misma clave no duplica.
  const ctx = setup();
  const factCommands = new WarrantyFactCommands(ctx.store, {
    idGenerator: createIds("fact"),
    clock: fixedClock(),
  });
  const grant = await createActiveGrant(ctx, {
    id: "grant-commercial-1",
    policyId: "policy-commercial-1",
    subject: quantitySubject("2"),
  });
  const claim = await prepareReplacementClaim(ctx, grant.id, "2", "claim-commercial-1");
  const replacement = await ctx.claims.confirmReplacement(
    replacementInput(claim.id, "2", {
      expectedVersion: 4,
      successorGrantId: "successor-commercial-1",
      executionId: "exec-commercial-1",
      transferId: "transfer-commercial-1",
      commercialFact: fact,
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-commercial-1",
      },
      idempotencyKey: "replace-commercial-1",
    }),
  );
  assert.deepEqual(replacement.successorGrant.sourceFact, fact);
  const factGrants = async () =>
    (await ctx.grantQueries.listGrants()).filter((item) => item.sourceFact?.factId === fact.factId);
  assert.equal((await factGrants()).length, 1);
  const beforeGeneric = ctx.store.outbox.listMessages().length;
  await assert.rejects(
    () => factCommands.consumeBillingFact(envelope),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
  );
  assert.equal((await factGrants()).length, 1);
  assert.equal(ctx.store.outbox.listMessages().length, beforeGeneric);
  assert.equal(
    await ctx.store.inbox.find({
      producer: "billing",
      consumer: "warranty",
      messageId: "billing:repl-shared",
    }),
    null,
  );
  await assert.rejects(
    () =>
      ctx.grants.registerGrant({
        id: "generic-duplicate-1",
        direction: "issued",
        subject: quantitySubject("2", "sellable-2"),
        counterpartyId: "counterparty-1",
        snapshot: { source: "snapshot", snapshot: replacement.successorGrant.snapshot },
        sourceFact: fact,
        recordedAt: "2026-03-13T10:10:00.000Z",
      }),
    (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
  );
  assert.equal((await factGrants()).length, 1);
  assert.equal(ctx.store.outbox.listMessages().length, beforeGeneric);
  assert.equal((await ctx.grantQueries.listGrants({ origin: "replacement" })).length, 1);

  // Orden 2: hecho Billing generico primero; confirmReplacement choca y revierte todo.
  const second = setup();
  const secondFactCommands = new WarrantyFactCommands(second.store, {
    idGenerator: createIds("fact2"),
    clock: fixedClock(),
  });
  const generic = await secondFactCommands.consumeBillingFact(envelope);
  assert.equal(generic.outcome, "grant");
  assert.deepEqual((await second.grantQueries.getGrant(generic.grantId)).sourceFact, fact);
  const secondGrant = await createActiveGrant(second, {
    id: "grant-commercial-2",
    policyId: "policy-commercial-2",
    subject: quantitySubject("2"),
  });
  const secondClaim = await prepareReplacementClaim(
    second,
    secondGrant.id,
    "2",
    "claim-commercial-2",
  );
  const beforeConflict = second.store.outbox.listMessages().length;
  const conflict = await rejection(
    second.claims.confirmReplacement(
      replacementInput(secondClaim.id, "2", {
        expectedVersion: 4,
        successorGrantId: "successor-commercial-2",
        executionId: "exec-commercial-2",
        transferId: "transfer-commercial-2",
        commercialFact: fact,
        reference: {
          source: "host",
          resourceType: "replacement-delivery",
          resourceId: "rd-commercial-2",
        },
        idempotencyKey: "replace-commercial-2",
      }),
    ),
  );
  assert.equal(conflict.name, "ClaimReplacementCommercialFactConflictError");
  const secondFactGrants = (await second.grantQueries.listGrants()).filter(
    (item) => item.sourceFact?.factId === fact.factId,
  );
  assert.equal(secondFactGrants.length, 1);
  assert.equal((await second.grantQueries.listGrants({ origin: "replacement" })).length, 0);
  assert.deepEqual(await second.claimQueries.getClaimExecutions(secondClaim.id), []);
  assert.deepEqual(await second.claimQueries.listCoverageTransfersByClaim(secondClaim.id), []);
  assert.equal((await second.claimQueries.getClaim(secondClaim.id)).status, "approved");
  assert.equal(second.store.outbox.listMessages().length, beforeConflict);
});

test("confirmReplacement is idempotent per key, rejects duplicate execution ids and leaves opposite direction untouched", async () => {
  const ctx = setup();
  const issued = await createActiveGrant(ctx, {
    id: "grant-issued",
    policyId: "policy-issued",
    subject: quantitySubject("1"),
    direction: "issued",
  });
  const received = await createActiveGrant(ctx, {
    id: "grant-received",
    policyId: "policy-received",
    subject: quantitySubject("1"),
    direction: "received",
  });
  const claim = await prepareReplacementClaim(ctx, issued.id, "1", "claim-direction");
  const input = replacementInput(claim.id, "1", {
    executionId: "exec-fixed",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: "rd-direction",
    },
  });
  const original = ctx.store.idempotency;
  let fingerprint;
  ctx.store.idempotency = {
    claim: (request) => ((fingerprint = request.fingerprint), original.claim(request)),
    complete: (request) => original.complete(request),
  };
  const result = await ctx.claims.confirmReplacement(input);
  assert.equal(fingerprint, "89cce45cbbcec5f7573215b454ba8a050c97baa904e8133e10e0409dce5bb7f3");
  assert.equal(result.successorGrant.direction, "issued");
  assert.equal(result.successorGrant.counterpartyId, "counterparty-1");
  const receivedCoverage = await ctx.grantQueries.getCoverage({
    grantId: received.id,
    at: "2026-03-13T10:05:00.000Z",
  });
  assert.equal(receivedCoverage.balance.transferred, "0");
  assert.equal(receivedCoverage.status, "active");
  assert.equal((await ctx.grantQueries.getGrant(received.id)).direction, "received");

  const secondClaim = await prepareReplacementClaim(ctx, received.id, "1", "claim-duplicate-id");
  const duplicateId = await rejection(
    ctx.claims.confirmReplacement(
      replacementInput(secondClaim.id, "1", {
        executionId: "exec-fixed",
        reference: {
          source: "host",
          resourceType: "replacement-delivery",
          resourceId: "rd-other",
        },
        idempotencyKey: "other-key",
      }),
    ),
  );
  assert.equal(duplicateId.name, "ExecutionDuplicateIdError");
  const replay = await ctx.claims.confirmReplacement(input);
  assert.deepEqual(replay, result);
});

test("coverage terminal status combines transferred and terminated consumption", async () => {
  const ctx = setup();
  const at = "2026-03-13T12:00:00.000Z";

  const mixed = await createActiveGrant(ctx, {
    id: "grant-mixed-consumed",
    policyId: "policy-mixed-consumed",
    subject: quantitySubject("2"),
  });
  const replaceClaim = await prepareReplacementClaim(ctx, mixed.id, "1", "claim-mixed-replace");
  const terminateClaim = await prepareReplacementClaim(
    ctx,
    mixed.id,
    "1",
    "claim-mixed-terminate",
    { lines: [line("refund", "1", { effect: "terminate" })] },
  );
  await ctx.claims.confirmReplacement(
    replacementInput(replaceClaim.id, "1", {
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-mixed-replace",
      },
    }),
  );
  await ctx.claims.confirmExecution({
    claimId: terminateClaim.id,
    expectedVersion: 4,
    lineId: "1",
    quantity: "1",
    occurredAt: "2026-03-13T11:00:00.000Z",
    recordedAt: "2026-03-13T11:05:00.000Z",
    reference: {
      source: "billing",
      resourceType: "refund-confirmation",
      resourceId: "refund-mixed-terminate",
    },
    actorId: "actor-exec",
    executionId: "exec-mixed-terminate",
    idempotencyKey: "exec-mixed-terminate",
  });
  const mixedCoverage = await ctx.grantQueries.getCoverage({
    grantId: mixed.id,
    at,
  });
  assert.equal(mixedCoverage.status, "replaced");
  assert.deepEqual(mixedCoverage.balance, {
    granted: "2",
    pending: "0",
    reserved: "0",
    transferred: "1",
    terminated: "1",
    available: "0",
  });
  assert.deepEqual(
    (await ctx.grantQueries.listCoverage({ at, status: "replaced" })).map((row) => row.grantId),
    [mixed.id],
  );
  assert.equal(
    (await ctx.grantQueries.listCoverage({ at, status: "active" })).some(
      (row) => row.grantId === mixed.id,
    ),
    false,
  );
  assert.deepEqual(
    (await ctx.grantQueries.listGrants({ at, status: "replaced" })).map((grant) => grant.id),
    [mixed.id],
  );

  const partial = await createActiveGrant(ctx, {
    id: "grant-partial-consumed",
    policyId: "policy-partial-consumed",
    subject: quantitySubject("3"),
  });
  const partialReplace = await prepareReplacementClaim(
    ctx,
    partial.id,
    "1",
    "claim-partial-replace",
  );
  const partialTerminate = await prepareReplacementClaim(
    ctx,
    partial.id,
    "1",
    "claim-partial-terminate",
    { lines: [line("refund", "1", { effect: "terminate" })] },
  );
  await ctx.claims.confirmReplacement(
    replacementInput(partialReplace.id, "1", {
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-partial-replace",
      },
    }),
  );
  await ctx.claims.confirmExecution({
    claimId: partialTerminate.id,
    expectedVersion: 4,
    lineId: "1",
    quantity: "1",
    occurredAt: "2026-03-13T11:00:00.000Z",
    recordedAt: "2026-03-13T11:05:00.000Z",
    reference: {
      source: "billing",
      resourceType: "refund-confirmation",
      resourceId: "refund-partial-terminate",
    },
    actorId: "actor-exec",
    executionId: "exec-partial-terminate",
    idempotencyKey: "exec-partial-terminate",
  });
  const partialCoverage = await ctx.grantQueries.getCoverage({
    grantId: partial.id,
    at,
  });
  assert.equal(partialCoverage.status, "active");
  assert.deepEqual(partialCoverage.balance, {
    granted: "3",
    pending: "0",
    reserved: "0",
    transferred: "1",
    terminated: "1",
    available: "1",
  });

  const terminated = await createActiveGrant(ctx, {
    id: "grant-pure-terminated",
    policyId: "policy-pure-terminated",
    subject: quantitySubject("2"),
  });
  const terminateAll = await prepareReplacementClaim(
    ctx,
    terminated.id,
    "2",
    "claim-pure-terminated",
    { lines: [line("refund", "2", { effect: "terminate" })] },
  );
  await ctx.claims.confirmExecution({
    claimId: terminateAll.id,
    expectedVersion: 4,
    lineId: "1",
    quantity: "2",
    occurredAt: "2026-03-13T11:00:00.000Z",
    recordedAt: "2026-03-13T11:05:00.000Z",
    reference: {
      source: "billing",
      resourceType: "refund-confirmation",
      resourceId: "refund-pure-terminated",
    },
    actorId: "actor-exec",
    executionId: "exec-pure-terminated",
    idempotencyKey: "exec-pure-terminated",
  });
  const terminatedCoverage = await ctx.grantQueries.getCoverage({
    grantId: terminated.id,
    at,
  });
  assert.equal(terminatedCoverage.status, "terminated");
  assert.deepEqual(terminatedCoverage.balance, {
    granted: "2",
    pending: "0",
    reserved: "0",
    transferred: "0",
    terminated: "2",
    available: "0",
  });
  assert.equal(
    (await ctx.grantQueries.listCoverage({ at, status: "terminated" })).some(
      (row) => row.grantId === terminated.id,
    ),
    true,
  );
  assert.equal(
    (await ctx.grantQueries.listCoverage({ at, status: "active" })).some(
      (row) => row.grantId === terminated.id,
    ),
    false,
  );

  const transferred = await createActiveGrant(ctx, {
    id: "grant-pure-replaced",
    policyId: "policy-pure-replaced",
    subject: quantitySubject("2"),
  });
  const transferAll = await prepareReplacementClaim(
    ctx,
    transferred.id,
    "2",
    "claim-pure-replaced",
  );
  const replaced = await ctx.claims.confirmReplacement(
    replacementInput(transferAll.id, "2", {
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-pure-replaced",
      },
    }),
  );
  assert.equal(replaced.sourceBalance.transferred, "2");
  assert.equal(replaced.sourceBalance.available, "0");
  const replacedCoverage = await ctx.grantQueries.getCoverage({
    grantId: transferred.id,
    at,
  });
  assert.equal(replacedCoverage.status, "replaced");
  assert.deepEqual(replacedCoverage.balance, {
    granted: "2",
    pending: "0",
    reserved: "0",
    transferred: "2",
    terminated: "0",
    available: "0",
  });
  assert.equal(
    (await ctx.grantQueries.listCoverage({ at, status: "active" })).some(
      (row) => row.grantId === transferred.id,
    ),
    false,
  );
});

test("confirmReplacement rejects continuity overrides for remaining and restart policies without side effects", async () => {
  for (const replacementPolicy of ["remaining", "restart"]) {
    const ctx = setup();
    const grant = await createActiveGrant(ctx, {
      id: `grant-${replacementPolicy}-override`,
      policyId: `policy-${replacementPolicy}-override`,
      subject: quantitySubject("1"),
      replacementPolicy,
    });
    const claim = await prepareReplacementClaim(
      ctx,
      grant.id,
      "1",
      `claim-${replacementPolicy}-override`,
    );
    const initialOutbox = (await messages(ctx)).length;
    const overrides = [
      ["top-level startsAt", { startsAt: "2026-04-10T00:00:00.000Z" }],
      ["top-level endsAt", { endsAt: "2026-05-10T00:00:00.000Z" }],
      ["top-level term", { term: { length: 1, unit: "month" } }],
      ["continuity startsAt", { continuity: { startsAt: "2026-04-10T00:00:00.000Z" } }],
      ["continuity endsAt", { continuity: { endsAt: "2026-05-10T00:00:00.000Z" } }],
      ["continuity term", { continuity: { term: { length: 1, unit: "month" } } }],
      ["continuity actorId", { continuity: { actorId: "actor-continuity" } }],
      ["continuity reason", { continuity: { reason: "Continuity override" } }],
    ];
    for (const [index, [label, override]] of overrides.entries()) {
      const outcome = await rejection(
        ctx.claims.confirmReplacement(
          replacementInput(claim.id, "1", {
            ...override,
            reference: {
              source: "host",
              resourceType: "replacement-delivery",
              resourceId: `rd-${replacementPolicy}-override-${index}`,
            },
            idempotencyKey: `override-${replacementPolicy}-${index}`,
          }),
        ),
      );
      assert.equal(
        outcome.name,
        "ClaimReplacementContinuityOverrideNotAllowedError",
        `${replacementPolicy} ${label}`,
      );
      assert.match(outcome.message, /continuity/i);
      const storedClaim = await ctx.claimQueries.getClaim(claim.id);
      assert.equal(storedClaim.status, "approved");
      assert.equal(storedClaim.version, 4);
      assert.deepEqual(await ctx.claimQueries.getClaimExecutions(claim.id), []);
      assert.deepEqual(await ctx.claimQueries.listCoverageTransfersByClaim(claim.id), []);
      assert.deepEqual(await ctx.grantQueries.listGrants({ origin: "replacement" }), []);
      assert.equal((await messages(ctx)).length, initialOutbox);
    }
    const validInput = replacementInput(claim.id, "1", {
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: `rd-${replacementPolicy}-override-0`,
      },
      idempotencyKey: `override-${replacementPolicy}-0`,
    });
    const result = await ctx.claims.confirmReplacement(validInput);
    assert.equal(result.claim.status, "resolved");
    assert.deepEqual(await ctx.claims.confirmReplacement(validInput), result);
    const conflict = await rejection(
      ctx.claims.confirmReplacement({
        ...validInput,
        successorSubject: quantitySubject("1", "sellable-conflict"),
      }),
    );
    assert.equal(conflict.name, "IdempotencyKeyConflictError");
  }
});

test("manual continuity persists explicit audit identity, validates required fields and replays idempotently", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-manual-audit",
    policyId: "policy-manual-audit",
    subject: quantitySubject("1"),
    replacementPolicy: "manual",
  });
  const claim = await prepareReplacementClaim(ctx, grant.id, "1", "claim-manual-audit");
  const initialOutbox = (await messages(ctx)).length;
  const failures = [
    [
      "missing reason",
      {
        continuity: {
          startsAt: "2026-04-10T00:00:00.000Z",
          endsAt: "2026-05-10T00:00:00.000Z",
          actorId: "actor-manual-audit",
        },
      },
      /reason/,
    ],
    [
      "missing endsAt",
      {
        continuity: {
          startsAt: "2026-04-10T00:00:00.000Z",
          reason: "Manual continuity reason",
        },
      },
      /endsAt/,
    ],
    [
      "term mismatch",
      {
        continuity: {
          startsAt: "2026-04-10T00:00:00.000Z",
          term: { length: 2, unit: "month" },
          reason: "Manual continuity reason",
        },
      },
      /term/,
    ],
  ];
  for (const [index, [label, override, pattern]] of failures.entries()) {
    const outcome = await rejection(
      ctx.claims.confirmReplacement(
        replacementInput(claim.id, "1", {
          ...override,
          reference: {
            source: "host",
            resourceType: "replacement-delivery",
            resourceId: `rd-manual-invalid-${index}`,
          },
          idempotencyKey: `manual-invalid-${index}`,
        }),
      ),
    );
    assert.equal(outcome.name, "ClaimReplacementContinuityRequiredError", label);
    assert.match(outcome.message, pattern, label);
    assert.equal((await ctx.claimQueries.getClaim(claim.id)).version, 4);
    assert.deepEqual(await ctx.claimQueries.getClaimExecutions(claim.id), []);
    assert.deepEqual(await ctx.claimQueries.listCoverageTransfersByClaim(claim.id), []);
    assert.deepEqual(await ctx.grantQueries.listGrants({ origin: "replacement" }), []);
    assert.equal((await messages(ctx)).length, initialOutbox);
  }
  const input = replacementInput(claim.id, "1", {
    reason: "Execution manual reason",
    continuity: {
      startsAt: "2026-04-10T00:00:00.000Z",
      endsAt: "2026-05-10T00:00:00.000Z",
      actorId: "actor-manual-audit",
      reason: "Manual continuity reason",
    },
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: "rd-manual-audit",
    },
    idempotencyKey: "manual-audit-key",
  });
  const result = await ctx.claims.confirmReplacement(input);
  assert.equal(result.successorGrant.startsAt, "2026-04-10T00:00:00.000Z");
  assert.equal(result.successorGrant.endsAt, "2026-05-10T00:00:00.000Z");
  assert.equal(result.successorGrant.actorId, "actor-manual-audit");
  assert.equal(result.successorGrant.reason, "Manual continuity reason");
  assert.equal(result.transfer.actorId, "actor-manual-audit");
  assert.equal(result.transfer.reason, "Manual continuity reason");
  assert.equal(result.claim.history.at(-1).reason, "Execution manual reason");
  assert.equal(result.execution.actorId, "actor-exec");
  const stored = await ctx.grantQueries.getGrant(result.successorGrant.id);
  assert.equal(stored.actorId, "actor-manual-audit");
  assert.equal(stored.reason, "Manual continuity reason");
  assert.deepEqual(await ctx.claims.confirmReplacement(input), result);
  const conflict = await rejection(
    ctx.claims.confirmReplacement({
      ...input,
      continuity: {
        ...input.continuity,
        startsAt: "2026-04-11T00:00:00.000Z",
      },
    }),
  );
  assert.equal(conflict.name, "IdempotencyKeyConflictError");
  assert.equal((await ctx.grantQueries.listGrants({ origin: "replacement" })).length, 1);

  const fallbackGrant = await createActiveGrant(ctx, {
    id: "grant-manual-fallback",
    policyId: "policy-manual-fallback",
    subject: quantitySubject("1"),
    replacementPolicy: "manual",
  });
  const fallbackClaim = await prepareReplacementClaim(
    ctx,
    fallbackGrant.id,
    "1",
    "claim-manual-fallback",
  );
  const fallback = await ctx.claims.confirmReplacement(
    replacementInput(fallbackClaim.id, "1", {
      reason: "Top level manual reason",
      continuity: {
        startsAt: "2026-04-10T00:00:00.000Z",
        endsAt: "2026-05-10T00:00:00.000Z",
      },
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-manual-fallback",
      },
    }),
  );
  assert.equal(fallback.successorGrant.actorId, "actor-exec");
  assert.equal(fallback.successorGrant.reason, "Top level manual reason");
  assert.equal(fallback.transfer.actorId, "actor-exec");
  assert.equal(fallback.transfer.reason, "Top level manual reason");
});

test("transferred coverage blocks excess openings and approvals and cancel releases only pending reservation", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-transfer-cap",
    policyId: "policy-transfer-cap",
    subject: quantitySubject("5"),
  });
  await openReviewed(ctx, grant.id, "3", "claim-cap-pre", {
    openedAt: "2026-03-10T10:00:00.000Z",
  });
  const transferClaim = await prepareReplacementClaim(ctx, grant.id, "3", "claim-cap-transfer");
  await ctx.claims.confirmReplacement(
    replacementInput(transferClaim.id, "3", {
      successorGrantId: "successor-cap-transfer",
      executionId: "exec-cap-transfer",
      transferId: "transfer-cap-transfer",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-cap-transfer",
      },
      idempotencyKey: "replace-cap-transfer",
    }),
  );
  const rejectedOpen = await rejection(
    ctx.claims.openClaim({
      id: "claim-cap-too-big",
      grantId: grant.id,
      counterpartyId: "counterparty-1",
      quantity: "3",
      description: "Falla de motor",
      actorId: "actor-open",
      openedAt: "2026-03-13T11:00:00.000Z",
      idempotencyKey: "open-cap-too-big",
    }),
  );
  assert.equal(rejectedOpen.name, "ClaimInsufficientCoverageError");
  assert.match(rejectedOpen.message, /available coverage 2/);
  const openedTwo = await ctx.claims.openClaim({
    id: "claim-cap-two",
    grantId: grant.id,
    counterpartyId: "counterparty-1",
    quantity: "2",
    description: "Falla de motor",
    actorId: "actor-open",
    openedAt: "2026-03-13T11:00:00.000Z",
    idempotencyKey: "open-cap-two",
  });
  assert.equal(openedTwo.id, "claim-cap-two");

  await ctx.claims.reviseResolution({
    claimId: "claim-cap-pre",
    expectedVersion: 2,
    actorId: "actor-resolution",
    reason: "Reemplazo aprobado",
    lines: [line("replacement", "3")],
    recordedAt: "2026-03-13T11:10:00.000Z",
    idempotencyKey: "res-cap-pre",
  });
  const rejectedApprove = await rejection(
    ctx.claims.approveClaim({
      claimId: "claim-cap-pre",
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-13T11:15:00.000Z",
      idempotencyKey: "approve-cap-pre",
    }),
  );
  assert.equal(rejectedApprove.name, "ClaimInsufficientCoverageError");
  assert.match(rejectedApprove.message, /available coverage 2/);
  await ctx.claims.reviseResolution({
    claimId: "claim-cap-pre",
    expectedVersion: 3,
    actorId: "actor-resolution",
    reason: "Ajuste a cobertura disponible",
    lines: [
      line("replacement", "2", { lineId: "1" }),
      line("reject", "1", { lineId: "2", description: "No cubierto" }),
    ],
    recordedAt: "2026-03-13T11:20:00.000Z",
    idempotencyKey: "res-cap-pre-2",
  });
  const approved = await ctx.claims.approveClaim({
    claimId: "claim-cap-pre",
    expectedVersion: 4,
    actorId: "actor-approve",
    at: "2026-03-13T11:25:00.000Z",
    idempotencyKey: "approve-cap-pre-ok",
  });
  assert.equal(approved.status, "approved");
  const committed = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-13T12:00:00.000Z",
  });
  assert.deepEqual(committed.balance, {
    granted: "5",
    pending: "0",
    reserved: "2",
    transferred: "3",
    terminated: "0",
    available: "0",
  });
  await ctx.claims.cancelClaim({
    claimId: "claim-cap-pre",
    expectedVersion: 5,
    actorId: "actor-cancel",
    reason: "Reclamo cancelado",
    at: "2026-03-13T12:10:00.000Z",
    idempotencyKey: "cancel-cap-pre",
  });
  const released = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-13T12:15:00.000Z",
  });
  assert.equal(released.balance.transferred, "3");
  assert.equal(released.balance.reserved, "0");
  assert.equal(released.balance.available, "2");
});

test("transferred coverage rejects over-capacity resolution revisions and allows fitting ones", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-transfer-revision",
    policyId: "policy-transfer-revision",
    subject: quantitySubject("5"),
  });
  await openReviewed(ctx, grant.id, "5", "claim-rev-base", {
    openedAt: "2026-03-10T10:00:00.000Z",
  });
  await ctx.claims.reviseResolution({
    claimId: "claim-rev-base",
    expectedVersion: 2,
    actorId: "actor-resolution",
    reason: "Parcial con rechazo",
    lines: [
      line("replacement", "2", { lineId: "1" }),
      line("reject", "3", { lineId: "2", description: "Rechazado" }),
    ],
    recordedAt: "2026-03-11T10:00:00.000Z",
    idempotencyKey: "res-rev-base-1",
  });
  await ctx.claims.approveClaim({
    claimId: "claim-rev-base",
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-rev-base",
  });
  const transferClaim = await prepareReplacementClaim(ctx, grant.id, "3", "claim-rev-transfer");
  await ctx.claims.confirmReplacement(
    replacementInput(transferClaim.id, "3", {
      successorGrantId: "successor-rev-transfer",
      executionId: "exec-rev-transfer",
      transferId: "transfer-rev-transfer",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-rev-transfer",
      },
      idempotencyKey: "replace-rev-transfer",
    }),
  );
  const rejectedRevision = await rejection(
    ctx.claims.reviseResolution({
      claimId: "claim-rev-base",
      expectedVersion: 4,
      actorId: "actor-resolution",
      reason: "Excede saldo",
      lines: [
        line("replacement", "3", { lineId: "1" }),
        line("reject", "2", { lineId: "2", description: "Rechazado" }),
      ],
      recordedAt: "2026-03-14T10:00:00.000Z",
      idempotencyKey: "res-rev-base-too-big",
    }),
  );
  assert.equal(rejectedRevision.name, "ClaimInsufficientCoverageError");
  assert.match(rejectedRevision.message, /available coverage 2/);
  const stillApproved = await ctx.claimQueries.getClaim("claim-rev-base");
  assert.equal(stillApproved.version, 4);
  assert.equal((await ctx.claimQueries.getResolution("claim-rev-base")).revision, 1);
  await ctx.claims.reviseResolution({
    claimId: "claim-rev-base",
    expectedVersion: 4,
    actorId: "actor-resolution",
    reason: "Ajusta pendiente",
    lines: [
      line("replacement", "2", { lineId: "1" }),
      line("reject", "3", { lineId: "2", description: "Rechazado" }),
    ],
    recordedAt: "2026-03-14T10:10:00.000Z",
    idempotencyKey: "res-rev-base-fit",
  });
  const coverage = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-14T11:00:00.000Z",
  });
  assert.equal(coverage.balance.transferred, "3");
  assert.equal(coverage.balance.reserved, "2");
  assert.equal(coverage.balance.available, "0");
});

test("partial preserve, terminate and transfer mixes keep exact balances", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-transfer-mix",
    policyId: "policy-transfer-mix",
    subject: quantitySubject("5"),
  });
  const transferClaim = await prepareReplacementClaim(ctx, grant.id, "2", "claim-mix-transfer");
  await ctx.claims.confirmReplacement(
    replacementInput(transferClaim.id, "2", {
      successorGrantId: "successor-mix-transfer",
      executionId: "exec-mix-transfer",
      transferId: "transfer-mix-transfer",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-mix-transfer",
      },
      idempotencyKey: "replace-mix-transfer",
    }),
  );
  const terminateClaim = await prepareReplacementClaim(ctx, grant.id, "1", "claim-mix-terminate", {
    lines: [line("refund", "1", { effect: "terminate" })],
  });
  await ctx.claims.confirmExecution({
    claimId: terminateClaim.id,
    expectedVersion: 4,
    lineId: "1",
    quantity: "1",
    occurredAt: "2026-03-13T11:00:00.000Z",
    recordedAt: "2026-03-13T11:05:00.000Z",
    reference: {
      source: "billing",
      resourceType: "refund-confirmation",
      resourceId: "refund-mix-terminate",
    },
    actorId: "actor-exec",
    executionId: "exec-mix-terminate",
    idempotencyKey: "exec-mix-terminate",
  });
  const repairClaim = await prepareReplacementClaim(ctx, grant.id, "1", "claim-mix-repair", {
    lines: [line("repair", "1")],
  });
  const beforeRepair = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-13T12:00:00.000Z",
  });
  assert.equal(beforeRepair.balance.reserved, "1");
  assert.equal(beforeRepair.balance.available, "1");
  await ctx.claims.confirmExecution({
    claimId: repairClaim.id,
    expectedVersion: 4,
    lineId: "1",
    quantity: "1",
    occurredAt: "2026-03-13T12:10:00.000Z",
    recordedAt: "2026-03-13T12:15:00.000Z",
    reference: {
      source: "workorder",
      resourceType: "work-order",
      resourceId: "wo-mix-repair",
    },
    actorId: "actor-exec",
    executionId: "exec-mix-repair",
    idempotencyKey: "exec-mix-repair",
  });
  const mixed = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-13T13:00:00.000Z",
  });
  assert.deepEqual(mixed.balance, {
    granted: "5",
    pending: "0",
    reserved: "0",
    transferred: "2",
    terminated: "1",
    available: "2",
  });
  const rejectedOpen = await rejection(
    ctx.claims.openClaim({
      id: "claim-mix-too-big",
      grantId: grant.id,
      counterpartyId: "counterparty-1",
      quantity: "3",
      description: "Falla de motor",
      actorId: "actor-open",
      openedAt: "2026-03-13T13:10:00.000Z",
      idempotencyKey: "open-mix-too-big",
    }),
  );
  assert.equal(rejectedOpen.name, "ClaimInsufficientCoverageError");
  assert.match(rejectedOpen.message, /available coverage 2/);
});

test("late authorized claims use gross historical coverage minus effective transfers", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-late-transfer",
    policyId: "policy-late-transfer",
    subject: quantitySubject("5"),
  });
  const transferClaim = await prepareReplacementClaim(ctx, grant.id, "3", "claim-late-transfer");
  await ctx.claims.confirmReplacement(
    replacementInput(transferClaim.id, "3", {
      successorGrantId: "successor-late-transfer",
      executionId: "exec-late-transfer",
      transferId: "transfer-late-transfer",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-late-transfer",
      },
      idempotencyKey: "replace-late-transfer",
    }),
  );
  const lateBase = {
    grantId: grant.id,
    counterpartyId: "counterparty-1",
    description: "Tardia autorizada",
    actorId: "actor-open",
    openedAt: "2026-04-10T10:00:00.000Z",
    evidence: [
      {
        documentId: "doc-late-transfer",
        kind: "purchase-proof",
        addedAt: "2026-04-10T09:00:00.000Z",
        actorId: "actor-open",
      },
    ],
    externalAuthorization: {
      reference: "auth-late-transfer",
      reason: "Apertura tardia",
      evidenceDocumentId: "doc-late-transfer",
    },
  };
  const rejected = await rejection(
    ctx.claims.openClaim({
      ...lateBase,
      id: "claim-late-transfer-too-big",
      quantity: "3",
      idempotencyKey: "open-late-transfer-3",
    }),
  );
  assert.equal(rejected.name, "ClaimInsufficientCoverageError");
  assert.match(rejected.message, /available coverage 2/);
  const opened = await ctx.claims.openClaim({
    ...lateBase,
    id: "claim-late-transfer-ok",
    quantity: "2",
    idempotencyKey: "open-late-transfer-2",
  });
  await ctx.claims.startClaimReview({
    claimId: opened.id,
    expectedVersion: 1,
    actorId: "actor-review",
    at: "2026-04-10T11:00:00.000Z",
    idempotencyKey: "review-late-transfer",
  });
  await ctx.claims.reviseResolution({
    claimId: opened.id,
    expectedVersion: 2,
    actorId: "actor-resolution",
    reason: "Reemplazo tardio",
    lines: [line("replacement", "2")],
    recordedAt: "2026-04-11T10:00:00.000Z",
    idempotencyKey: "res-late-transfer",
  });
  const approved = await ctx.claims.approveClaim({
    claimId: opened.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-04-12T10:00:00.000Z",
    idempotencyKey: "approve-late-transfer",
  });
  assert.equal(approved.status, "approved");
});

test("second replacement cannot exceed the remaining source balance", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-second-replacement",
    policyId: "policy-second-replacement",
    subject: quantitySubject("5"),
  });
  const firstClaim = await prepareReplacementClaim(ctx, grant.id, "3", "claim-second-first");
  await ctx.claims.confirmReplacement(
    replacementInput(firstClaim.id, "3", {
      successorGrantId: "successor-second-first",
      executionId: "exec-second-first",
      transferId: "transfer-second-first",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-second-first",
      },
      idempotencyKey: "replace-second-first",
    }),
  );
  const secondClaim = await prepareReplacementClaim(ctx, grant.id, "2", "claim-second-second");
  const partial = await ctx.claims.confirmReplacement(
    replacementInput(secondClaim.id, "1", {
      occurredAt: "2026-03-14T10:00:00.000Z",
      recordedAt: "2026-03-14T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-second-partial-1",
      },
      successorGrantId: "successor-second-partial-1",
      executionId: "exec-second-partial-1",
      transferId: "transfer-second-partial-1",
      idempotencyKey: "replace-second-partial-1",
    }),
  );
  assert.equal(partial.sourceBalance.transferred, "4");
  assert.equal(partial.sourceBalance.reserved, "1");
  assert.equal(partial.sourceBalance.available, "0");
  const full = await ctx.claims.confirmReplacement(
    replacementInput(secondClaim.id, "1", {
      expectedVersion: 5,
      occurredAt: "2026-03-14T11:00:00.000Z",
      recordedAt: "2026-03-14T11:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-second-partial-2",
      },
      successorGrantId: "successor-second-partial-2",
      executionId: "exec-second-partial-2",
      transferId: "transfer-second-partial-2",
      idempotencyKey: "replace-second-partial-2",
    }),
  );
  assert.deepEqual(full.sourceBalance, {
    granted: "5",
    pending: "0",
    reserved: "0",
    transferred: "5",
    terminated: "0",
    available: "0",
  });
  const rejected = await rejection(
    ctx.claims.openClaim({
      id: "claim-second-third",
      grantId: grant.id,
      counterpartyId: "counterparty-1",
      quantity: "1",
      description: "Falla de motor",
      actorId: "actor-open",
      openedAt: "2026-03-14T12:00:00.000Z",
      idempotencyKey: "open-second-third",
    }),
  );
  assert.equal(rejected.name, "ClaimInsufficientCoverageError");
  assert.match(rejected.message, /available coverage 0/);
});

test("replacement successor inherits coverage from continuity even when snapshot startsOn invoice", async () => {
  const ctx = setup();
  async function createInvoiceGrant({
    id,
    policyId,
    quantity,
    sliceQuantity,
    replacementPolicy = "remaining",
  }) {
    await ctx.policies.createPolicy(
      policyInput({
        id: policyId,
        startsOn: "invoice",
        replacementPolicy,
        term: { length: 1, unit: "month" },
      }),
    );
    await ctx.policies.createPolicySnapshot({ policyId, tracking: "quantity" });
    const grant = await ctx.grants.registerGrant({
      id,
      direction: "issued",
      subject: quantitySubject(quantity),
      counterpartyId: "counterparty-1",
      snapshot: { source: "policy", policyId, policyVersion: 1, tracking: "quantity" },
      sourceFact: {
        producer: "billing",
        factKind: "product-delivery",
        factId: `fact-${id}`,
        sourceDocumentId: `doc-${id}`,
        sourceLineId: `line-${id}`,
      },
      recordedAt: "2026-01-01T00:00:00.000Z",
    });
    await ctx.grants.activateFromInvoiceFact({
      grantId: grant.id,
      factId: `slice-${id}`,
      sourceDocumentId: `doc-${id}`,
      sourceLineId: `line-${id}`,
      occurredAt: "2026-03-01T00:00:00.000Z",
      slice: { kind: "quantity", sellableId: "sellable-1", quantity: sliceQuantity },
      idempotencyKey: `activate-${id}`,
      recordedAt: "2026-03-01T01:00:00.000Z",
    });
    return grant;
  }

  const source = await createInvoiceGrant({
    id: "grant-invoice-source",
    policyId: "policy-invoice-source",
    quantity: "5",
    sliceQuantity: "5",
  });
  const claim = await prepareReplacementClaim(ctx, source.id, "3", "claim-invoice-source", {
    openedAt: "2026-03-10T10:00:00.000Z",
    reviewAt: "2026-03-11T09:00:00.000Z",
    approveAt: "2026-03-12T10:00:00.000Z",
  });
  const replaced = await ctx.claims.confirmReplacement(
    replacementInput(claim.id, "3", {
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-invoice-source",
      },
      successorGrantId: "successor-invoice-1",
      executionId: "exec-invoice-1",
      transferId: "transfer-invoice-1",
      idempotencyKey: "replace-invoice-1",
    }),
  );
  assert.equal(replaced.successorGrant.snapshot.startsOn, "invoice");
  assert.equal(replaced.successorGrant.startsAt, "2026-03-13T10:00:00.000Z");
  assert.equal(replaced.successorGrant.endsAt, "2026-04-01T00:00:00.000Z");
  const successorCoverage = await ctx.grantQueries.getCoverage({
    grantId: "successor-invoice-1",
    at: "2026-03-14T00:00:00.000Z",
  });
  assert.equal(successorCoverage.status, "active");
  assert.deepEqual(successorCoverage.balance, {
    granted: "3",
    pending: "0",
    reserved: "0",
    transferred: "0",
    terminated: "0",
    available: "3",
  });

  const chainClaim = await prepareReplacementClaim(
    ctx,
    "successor-invoice-1",
    "2",
    "claim-invoice-chain",
    {
      openedAt: "2026-03-14T10:00:00.000Z",
      reviewAt: "2026-03-14T11:00:00.000Z",
      approveAt: "2026-03-15T10:00:00.000Z",
    },
  );
  await ctx.claims.confirmReplacement(
    replacementInput(chainClaim.id, "2", {
      occurredAt: "2026-03-15T10:00:00.000Z",
      recordedAt: "2026-03-15T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-invoice-chain",
      },
      successorSubject: quantitySubject("2", "sellable-2"),
      successorGrantId: "successor-invoice-2",
      executionId: "exec-invoice-2",
      transferId: "transfer-invoice-2",
      idempotencyKey: "replace-invoice-chain",
    }),
  );
  const firstAfterChain = await ctx.grantQueries.getCoverage({
    grantId: "successor-invoice-1",
    at: "2026-03-16T00:00:00.000Z",
  });
  assert.equal(firstAfterChain.status, "active");
  assert.equal(firstAfterChain.balance.transferred, "2");
  assert.equal(firstAfterChain.balance.available, "1");
  const secondAfterChain = await ctx.grantQueries.getCoverage({
    grantId: "successor-invoice-2",
    at: "2026-03-16T00:00:00.000Z",
  });
  assert.equal(secondAfterChain.status, "active");
  assert.deepEqual(secondAfterChain.balance, {
    granted: "2",
    pending: "0",
    reserved: "0",
    transferred: "0",
    terminated: "0",
    available: "2",
  });

  const expiredSource = await createInvoiceGrant({
    id: "grant-invoice-expired",
    policyId: "policy-invoice-expired",
    quantity: "2",
    sliceQuantity: "2",
  });
  const expiredClaim = await prepareReplacementClaim(
    ctx,
    expiredSource.id,
    "2",
    "claim-invoice-expired",
    {
      openedAt: "2026-03-10T10:00:00.000Z",
      reviewAt: "2026-03-11T09:00:00.000Z",
      approveAt: "2026-03-12T10:00:00.000Z",
    },
  );
  const expiredReplaced = await ctx.claims.confirmReplacement(
    replacementInput(expiredClaim.id, "2", {
      occurredAt: "2026-04-05T10:00:00.000Z",
      recordedAt: "2026-04-06T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-invoice-expired",
      },
      successorGrantId: "successor-invoice-expired",
      executionId: "exec-invoice-expired",
      transferId: "transfer-invoice-expired",
      idempotencyKey: "replace-invoice-expired",
    }),
  );
  assert.equal(expiredReplaced.successorGrant.startsAt, "2026-04-05T10:00:00.000Z");
  assert.equal(expiredReplaced.successorGrant.endsAt, "2026-04-01T00:00:00.000Z");
  const expiredCoverage = await ctx.grantQueries.getCoverage({
    grantId: "successor-invoice-expired",
    at: "2026-04-07T00:00:00.000Z",
  });
  assert.equal(expiredCoverage.status, "expired");
  assert.deepEqual(expiredCoverage.balance, {
    granted: "2",
    pending: "0",
    reserved: "0",
    transferred: "0",
    terminated: "0",
    available: "0",
  });
  const expiredOpen = await rejection(
    ctx.claims.openClaim({
      id: "claim-invoice-expired-child",
      grantId: "successor-invoice-expired",
      counterpartyId: "counterparty-1",
      quantity: "1",
      description: "Falla de motor",
      actorId: "actor-open",
      openedAt: "2026-04-07T00:00:00.000Z",
      idempotencyKey: "open-invoice-expired-child",
    }),
  );
  assert.equal(expiredOpen.name, "ClaimExternalAuthorizationRequiredError");
});

test("replacement effective instant prevents overlap across delayed histories and continuities", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-delayed",
    policyId: "policy-delayed",
    subject: quantitySubject("5"),
  });
  const claim = await prepareReplacementClaim(ctx, grant.id, "3", "claim-delayed");
  const replaced = await ctx.claims.confirmReplacement(
    replacementInput(claim.id, "3", {
      occurredAt: "2026-03-10T10:00:00.000Z",
      recordedAt: "2026-03-15T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-delayed",
      },
      successorGrantId: "successor-delayed",
      executionId: "exec-delayed",
      transferId: "transfer-delayed",
      idempotencyKey: "replace-delayed",
    }),
  );
  assert.equal(replaced.transfer.successorStartsAt, "2026-03-10T10:00:00.000Z");
  assert.equal(replaced.successorGrant.startsAt, "2026-03-10T10:00:00.000Z");
  assert.equal(replaced.successorGrant.endsAt, "2026-04-01T00:00:00.000Z");
  assert.equal(
    replaced.successorGrant.replacementProvenance.effectiveAt,
    "2026-03-15T10:05:00.000Z",
  );
  const sourceBefore = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-12T00:00:00.000Z",
  });
  assert.equal(sourceBefore.status, "active");
  assert.deepEqual(sourceBefore.balance, {
    granted: "5",
    pending: "0",
    reserved: "0",
    transferred: "0",
    terminated: "0",
    available: "5",
  });
  const successorBefore = await ctx.grantQueries.getCoverage({
    grantId: "successor-delayed",
    at: "2026-03-12T00:00:00.000Z",
  });
  assert.equal(successorBefore.status, "pending");
  assert.equal(successorBefore.startsAt, "2026-03-15T10:05:00.000Z");
  assert.equal(successorBefore.endsAt, "2026-04-01T00:00:00.000Z");
  assert.match(successorBefore.pendingReason, /effective|starts at/i);
  assert.deepEqual(successorBefore.balance, {
    granted: "3",
    pending: "0",
    reserved: "0",
    transferred: "0",
    terminated: "0",
    available: "0",
  });
  const rejectedBefore = await rejection(
    ctx.claims.openClaim({
      id: "claim-successor-delayed-before",
      grantId: "successor-delayed",
      counterpartyId: "counterparty-1",
      quantity: "1",
      description: "Falla de motor",
      actorId: "actor-open",
      openedAt: "2026-03-12T00:00:00.000Z",
      idempotencyKey: "open-successor-delayed-before",
    }),
  );
  assert.equal(rejectedBefore.name, "ClaimGrantNotActiveError");
  assert.match(rejectedBefore.message, /pending|starts at|awaiting|effective/i);
  const sourceAfter = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-16T00:00:00.000Z",
  });
  assert.equal(sourceAfter.balance.transferred, "3");
  assert.equal(sourceAfter.balance.available, "2");
  const successorAfter = await ctx.grantQueries.getCoverage({
    grantId: "successor-delayed",
    at: "2026-03-16T00:00:00.000Z",
  });
  assert.equal(successorAfter.status, "active");
  assert.equal(successorAfter.balance.available, "3");
  const successorExpired = await ctx.grantQueries.getCoverage({
    grantId: "successor-delayed",
    at: "2026-04-01T00:00:00.000Z",
  });
  assert.equal(successorExpired.status, "expired");
  assert.equal(successorExpired.balance.available, "0");
  const openedAfter = await ctx.claims.openClaim({
    id: "claim-successor-delayed-after",
    grantId: "successor-delayed",
    counterpartyId: "counterparty-1",
    quantity: "3",
    description: "Falla de motor",
    actorId: "actor-open",
    openedAt: "2026-03-16T00:00:00.000Z",
    idempotencyKey: "open-successor-delayed-after",
  });
  assert.equal(openedAfter.id, "claim-successor-delayed-after");

  const restartGrant = await createActiveGrant(ctx, {
    id: "grant-delayed-restart",
    policyId: "policy-delayed-restart",
    subject: quantitySubject("1"),
    replacementPolicy: "restart",
  });
  const restartClaim = await prepareReplacementClaim(
    ctx,
    restartGrant.id,
    "1",
    "claim-delayed-restart",
  );
  const restartResult = await ctx.claims.confirmReplacement(
    replacementInput(restartClaim.id, "1", {
      occurredAt: "2026-03-10T10:00:00.000Z",
      recordedAt: "2026-03-15T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-delayed-restart",
      },
      successorGrantId: "successor-delayed-restart",
      executionId: "exec-delayed-restart",
      transferId: "transfer-delayed-restart",
      idempotencyKey: "replace-delayed-restart",
    }),
  );
  assert.equal(restartResult.successorGrant.startsAt, "2026-03-10T10:00:00.000Z");
  assert.equal(restartResult.successorGrant.endsAt, "2026-04-10T10:00:00.000Z");
  assert.equal(
    restartResult.successorGrant.replacementProvenance.effectiveAt,
    "2026-03-15T10:05:00.000Z",
  );
  const restartBefore = await ctx.grantQueries.getCoverage({
    grantId: "successor-delayed-restart",
    at: "2026-03-12T00:00:00.000Z",
  });
  assert.equal(restartBefore.status, "pending");
  assert.equal(restartBefore.balance.available, "0");
  const restartAfter = await ctx.grantQueries.getCoverage({
    grantId: "successor-delayed-restart",
    at: "2026-03-16T00:00:00.000Z",
  });
  assert.equal(restartAfter.status, "active");
  assert.equal(restartAfter.balance.available, "1");
  const restartWithinTerm = await ctx.grantQueries.getCoverage({
    grantId: "successor-delayed-restart",
    at: "2026-04-05T00:00:00.000Z",
  });
  assert.equal(restartWithinTerm.status, "active");
  assert.equal(restartWithinTerm.balance.available, "1");
  const restartExpired = await ctx.grantQueries.getCoverage({
    grantId: "successor-delayed-restart",
    at: "2026-04-10T10:00:00.000Z",
  });
  assert.equal(restartExpired.status, "expired");
  assert.equal(restartExpired.balance.available, "0");

  const manualGrant = await createActiveGrant(ctx, {
    id: "grant-delayed-manual",
    policyId: "policy-delayed-manual",
    subject: quantitySubject("1"),
    replacementPolicy: "manual",
  });
  const manualClaim = await prepareReplacementClaim(
    ctx,
    manualGrant.id,
    "1",
    "claim-delayed-manual",
  );
  const manualEarly = await rejection(
    ctx.claims.confirmReplacement(
      replacementInput(manualClaim.id, "1", {
        occurredAt: "2026-03-10T10:00:00.000Z",
        recordedAt: "2026-03-15T10:05:00.000Z",
        reference: {
          source: "host",
          resourceType: "replacement-delivery",
          resourceId: "rd-delayed-manual-early",
        },
        continuity: {
          startsAt: "2026-03-14T00:00:00.000Z",
          endsAt: "2026-04-20T00:00:00.000Z",
          actorId: "actor-manual-delayed",
          reason: "Manual delayed",
        },
        idempotencyKey: "replace-delayed-manual-early",
      }),
    ),
  );
  assert.equal(manualEarly.name, "CoverageTransferInvalidPeriodError");
  assert.equal((await ctx.claimQueries.getClaim(manualClaim.id)).version, 4);
  assert.deepEqual(await ctx.claimQueries.getClaimExecutions(manualClaim.id), []);
  assert.deepEqual(await ctx.claimQueries.listCoverageTransfersByClaim(manualClaim.id), []);
  assert.equal(await ctx.grantQueries.getGrant("successor-delayed-manual-early"), null);
  const manualResult = await ctx.claims.confirmReplacement(
    replacementInput(manualClaim.id, "1", {
      occurredAt: "2026-03-10T10:00:00.000Z",
      recordedAt: "2026-03-15T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-delayed-manual",
      },
      continuity: {
        startsAt: "2026-03-16T00:00:00.000Z",
        endsAt: "2026-04-20T00:00:00.000Z",
        actorId: "actor-manual-delayed",
        reason: "Manual delayed",
      },
      successorGrantId: "successor-delayed-manual",
      executionId: "exec-delayed-manual",
      transferId: "transfer-delayed-manual",
      idempotencyKey: "replace-delayed-manual",
    }),
  );
  assert.equal(manualResult.successorGrant.startsAt, "2026-03-16T00:00:00.000Z");
  assert.equal(manualResult.successorGrant.endsAt, "2026-04-20T00:00:00.000Z");
  assert.equal(manualResult.transfer.actorId, "actor-manual-delayed");
  assert.equal(manualResult.transfer.reason, "Manual delayed");
  const manualBetweenSource = await ctx.grantQueries.getCoverage({
    grantId: manualGrant.id,
    at: "2026-03-15T12:00:00.000Z",
  });
  assert.equal(manualBetweenSource.balance.transferred, "1");
  assert.equal(manualBetweenSource.balance.available, "0");
  const manualBetweenSuccessor = await ctx.grantQueries.getCoverage({
    grantId: "successor-delayed-manual",
    at: "2026-03-15T12:00:00.000Z",
  });
  assert.equal(manualBetweenSuccessor.status, "pending");
  assert.equal(manualBetweenSuccessor.balance.available, "0");
  const manualAfter = await ctx.grantQueries.getCoverage({
    grantId: "successor-delayed-manual",
    at: "2026-03-16T00:00:00.000Z",
  });
  assert.equal(manualAfter.status, "active");
  assert.equal(manualAfter.balance.available, "1");
});

test("expired replacement successors with empty continuity windows reject authorized late claims while valid expired windows remain claimable", async () => {
  const ctx = setup();
  const source = await createActiveGrant(ctx, {
    id: "grant-empty-window-source",
    policyId: "policy-empty-window",
    subject: quantitySubject("2"),
    replacementPolicy: "remaining",
  });
  const sourceClaim = await prepareReplacementClaim(ctx, source.id, "2", "claim-empty-window");
  const emptyReplacement = await ctx.claims.confirmReplacement(
    replacementInput(sourceClaim.id, "2", {
      successorGrantId: "successor-empty-window",
      executionId: "exec-empty-window",
      transferId: "transfer-empty-window",
      occurredAt: "2026-04-05T10:00:00.000Z",
      recordedAt: "2026-04-06T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-empty-window",
      },
    }),
  );
  assert.equal(emptyReplacement.successorGrant.startsAt, "2026-04-05T10:00:00.000Z");
  assert.equal(emptyReplacement.successorGrant.endsAt, "2026-04-01T00:00:00.000Z");
  assert.ok(
    Date.parse(emptyReplacement.successorGrant.startsAt) >=
      Date.parse(emptyReplacement.successorGrant.endsAt),
  );
  const emptyCoverage = await ctx.grantQueries.getCoverage({
    grantId: "successor-empty-window",
    at: "2026-04-07T00:00:00.000Z",
  });
  assert.equal(emptyCoverage.status, "expired");
  assert.deepEqual(emptyCoverage.balance, {
    granted: "2",
    pending: "0",
    reserved: "0",
    transferred: "0",
    terminated: "0",
    available: "0",
  });
  const emptyOpenBase = {
    grantId: "successor-empty-window",
    counterpartyId: "counterparty-1",
    description: "Falla tardia",
    actorId: "actor-open",
    openedAt: "2026-04-07T00:00:00.000Z",
  };
  const withoutAuthorization = await rejection(
    ctx.claims.openClaim({
      ...emptyOpenBase,
      id: "claim-empty-no-auth",
      quantity: "1",
      idempotencyKey: "open-empty-no-auth",
    }),
  );
  assert.equal(withoutAuthorization.name, "ClaimExternalAuthorizationRequiredError");
  const emptyEvidence = [
    {
      documentId: "doc-empty-window",
      kind: "purchase-proof",
      addedAt: "2026-04-06T00:00:00.000Z",
      actorId: "actor-open",
    },
  ];
  const emptyAuthorization = {
    reference: "auth-empty-window",
    reason: "Apertura tardia",
    evidenceDocumentId: "doc-empty-window",
  };
  const insufficient = await rejection(
    ctx.claims.openClaim({
      ...emptyOpenBase,
      id: "claim-empty-authorized",
      quantity: "1",
      evidence: emptyEvidence,
      externalAuthorization: emptyAuthorization,
      idempotencyKey: "open-empty-authorized",
    }),
  );
  assert.equal(insufficient.name, "ClaimInsufficientCoverageError");
  assert.match(insufficient.message, /available coverage 0/);
  assert.equal(await ctx.claimQueries.getClaim("claim-empty-authorized"), null);
  assert.deepEqual(await ctx.claimQueries.listClaims({ grantId: "successor-empty-window" }), []);
  assert.equal((await ctx.grantQueries.listGrants({ origin: "replacement" })).length, 1);
  assert.deepEqual(
    await ctx.grantQueries.getCoverage({
      grantId: "successor-empty-window",
      at: "2026-04-07T00:00:00.000Z",
    }),
    emptyCoverage,
  );

  const validSource = await createActiveGrant(ctx, {
    id: "grant-valid-window-source",
    policyId: "policy-valid-window",
    subject: quantitySubject("2"),
    replacementPolicy: "remaining",
  });
  const validClaim = await prepareReplacementClaim(ctx, validSource.id, "2", "claim-valid-window");
  const validReplacement = await ctx.claims.confirmReplacement(
    replacementInput(validClaim.id, "2", {
      successorGrantId: "successor-valid-window",
      executionId: "exec-valid-window",
      transferId: "transfer-valid-window",
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-valid-window",
      },
      idempotencyKey: "replace-valid-window",
    }),
  );
  assert.ok(
    Date.parse(validReplacement.successorGrant.endsAt) >
      Date.parse(validReplacement.successorGrant.startsAt),
  );
  const validExpired = await ctx.grantQueries.getCoverage({
    grantId: "successor-valid-window",
    at: "2026-04-10T00:00:00.000Z",
  });
  assert.equal(validExpired.status, "expired");
  assert.equal(validExpired.balance.available, "0");
  const validLate = await ctx.claims.openClaim({
    id: "claim-valid-late",
    grantId: "successor-valid-window",
    counterpartyId: "counterparty-1",
    quantity: "2",
    description: "Falla tardia autorizada",
    actorId: "actor-open",
    openedAt: "2026-04-10T00:00:00.000Z",
    evidence: [
      {
        documentId: "doc-valid-window",
        kind: "purchase-proof",
        addedAt: "2026-04-09T00:00:00.000Z",
        actorId: "actor-open",
      },
    ],
    externalAuthorization: {
      reference: "auth-valid-window",
      reason: "Apertura tardia",
      evidenceDocumentId: "doc-valid-window",
    },
    idempotencyKey: "open-valid-late",
  });
  assert.equal(validLate.id, "claim-valid-late");
  assert.equal(validLate.quantity, "2");
  assert.equal(validLate.status, "open");
});

test("expired unit replacement successors with empty continuity windows reject authorized late claims", async () => {
  const ctx = setup();
  const source = await createActiveGrant(ctx, {
    id: "grant-unit-empty-source",
    policyId: "policy-unit-empty",
    tracking: "unit",
    subject: unitSubject("unit-source"),
    replacementPolicy: "remaining",
  });
  const claim = await prepareReplacementClaim(ctx, source.id, "1", "claim-unit-empty");
  const replacement = await ctx.claims.confirmReplacement(
    replacementInput(claim.id, "1", {
      successorGrantId: "successor-unit-empty",
      executionId: "exec-unit-empty",
      transferId: "transfer-unit-empty",
      successorSubject: {
        kind: "unit",
        sellableId: "sellable-2",
        unitId: "unit-replacement",
        physicalReferences: [],
      },
      occurredAt: "2026-04-05T10:00:00.000Z",
      recordedAt: "2026-04-06T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-unit-empty",
      },
    }),
  );
  assert.equal(replacement.successorGrant.startsAt, "2026-04-05T10:00:00.000Z");
  assert.equal(replacement.successorGrant.endsAt, "2026-04-01T00:00:00.000Z");
  const expired = await ctx.grantQueries.getCoverage({
    grantId: "successor-unit-empty",
    at: "2026-04-07T00:00:00.000Z",
  });
  assert.equal(expired.status, "expired");
  assert.equal(expired.balance.available, "0");
  const outcome = await rejection(
    ctx.claims.openClaim({
      id: "claim-unit-empty-authorized",
      grantId: "successor-unit-empty",
      counterpartyId: "counterparty-1",
      quantity: "1",
      description: "Falla unitaria tardia",
      actorId: "actor-open",
      openedAt: "2026-04-07T00:00:00.000Z",
      evidence: [
        {
          documentId: "doc-unit-empty",
          kind: "purchase-proof",
          addedAt: "2026-04-06T00:00:00.000Z",
          actorId: "actor-open",
        },
      ],
      externalAuthorization: {
        reference: "auth-unit-empty",
        reason: "Apertura tardia",
        evidenceDocumentId: "doc-unit-empty",
      },
      idempotencyKey: "open-unit-empty-authorized",
    }),
  );
  assert.equal(outcome.name, "ClaimInsufficientCoverageError");
  assert.match(outcome.message, /available coverage 0/);
  assert.equal(await ctx.claimQueries.getClaim("claim-unit-empty-authorized"), null);
  assert.equal((await ctx.claimQueries.listClaims({ grantId: "successor-unit-empty" })).length, 0);
});

test("replacement successor coverage follows audited date corrections and effective availability", async () => {
  const ctx = setup();

  const source = await createActiveGrant(ctx, {
    id: "grant-correction-source",
    policyId: "policy-correction-source",
    subject: quantitySubject("2"),
    replacementPolicy: "restart",
  });
  const claim = await prepareReplacementClaim(ctx, source.id, "2", "claim-correction-source");
  const replaced = await ctx.claims.confirmReplacement(
    replacementInput(claim.id, "2", {
      occurredAt: "2026-03-10T10:00:00.000Z",
      recordedAt: "2026-03-15T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-correction-source",
      },
      successorGrantId: "successor-correction",
      executionId: "exec-correction",
      transferId: "transfer-correction",
      idempotencyKey: "replace-correction-source",
    }),
  );
  assert.equal(replaced.successorGrant.startsAt, "2026-03-10T10:00:00.000Z");
  assert.equal(replaced.successorGrant.endsAt, "2026-04-10T10:00:00.000Z");
  assert.equal(
    replaced.successorGrant.replacementProvenance.effectiveAt,
    "2026-03-15T10:05:00.000Z",
  );

  const correctedLater = await ctx.grants.correctGrantDates({
    grantId: "successor-correction",
    startsAt: "2026-03-20T00:00:00.000Z",
    actorId: "actor-correction",
    reason: "Fecha real corregida",
    idempotencyKey: "correct-successor-later",
    recordedAt: "2026-03-17T00:00:00.000Z",
  });
  assert.equal(correctedLater.status, "pending");
  assert.equal(correctedLater.startsAt, "2026-03-20T00:00:00.000Z");
  assert.equal(correctedLater.endsAt, "2026-04-20T00:00:00.000Z");
  assert.equal(correctedLater.balance.available, "0");

  const historicalBeforeCorrection = await ctx.grantQueries.getCoverage({
    grantId: "successor-correction",
    at: "2026-03-16T00:00:00.000Z",
  });
  assert.equal(historicalBeforeCorrection.status, "active");
  assert.equal(historicalBeforeCorrection.endsAt, "2026-04-10T10:00:00.000Z");
  assert.equal(historicalBeforeCorrection.balance.available, "2");
  assert.equal(historicalBeforeCorrection.history.dateCorrections.length, 0);

  const afterCorrectionBeforeNewStart = await ctx.grantQueries.getCoverage({
    grantId: "successor-correction",
    at: "2026-03-18T00:00:00.000Z",
  });
  assert.equal(afterCorrectionBeforeNewStart.status, "pending");
  assert.equal(afterCorrectionBeforeNewStart.startsAt, "2026-03-20T00:00:00.000Z");
  assert.equal(afterCorrectionBeforeNewStart.endsAt, "2026-04-20T00:00:00.000Z");
  assert.match(afterCorrectionBeforeNewStart.pendingReason, /starts at/i);
  assert.equal(afterCorrectionBeforeNewStart.balance.available, "0");
  assert.equal(afterCorrectionBeforeNewStart.history.dateCorrections.length, 1);

  const pendingOpen = await rejection(
    ctx.claims.openClaim({
      id: "claim-correction-pending",
      grantId: "successor-correction",
      counterpartyId: "counterparty-1",
      quantity: "1",
      description: "Falla de motor",
      actorId: "actor-open",
      openedAt: "2026-03-18T00:00:00.000Z",
      idempotencyKey: "open-correction-pending",
    }),
  );
  assert.equal(pendingOpen.name, "ClaimGrantNotActiveError");

  const atNewStart = await ctx.grantQueries.getCoverage({
    grantId: "successor-correction",
    at: "2026-03-20T00:00:00.000Z",
  });
  assert.equal(atNewStart.status, "active");
  assert.equal(atNewStart.balance.available, "2");

  const atExtendedEnd = await ctx.grantQueries.getCoverage({
    grantId: "successor-correction",
    at: "2026-04-20T00:00:00.000Z",
  });
  assert.equal(atExtendedEnd.status, "expired");
  assert.equal(atExtendedEnd.balance.available, "0");

  await ctx.grants.correctGrantDates({
    grantId: "successor-correction",
    startsAt: "2026-03-05T00:00:00.000Z",
    actorId: "actor-correction",
    reason: "Acorta vigencia corregida",
    idempotencyKey: "correct-successor-shorter",
    recordedAt: "2026-03-25T00:00:00.000Z",
  });
  const shortenedActive = await ctx.grantQueries.getCoverage({
    grantId: "successor-correction",
    at: "2026-03-26T00:00:00.000Z",
  });
  assert.equal(shortenedActive.status, "active");
  assert.equal(shortenedActive.startsAt, "2026-03-15T10:05:00.000Z");
  assert.equal(shortenedActive.endsAt, "2026-04-05T00:00:00.000Z");
  assert.equal(shortenedActive.balance.available, "2");
  const shortenedExpired = await ctx.grantQueries.getCoverage({
    grantId: "successor-correction",
    at: "2026-04-05T00:00:00.000Z",
  });
  assert.equal(shortenedExpired.status, "expired");
  assert.equal(shortenedExpired.balance.available, "0");
  const historicalWithFirstCorrection = await ctx.grantQueries.getCoverage({
    grantId: "successor-correction",
    at: "2026-03-18T00:00:00.000Z",
  });
  assert.equal(historicalWithFirstCorrection.status, "pending");
  assert.equal(historicalWithFirstCorrection.history.dateCorrections.length, 1);

  const emptySource = await createActiveGrant(ctx, {
    id: "grant-correction-empty-source",
    policyId: "policy-correction-empty-source",
    subject: quantitySubject("2"),
    replacementPolicy: "restart",
  });
  const emptyClaim = await prepareReplacementClaim(
    ctx,
    emptySource.id,
    "2",
    "claim-correction-empty",
  );
  await ctx.claims.confirmReplacement(
    replacementInput(emptyClaim.id, "2", {
      occurredAt: "2026-03-10T10:00:00.000Z",
      recordedAt: "2026-03-15T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "rd-correction-empty",
      },
      successorGrantId: "successor-correction-empty",
      executionId: "exec-correction-empty",
      transferId: "transfer-correction-empty",
      idempotencyKey: "replace-correction-empty",
    }),
  );
  const beforeShortening = await ctx.grantQueries.getCoverage({
    grantId: "successor-correction-empty",
    at: "2026-03-16T00:00:00.000Z",
  });
  assert.equal(beforeShortening.status, "active");
  assert.equal(beforeShortening.balance.available, "2");
  await ctx.grants.correctGrantDates({
    grantId: "successor-correction-empty",
    startsAt: "2026-02-01T00:00:00.000Z",
    actorId: "actor-correction",
    reason: "Mueve fin antes de la transferencia",
    idempotencyKey: "correct-successor-before-effective",
    recordedAt: "2026-03-17T00:00:00.000Z",
  });
  const invalidWindow = await ctx.grantQueries.getCoverage({
    grantId: "successor-correction-empty",
    at: "2026-03-18T00:00:00.000Z",
  });
  assert.equal(invalidWindow.status, "expired");
  assert.equal(invalidWindow.balance.available, "0");
  const lateEvidence = [
    {
      documentId: "doc-correction-empty",
      kind: "purchase-proof",
      addedAt: "2026-03-18T00:00:00.000Z",
      actorId: "actor-open",
    },
  ];
  const lateRejected = await rejection(
    ctx.claims.openClaim({
      id: "claim-correction-late",
      grantId: "successor-correction-empty",
      counterpartyId: "counterparty-1",
      quantity: "1",
      description: "Falla tardia",
      actorId: "actor-open",
      openedAt: "2026-03-18T00:00:00.000Z",
      evidence: lateEvidence,
      externalAuthorization: {
        reference: "auth-correction-empty",
        reason: "Apertura tardia",
        evidenceDocumentId: "doc-correction-empty",
      },
      idempotencyKey: "open-correction-late",
    }),
  );
  assert.equal(lateRejected.name, "ClaimInsufficientCoverageError");
  assert.match(lateRejected.message, /available coverage 0/);
  assert.deepEqual(
    await ctx.claimQueries.listClaims({ grantId: "successor-correction-empty" }),
    [],
  );

  const cancelled = await ctx.grants.cancelGrant({
    grantId: "successor-correction-empty",
    actorId: "actor-cancel",
    reason: "Anula sucesora vencida",
    idempotencyKey: "cancel-correction-empty",
    recordedAt: "2026-03-19T00:00:00.000Z",
  });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.balance.available, "0");
  const historicalBeforeCancel = await ctx.grantQueries.getCoverage({
    grantId: "successor-correction-empty",
    at: "2026-03-18T00:00:00.000Z",
  });
  assert.equal(historicalBeforeCancel.status, "expired");
  assert.equal(historicalBeforeCancel.balance.available, "0");
  const afterCancel = await ctx.grantQueries.getCoverage({
    grantId: "successor-correction-empty",
    at: "2026-03-19T00:00:00.000Z",
  });
  assert.equal(afterCancel.status, "cancelled");
  assert.equal(afterCancel.balance.available, "0");
});
