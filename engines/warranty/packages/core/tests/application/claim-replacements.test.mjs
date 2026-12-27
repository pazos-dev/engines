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
  PolicyCommands,
} from "../../dist/index.js";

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
  assert.equal(
    outbox.some(
      (message) => message.topic.includes("claim") || message.topic.includes("execution"),
    ),
    false,
  );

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
  const result = await ctx.claims.confirmReplacement(input);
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
