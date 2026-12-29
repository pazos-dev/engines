import test from "node:test";
import assert from "node:assert/strict";
import {
  ClaimApplicationError,
  ClaimCommands,
  ClaimId,
  ClaimQueries,
  CompanyScope,
  ExecutionError,
  GrantCommands,
  GrantId,
  GrantQueries,
  IdempotencyError,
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

function fixedClock(iso = "2026-03-10T10:00:00.000Z") {
  const instant = new Date(iso);
  return { now: () => new Date(instant.getTime()) };
}

function setup(claimClock = fixedClock()) {
  const scope = new CompanyScope("company-a", "scope-actor");
  const store = new InMemoryWarrantyPolicyStore(scope);
  const policies = new PolicyCommands(store, { idGenerator: createIds("policy") });
  const grants = new GrantCommands(store, {
    idGenerator: createIds("grant"),
    clock: fixedClock("2026-01-01T00:00:00.000Z"),
  });
  const claims = new ClaimCommands(store, { idGenerator: createIds("exec"), clock: claimClock });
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

function unitSubject(unitId = "unit-1") {
  return { kind: "unit", sellableId: "sellable-1", unitId, physicalReferences: [] };
}

async function createActiveGrant(
  ctx,
  {
    id = "grant-1",
    policyId = "policy-1",
    tracking = "quantity",
    subject = quantitySubject(),
    startsAt = "2026-03-01T00:00:00.000Z",
  } = {},
) {
  await ctx.policies.createPolicy(policyInput({ id: policyId }));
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
    startsAt,
  });
}

function line(kind, quantity, overrides = {}) {
  return { kind, quantity, ...overrides };
}

async function openReviewed(ctx, grantId, quantity, overrides = {}) {
  const opened = await ctx.claims.openClaim({
    grantId,
    counterpartyId: "counterparty-1",
    quantity,
    description: "Falla de motor",
    actorId: "actor-open",
    openedAt: "2026-03-10T10:00:00.000Z",
    idempotencyKey: `open-${overrides.id ?? "claim"}`,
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
    idempotencyKey: `approve-${claimId}`,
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
    reference: {
      source: "workorder",
      resourceType: "work-order",
      resourceId: `wo-${claimId}-${lineId}-${quantity}`,
    },
    actorId: "actor-exec",
    idempotencyKey: `exec-${claimId}-${lineId}-${quantity}`,
    executionId:
      overrides.executionId ??
      `id-${overrides.idempotencyKey ?? `${claimId}-${lineId}-${quantity}`}`,
    ...overrides,
  };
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

async function balance(ctx, grantId, at) {
  return (await ctx.grantQueries.getCoverage({ grantId, at })).balance;
}

test("startExecution moves approved to inExecution with effective resolution, idempotency and version", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const claim = await openReviewed(ctx, grant.id, "2", { id: "claim-start" });
  const beforeResolution = await rejection(
    ctx.claims.startExecution({
      claimId: claim.id,
      expectedVersion: 2,
      actorId: "actor-start",
      idempotencyKey: "start-no-resolution",
    }),
  );
  assert.equal(beforeResolution.name, "InvalidClaimTransitionError");

  await revise(ctx, claim.id, 2, [line("repair", "2")]);
  const approved = await approve(ctx, claim.id, 3);
  assert.equal(approved.status, "approved");
  const input = {
    claimId: claim.id,
    expectedVersion: 4,
    actorId: "actor-start",
    reason: "Inicio de ejecucion",
    at: "2026-03-12T11:00:00.000Z",
    idempotencyKey: "start-1",
  };
  const started = await ctx.claims.startExecution(input);
  assert.equal(started.status, "inExecution");
  assert.equal(started.version, 5);
  assert.equal(started.closedAt, undefined);
  assert.deepEqual(started.history.at(-1), {
    previousStatus: "approved",
    newStatus: "inExecution",
    at: "2026-03-12T11:00:00.000Z",
    actorId: "actor-start",
    reason: "Inicio de ejecucion",
  });
  assert.deepEqual(await ctx.claims.startExecution(input), started);
  const conflict = await rejection(ctx.claims.startExecution({ ...input, actorId: "other" }));
  assert.equal(conflict.name, "IdempotencyKeyConflictError");
  const stale = await rejection(
    ctx.claims.startExecution({ ...input, idempotencyKey: "start-stale" }),
  );
  assert.equal(stale.name, "ClaimVersionConflictError");
  assert.equal((await ctx.store.claims.listExecutionsByClaim(ClaimId.from(claim.id))).length, 0);
});

test("confirmExecution validates lines, kind/effect, quantity, unit and references without side effects", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const claim = await openReviewed(ctx, grant.id, "3", { id: "claim-validate" });
  await revise(ctx, claim.id, 2, [
    line("repair", "1"),
    line("reject", "1", { description: "No cubierto" }),
    line("other", "1", { effect: "preserve", description: "Varios" }),
  ]);
  await approve(ctx, claim.id, 3);
  const missingLine = await rejection(
    ctx.claims.confirmExecution(executionInput(claim.id, "missing", "1")),
  );
  assert.equal(missingLine.name, "ClaimExecutionLineNotFoundError");
  const rejectLine = await rejection(
    ctx.claims.confirmExecution(executionInput(claim.id, "2", "1")),
  );
  assert.equal(rejectLine.name, "ClaimExecutionRejectLineError");
  const over = await rejection(ctx.claims.confirmExecution(executionInput(claim.id, "1", "1.01")));
  assert.equal(over.name, "ClaimExecutionOverQuantityError");
  const invalidQty = await rejection(
    ctx.claims.confirmExecution(executionInput(claim.id, "1", "0")),
  );
  assert.equal(invalidQty.name, "InvalidExecutionQuantityError");
  const missingRef = await rejection(
    ctx.claims.confirmExecution(
      executionInput(claim.id, "1", "1", {
        reference: { source: " ", resourceType: "x", resourceId: "y" },
      }),
    ),
  );
  assert.equal(missingRef.name, "InvalidExecutionReferenceError");
  const noOccurred = await rejection(
    ctx.claims.confirmExecution(executionInput(claim.id, "1", "1", { occurredAt: undefined })),
  );
  assert.equal(noOccurred.name, "InvalidClaimCommandError");
  const missingId = await rejection(
    ctx.claims.confirmExecution(executionInput(claim.id, "1", "1", { executionId: undefined })),
  );
  assert.equal(missingId.name, "InvalidExecutionIdError");
  const stored = await ctx.claimQueries.getClaim(claim.id);
  assert.equal(stored.version, 4);
  assert.equal(stored.status, "approved");
  assert.deepEqual(await ctx.claimQueries.getClaimExecutions(claim.id), []);

  const unitGrant = await createActiveGrant(ctx, {
    id: "grant-unit",
    policyId: "policy-unit",
    tracking: "unit",
    subject: unitSubject("unit-unit"),
  });
  const unitClaim = await openReviewed(ctx, unitGrant.id, "1", {
    id: "claim-unit",
    idempotencyKey: "open-unit",
  });
  await revise(ctx, unitClaim.id, 2, [line("repair", "1")], {
    idempotencyKey: "res-unit",
  });
  await approve(ctx, unitClaim.id, 3);
  const fraction = await rejection(
    ctx.claims.confirmExecution(executionInput(unitClaim.id, "1", "0.5", { expectedVersion: 4 })),
  );
  assert.equal(fraction.name, "ClaimExecutionUnitQuantityError");

  const replacementGrant = await createActiveGrant(ctx, {
    id: "grant-replacement",
    policyId: "policy-replacement",
  });
  const replacementClaim = await openReviewed(ctx, replacementGrant.id, "1", {
    id: "claim-replacement",
    idempotencyKey: "open-replacement",
  });
  await revise(ctx, replacementClaim.id, 2, [line("replacement", "1")], {
    idempotencyKey: "res-replacement",
  });
  await approve(ctx, replacementClaim.id, 3);
  const replacement = await rejection(
    ctx.claims.confirmExecution(
      executionInput(replacementClaim.id, "1", "1", { expectedVersion: 4 }),
    ),
  );
  assert.equal(replacement.name, "ClaimReplacementDeferredError");
});

test("partial executions progress approved to inExecution and resolve only when all effective lines complete", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const claim = await openReviewed(ctx, grant.id, "3", { id: "claim-progress" });
  await revise(ctx, claim.id, 2, [
    line("repair", "1"),
    line("reject", "1", { description: "No cubierto" }),
    line("other", "1", { effect: "preserve", description: "Limpieza" }),
  ]);
  const approved = await approve(ctx, claim.id, 3);
  assert.equal(approved.version, 4);
  const first = await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "1", {
      expectedVersion: 4,
      executionId: "exec-explicit-1",
      recordedAt: "2026-03-13T10:05:00.000Z",
    }),
  );
  assert.equal(first.status, "inExecution");
  assert.equal(first.version, 5);
  assert.equal(first.closedAt, undefined);
  assert.equal(first.history.length, 3);
  assert.equal(first.history.at(-1).previousStatus, "approved");
  assert.equal(first.history.at(-1).newStatus, "inExecution");
  assert.equal(first.history.at(-1).at, "2026-03-13T10:05:00.000Z");
  const afterFirstBalance = await balance(ctx, grant.id, "2026-03-13T10:05:00.000Z");
  assert.equal(afterFirstBalance.reserved, "1");
  assert.equal(afterFirstBalance.terminated, "0");
  assert.equal(afterFirstBalance.available, "4");
  const active = await ctx.store.claims.listActiveReservationsByClaim(ClaimId.from(claim.id));
  assert.deepEqual(
    active.map((item) => [item.lineId, item.quantity.toDecimal(), item.status]),
    [["3", "1", "active"]],
  );
  const execs = await ctx.claimQueries.getClaimExecutions(claim.id);
  assert.equal(execs.length, 1);
  assert.deepEqual(execs[0], {
    id: "exec-explicit-1",
    grantId: grant.id,
    claimId: claim.id,
    revision: 1,
    lineId: "1",
    kind: "repair",
    effect: "preserve",
    quantity: "1",
    reference: {
      source: "workorder",
      resourceType: "work-order",
      resourceId: "wo-claim-progress-1-1",
    },
    occurredAt: "2026-03-13T10:00:00.000Z",
    recordedAt: "2026-03-13T10:05:00.000Z",
    actorId: "actor-exec",
  });
  assert.equal(Object.getPrototypeOf(execs[0]), Object.prototype);

  const second = await ctx.claims.confirmExecution(
    executionInput(claim.id, "3", "1", {
      expectedVersion: 5,
      occurredAt: "2026-03-13T11:00:00.000Z",
      recordedAt: "2026-03-13T11:05:00.000Z",
      executionDate: "2026-03-13T11:00:00.000Z",
      reference: {
        source: "host",
        resourceType: "evidence",
        resourceId: "evidence-claim-progress-3",
      },
    }),
  );
  assert.equal(second.status, "resolved");
  assert.equal(second.version, 6);
  assert.equal(second.closedAt, "2026-03-13T11:05:00.000Z");
  assert.equal(second.history.length, 4);
  assert.equal(second.history.at(-1).previousStatus, "inExecution");
  assert.equal(second.history.at(-1).newStatus, "resolved");
  assert.equal(second.history.at(-1).at, "2026-03-13T11:05:00.000Z");
  assert.deepEqual(
    (await ctx.store.claims.listReservationsByGrant(GrantId.from(grant.id))).map((item) => [
      item.lineId,
      item.status,
    ]),
    [
      ["1", "released"],
      ["3", "released"],
    ],
  );
  const resolvedBalance = await balance(ctx, grant.id, "2026-03-13T11:10:00.000Z");
  assert.equal(resolvedBalance.reserved, "0");
  assert.equal(resolvedBalance.available, "5");
  const afterResolved = await rejection(
    ctx.claims.confirmExecution(
      executionInput(claim.id, "1", "1", {
        expectedVersion: 6,
        idempotencyKey: "exec-after-resolve",
        reference: { source: "workorder", resourceType: "work-order", resourceId: "wo-after" },
      }),
    ),
  );
  assert.equal(afterResolved.name, "ClaimExecutionNotAllowedError");
});

test("partial execution while inExecution increments version without history transition", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const claim = await openReviewed(ctx, grant.id, "2", { id: "claim-partial-same" });
  await revise(ctx, claim.id, 2, [line("repair", "2")]);
  await approve(ctx, claim.id, 3);
  const started = await ctx.claims.startExecution({
    claimId: claim.id,
    expectedVersion: 4,
    actorId: "actor-start",
    at: "2026-03-12T11:00:00.000Z",
    idempotencyKey: "start-partial-same",
  });
  assert.equal(started.version, 5);
  const historyBefore = started.history.length;
  const partial = await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "0.5", {
      expectedVersion: 5,
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-partial-1",
    }),
  );
  assert.equal(partial.status, "inExecution");
  assert.equal(partial.version, 6);
  assert.equal(partial.history.length, historyBefore);
  const partialBalance = await balance(ctx, grant.id, "2026-03-13T10:05:00.000Z");
  assert.equal(partialBalance.reserved, "1.5");
  assert.equal(partialBalance.available, "3.5");
  const historical = await balance(ctx, grant.id, "2026-03-13T09:59:59.000Z");
  assert.equal(historical.reserved, "2");
  assert.equal(historical.available, "3");
  const current = await ctx.store.claims.listActiveReservationsByClaim(ClaimId.from(claim.id));
  assert.equal(current.length, 1);
  assert.equal(current[0].status, "active");
  assert.equal(current[0].quantity.toDecimal(), "2");
});

test("terminate and preserve effects update reserved, terminated, available and coverage status", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const claim = await openReviewed(ctx, grant.id, "3", { id: "claim-terminate" });
  await revise(ctx, claim.id, 2, [line("refund", "3", { effect: "terminate" })]);
  await approve(ctx, claim.id, 3);
  const partial = await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "1", {
      expectedVersion: 4,
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "refund-partial",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-partial-1",
      },
    }),
  );
  assert.equal(partial.status, "inExecution");
  const partialBalance = await balance(ctx, grant.id, "2026-03-13T10:05:00.000Z");
  assert.deepEqual(partialBalance, {
    granted: "5",
    pending: "0",
    reserved: "2",
    transferred: "0",
    terminated: "1",
    available: "2",
  });
  const beforeOccurrence = await balance(ctx, grant.id, "2026-03-13T09:59:59.000Z");
  assert.equal(beforeOccurrence.terminated, "0");
  assert.equal(beforeOccurrence.reserved, "3");
  const stillActive = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-13T10:05:00.000Z",
  });
  assert.equal(stillActive.status, "active");
  const activeReservation = await ctx.store.claims.listActiveReservationsByClaim(
    ClaimId.from(claim.id),
  );
  assert.equal(activeReservation.length, 1);
  assert.equal(activeReservation[0].status, "active");

  const final = await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "2", {
      expectedVersion: 5,
      occurredAt: "2026-03-13T11:00:00.000Z",
      recordedAt: "2026-03-13T11:05:00.000Z",
      idempotencyKey: "refund-rest",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-1",
      },
    }),
  );
  assert.equal(final.status, "resolved");
  const finalBalance = await balance(ctx, grant.id, "2026-03-13T11:05:00.000Z");
  assert.deepEqual(finalBalance, {
    granted: "5",
    pending: "0",
    reserved: "0",
    transferred: "0",
    terminated: "3",
    available: "2",
  });
  const reservation = (await ctx.store.claims.listReservationsByGrant(GrantId.from(grant.id)))[0];
  assert.equal(reservation.status, "consumed");
  const terminatedStatus = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-13T11:10:00.000Z",
  });
  assert.equal(terminatedStatus.status, "active");
  assert.equal(
    (await ctx.grantQueries.getCoverage({ grantId: grant.id, at: "2026-03-13T11:10:00.000Z" }))
      .balance.terminated,
    "3",
  );

  const fullGrant = await createActiveGrant(ctx, {
    id: "grant-terminate-all",
    policyId: "policy-terminate-all",
    subject: quantitySubject("3"),
  });
  const fullClaim = await openReviewed(ctx, fullGrant.id, "3", {
    id: "claim-terminate-all",
    idempotencyKey: "open-terminate-all",
  });
  await revise(ctx, fullClaim.id, 2, [line("refund", "3", { effect: "terminate" })], {
    idempotencyKey: "res-terminate-all",
  });
  await approve(ctx, fullClaim.id, 3);
  const resolved = await ctx.claims.confirmExecution(
    executionInput(fullClaim.id, "1", "3", {
      expectedVersion: 4,
      occurredAt: "2026-03-13T12:00:00.000Z",
      recordedAt: "2026-03-13T12:05:00.000Z",
      idempotencyKey: "refund-all",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-all",
      },
    }),
  );
  assert.equal(resolved.status, "resolved");
  const terminatedCoverage = await ctx.grantQueries.getCoverage({
    grantId: fullGrant.id,
    at: "2026-03-13T12:10:00.000Z",
  });
  assert.equal(terminatedCoverage.status, "terminated");
  assert.deepEqual(terminatedCoverage.balance, {
    granted: "3",
    pending: "0",
    reserved: "0",
    transferred: "0",
    terminated: "3",
    available: "0",
  });
  const beforeTermination = await ctx.grantQueries.getCoverage({
    grantId: fullGrant.id,
    at: "2026-03-13T11:59:59.000Z",
  });
  assert.equal(beforeTermination.status, "active");
  const listedTerminated = await ctx.grantQueries.listCoverage({
    at: "2026-03-13T12:10:00.000Z",
    status: "terminated",
  });
  assert.deepEqual(
    listedTerminated.map((row) => row.grantId),
    [fullGrant.id],
  );

  const preserveGrant = await createActiveGrant(ctx, {
    id: "grant-preserve-refund",
    policyId: "policy-preserve-refund",
  });
  const preserveClaim = await openReviewed(ctx, preserveGrant.id, "2", {
    id: "claim-preserve-refund",
    idempotencyKey: "open-preserve-refund",
  });
  await revise(ctx, preserveClaim.id, 2, [line("refund", "2", { effect: "preserve" })], {
    idempotencyKey: "res-preserve-refund",
  });
  await approve(ctx, preserveClaim.id, 3);
  await ctx.claims.confirmExecution(
    executionInput(preserveClaim.id, "1", "2", {
      expectedVersion: 4,
      occurredAt: "2026-03-13T13:00:00.000Z",
      recordedAt: "2026-03-13T13:05:00.000Z",
      idempotencyKey: "refund-preserve-full",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-preserve",
      },
    }),
  );
  const preserveBalance = await balance(ctx, preserveGrant.id, "2026-03-13T13:10:00.000Z");
  assert.equal(preserveBalance.reserved, "0");
  assert.equal(preserveBalance.terminated, "0");
  assert.equal(preserveBalance.available, "5");
  const preserveCoverage = await ctx.grantQueries.getCoverage({
    grantId: preserveGrant.id,
    at: "2026-03-13T13:10:00.000Z",
  });
  assert.equal(preserveCoverage.status, "active");
});

test("execution idempotency replay, payload conflict, shared business reference and rollback", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const claim = await openReviewed(ctx, grant.id, "2", { id: "claim-idem-exec" });
  await revise(ctx, claim.id, 2, [line("repair", "2")]);
  await approve(ctx, claim.id, 3);
  const input = executionInput(claim.id, "1", "1", {
    expectedVersion: 4,
    executionId: "exec-idem",
    recordedAt: "2026-03-13T10:05:00.000Z",
    idempotencyKey: "exec-idem-key",
  });
  const first = await ctx.claims.confirmExecution(input);
  const replay = await ctx.claims.confirmExecution(input);
  assert.deepEqual(replay, first);
  const conflict = await rejection(ctx.claims.confirmExecution({ ...input, quantity: "0.5" }));
  assert.equal(conflict.name, "IdempotencyKeyConflictError");
  assert.equal(conflict.instance instanceof IdempotencyError, true);
  assert.equal((await ctx.claimQueries.getClaimExecutions(claim.id)).length, 1);

  const secondClaim = await openReviewed(ctx, grant.id, "1", {
    id: "claim-ref-conflict",
    idempotencyKey: "open-ref-conflict",
  });
  await revise(ctx, secondClaim.id, 2, [line("repair", "1")], {
    idempotencyKey: "res-ref-conflict",
  });
  await approve(ctx, secondClaim.id, 3, { idempotencyKey: "approve-ref-conflict" });
  const sameRef = await ctx.claims.confirmExecution(
    executionInput(secondClaim.id, "1", "1", {
      expectedVersion: 4,
      executionId: "exec-same-ref-other",
      idempotencyKey: "exec-ref-shared",
      reference: input.reference,
      recordedAt: "2026-03-13T10:06:00.000Z",
    }),
  );
  assert.equal(sameRef.status, "resolved");
  assert.equal((await ctx.claimQueries.getClaimExecutions(secondClaim.id)).length, 1);

  const thirdClaim = await openReviewed(ctx, grant.id, "1", {
    id: "claim-rollback-exec",
    idempotencyKey: "open-rollback-exec",
  });
  await revise(ctx, thirdClaim.id, 2, [line("repair", "1")], {
    idempotencyKey: "res-rollback-exec",
  });
  await approve(ctx, thirdClaim.id, 3, { idempotencyKey: "approve-rollback-exec" });
  const rollbackKey = "exec-rollback-key";
  await assert.rejects(
    ctx.store.run(ctx.scope, async () => {
      await ctx.claims.confirmExecution(
        executionInput(thirdClaim.id, "1", "1", {
          expectedVersion: 4,
          idempotencyKey: rollbackKey,
          reference: {
            source: "workorder",
            resourceType: "work-order",
            resourceId: "wo-rollback",
          },
          recordedAt: "2026-03-13T10:07:00.000Z",
        }),
      );
      throw new Error("force execution rollback");
    }),
    /force execution rollback/,
  );
  assert.equal((await ctx.claimQueries.getClaimExecutions(thirdClaim.id)).length, 0);
  assert.equal((await ctx.claimQueries.getClaim(thirdClaim.id)).version, 4);
  const retried = await ctx.claims.confirmExecution(
    executionInput(thirdClaim.id, "1", "1", {
      expectedVersion: 4,
      idempotencyKey: rollbackKey,
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "wo-rollback",
      },
      recordedAt: "2026-03-13T10:07:00.000Z",
    }),
  );
  assert.equal(retried.status, "resolved");
  assert.equal((await ctx.claimQueries.getClaimExecutions(thirdClaim.id)).length, 1);
});

test("non-repair references stay single-use across claims", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const claims = await Promise.all(
    ["a", "b"].map((suffix) => openReviewed(ctx, grant.id, "1", { id: `claim-r-${suffix}` })),
  );
  for (const claim of claims) {
    await revise(ctx, claim.id, 2, [line("refund", "1", { effect: "terminate" })]);
    await approve(ctx, claim.id, 3);
  }
  const reference = { source: "billing", resourceType: "refund-confirmation", resourceId: "r" };
  const input = (claimId, executionId) =>
    executionInput(claimId, "1", "1", { executionId, idempotencyKey: executionId, reference });
  await ctx.claims.confirmExecution(input(claims[0].id, "exec-ra"));
  const duplicate = await rejection(ctx.claims.confirmExecution(input(claims[1].id, "exec-rb")));
  assert.equal(duplicate.name, "ExecutionReferenceConflictError");
});

test("confirmExecution identifies repeated work order partials by executionId and replays or conflicts on executionId", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-exec-identity",
    subject: quantitySubject("4"),
  });
  const claim = await openReviewed(ctx, grant.id, "4", { id: "claim-exec-identity" });
  await revise(ctx, claim.id, 2, [line("repair", "4", { lineId: "1" })], {
    idempotencyKey: "res-exec-identity",
  });
  await approve(ctx, claim.id, 3, { idempotencyKey: "approve-exec-identity" });
  const sharedReference = {
    source: "workorder",
    resourceType: "work-order",
    resourceId: "wo-shared-partial",
  };
  const first = await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "2", {
      expectedVersion: 4,
      executionId: "wo-exec-1",
      reference: sharedReference,
      idempotencyKey: "wo-key-1",
    }),
  );
  assert.equal(first.status, "inExecution");
  assert.equal(first.version, 5);
  const second = await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "2", {
      expectedVersion: 5,
      executionId: "wo-exec-2",
      reference: sharedReference,
      idempotencyKey: "wo-key-2",
    }),
  );
  assert.equal(second.status, "resolved");
  assert.equal(second.version, 6);
  const executions = await ctx.claimQueries.getClaimExecutions(claim.id);
  assert.deepEqual(
    executions.map((execution) => [execution.id, execution.lineId, execution.quantity]),
    [
      ["wo-exec-1", "1", "2"],
      ["wo-exec-2", "1", "2"],
    ],
  );
  assert.deepEqual(
    executions.map((execution) => execution.reference.resourceId),
    ["wo-shared-partial", "wo-shared-partial"],
  );
  const confirmedEvents = ctx.store.outbox
    .listMessages()
    .filter((message) => message.topic === "warranty.execution-confirmed");
  assert.deepEqual(confirmedEvents.map((message) => message.id).toSorted(), [
    "claim-execution-confirmed:wo-exec-1",
    "claim-execution-confirmed:wo-exec-2",
  ]);

  const beforeReplay = ctx.store.outbox.listMessages().length;
  const replay = await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "2", {
      expectedVersion: 4,
      executionId: "wo-exec-1",
      reference: sharedReference,
      idempotencyKey: "wo-key-1-replay",
    }),
  );
  assert.equal(replay.status, "resolved");
  assert.equal(replay.version, 6);
  assert.equal((await ctx.claimQueries.getClaimExecutions(claim.id)).length, 2);
  assert.equal(ctx.store.outbox.listMessages().length, beforeReplay);

  const conflict = await rejection(
    ctx.claims.confirmExecution(
      executionInput(claim.id, "1", "2", {
        expectedVersion: 6,
        executionId: "wo-exec-1",
        reference: {
          source: "workorder",
          resourceType: "work-order",
          resourceId: "wo-other",
        },
        idempotencyKey: "wo-key-conflict",
      }),
    ),
  );
  assert.equal(conflict.name, "ExecutionFactConflictError");
  assert.equal(conflict.instance instanceof ExecutionError, true);
  assert.equal((await ctx.claimQueries.getClaimExecutions(claim.id)).length, 2);
  assert.equal(ctx.store.outbox.listMessages().length, beforeReplay);
});

test("revision after partial execution preserves executions and reserves only pending quantity", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const claim = await openReviewed(ctx, grant.id, "3", { id: "claim-revise-after" });
  await revise(ctx, claim.id, 2, [line("repair", "3")]);
  await approve(ctx, claim.id, 3);
  const partial = await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "1", {
      expectedVersion: 4,
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "partial-before-revise",
    }),
  );
  assert.equal(partial.status, "inExecution");
  assert.equal(partial.version, 5);
  const revised = await ctx.claims.reviseResolution({
    claimId: claim.id,
    expectedVersion: 5,
    actorId: "actor-resolution",
    reason: "Ajuste pendiente",
    lines: [line("repair", "2"), line("reject", "1", { description: "Parte" })],
    recordedAt: "2026-03-14T10:00:00.000Z",
    idempotencyKey: "revise-after-exec",
  });
  assert.equal(revised.revision, 2);
  assert.equal(revised.lines.find((item) => item.lineId === "1").quantity, "2");
  const stored = await ctx.claimQueries.getClaim(claim.id);
  assert.equal(stored.status, "inExecution");
  assert.equal(stored.version, 6);
  assert.equal(stored.currentResolutionRevision, 2);
  assert.equal((await ctx.claimQueries.listResolutionRevisions(claim.id)).length, 2);
  assert.equal((await ctx.claimQueries.getClaimExecutions(claim.id)).length, 1);
  const reservations = await ctx.store.claims.listReservationsByGrant(GrantId.from(grant.id));
  assert.deepEqual(
    reservations.map((item) => [
      item.revision,
      item.lineId,
      item.quantity.toDecimal(),
      item.status,
    ]),
    [
      [1, "1", "3", "released"],
      [2, "1", "1", "active"],
    ],
  );
  const coverage = await balance(ctx, grant.id, "2026-03-14T10:05:00.000Z");
  assert.equal(coverage.reserved, "1");
  assert.equal(coverage.available, "4");

  const removeExecuted = await rejection(
    ctx.claims.reviseResolution({
      claimId: claim.id,
      expectedVersion: 6,
      actorId: "actor-resolution",
      reason: "Quitar linea",
      lines: [
        line("repair", "1", { lineId: "other" }),
        line("reject", "2", { lineId: "2", description: "x" }),
      ],
      recordedAt: "2026-03-15T10:00:00.000Z",
      idempotencyKey: "revise-remove-executed",
    }),
  );
  assert.equal(removeExecuted.name, "ClaimExecutedLineMissingError");
  const changeSnapshot = await rejection(
    ctx.claims.reviseResolution({
      claimId: claim.id,
      expectedVersion: 6,
      actorId: "actor-resolution",
      reason: "Cambiar tipo",
      lines: [
        line("refund", "2", { lineId: "1" }),
        line("reject", "1", { lineId: "2", description: "x" }),
      ],
      recordedAt: "2026-03-15T10:00:00.000Z",
      idempotencyKey: "revise-change-snapshot",
    }),
  );
  assert.equal(changeSnapshot.name, "ClaimExecutedLineChangedError");
  const reduce = await rejection(
    ctx.claims.reviseResolution({
      claimId: claim.id,
      expectedVersion: 6,
      actorId: "actor-resolution",
      reason: "Reducir",
      lines: [
        line("repair", "0.5", { lineId: "1" }),
        line("reject", "2.5", { lineId: "2", description: "x" }),
      ],
      recordedAt: "2026-03-15T10:00:00.000Z",
      idempotencyKey: "revise-reduce-executed",
    }),
  );
  assert.equal(reduce.name, "ClaimExecutedQuantityReducedError");
  const allReject = await rejection(
    ctx.claims.reviseResolution({
      claimId: claim.id,
      expectedVersion: 6,
      actorId: "actor-resolution",
      reason: "Todo rechazo",
      lines: [line("reject", "3", { description: "x" })],
      recordedAt: "2026-03-15T10:00:00.000Z",
      idempotencyKey: "revise-all-reject-in-execution",
    }),
  );
  assert.equal(allReject.name, "ClaimEffectiveLineRequiredError");
  assert.equal((await ctx.claimQueries.getClaim(claim.id)).version, 6);
  const finalExecution = await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "1", {
      expectedVersion: 6,
      occurredAt: "2026-03-16T10:00:00.000Z",
      recordedAt: "2026-03-16T10:05:00.000Z",
      idempotencyKey: "partial-after-revise",
      reference: { source: "workorder", resourceType: "work-order", resourceId: "wo-final" },
    }),
  );
  assert.equal(finalExecution.status, "resolved");
  assert.equal(finalExecution.version, 7);
});

test("cancelClaim blocks inExecution irreversible executions and releases preserve-only pending work", async () => {
  const ctx = setup();
  const terminateGrant = await createActiveGrant(ctx, {
    id: "grant-cancel-terminate",
    policyId: "policy-cancel-terminate",
  });
  const terminateClaim = await openReviewed(ctx, terminateGrant.id, "2", {
    id: "claim-cancel-terminate",
    idempotencyKey: "open-cancel-terminate",
  });
  await revise(ctx, terminateClaim.id, 2, [line("refund", "2", { effect: "terminate" })], {
    idempotencyKey: "res-cancel-terminate",
  });
  await approve(ctx, terminateClaim.id, 3);
  await ctx.claims.confirmExecution(
    executionInput(terminateClaim.id, "1", "1", {
      expectedVersion: 4,
      idempotencyKey: "exec-cancel-terminate",
      recordedAt: "2026-03-13T10:05:00.000Z",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-cancel-terminate",
      },
    }),
  );
  const blockedCancel = await rejection(
    ctx.claims.cancelClaim({
      claimId: terminateClaim.id,
      expectedVersion: 5,
      actorId: "actor-cancel",
      reason: "Cancelar",
      cancellationGuard: { nothingIrreversible: true, pendingReleased: true },
      at: "2026-03-14T10:00:00.000Z",
      idempotencyKey: "cancel-terminate-blocked",
    }),
  );
  assert.equal(blockedCancel.name, "ClaimIrreversibleExecutionError");
  assert.equal((await ctx.claimQueries.getClaim(terminateClaim.id)).status, "inExecution");
  assert.equal((await ctx.claimQueries.getClaim(terminateClaim.id)).version, 5);

  const preserveGrant = await createActiveGrant(ctx, {
    id: "grant-cancel-preserve",
    policyId: "policy-cancel-preserve",
  });
  const preserveClaim = await openReviewed(ctx, preserveGrant.id, "2", {
    id: "claim-cancel-preserve",
    idempotencyKey: "open-cancel-preserve",
  });
  await revise(ctx, preserveClaim.id, 2, [line("repair", "2")], {
    idempotencyKey: "res-cancel-preserve",
  });
  await approve(ctx, preserveClaim.id, 3);
  await ctx.claims.confirmExecution(
    executionInput(preserveClaim.id, "1", "1", {
      expectedVersion: 4,
      idempotencyKey: "exec-cancel-preserve",
      recordedAt: "2026-03-13T10:05:00.000Z",
    }),
  );
  const guardMissing = await rejection(
    ctx.claims.cancelClaim({
      claimId: preserveClaim.id,
      expectedVersion: 5,
      actorId: "actor-cancel",
      reason: "Cancelar",
      at: "2026-03-14T10:00:00.000Z",
      idempotencyKey: "cancel-preserve-no-guard",
    }),
  );
  assert.equal(guardMissing.name, "ClaimCompensationRequiredError");
  const cancelled = await ctx.claims.cancelClaim({
    claimId: preserveClaim.id,
    expectedVersion: 5,
    actorId: "actor-cancel",
    reason: "Cancelar preservando",
    cancellationGuard: { nothingIrreversible: true, pendingReleased: true },
    at: "2026-03-14T10:00:00.000Z",
    idempotencyKey: "cancel-preserve-ok",
  });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.version, 6);
  assert.deepEqual(
    await ctx.store.claims.listActiveReservationsByClaim(ClaimId.from(preserveClaim.id)),
    [],
  );
  const balanceAfterCancel = await balance(ctx, preserveGrant.id, "2026-03-14T10:05:00.000Z");
  assert.equal(balanceAfterCancel.reserved, "0");
  assert.equal(balanceAfterCancel.terminated, "0");
  assert.equal(balanceAfterCancel.available, "5");
});

test("cancelGrant blocks irreversible executions and succeeds after full preserve execution", async () => {
  const ctx = setup();
  const terminateGrant = await createActiveGrant(ctx, {
    id: "grant-cancel-grant-terminated",
    policyId: "policy-cancel-grant-terminated",
  });
  const terminateClaim = await openReviewed(ctx, terminateGrant.id, "2", {
    id: "claim-cancel-grant-terminated",
    idempotencyKey: "open-cancel-grant-terminated",
  });
  await revise(ctx, terminateClaim.id, 2, [line("refund", "2", { effect: "terminate" })], {
    idempotencyKey: "res-cancel-grant-terminated",
  });
  await approve(ctx, terminateClaim.id, 3);
  await ctx.claims.confirmExecution(
    executionInput(terminateClaim.id, "1", "2", {
      expectedVersion: 4,
      idempotencyKey: "exec-cancel-grant-terminated",
      recordedAt: "2026-03-13T10:05:00.000Z",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-term",
      },
    }),
  );
  const blocked = await rejection(
    ctx.grants.cancelGrant({
      grantId: terminateGrant.id,
      actorId: "actor-cancel",
      reason: "Anular",
      recordedAt: "2026-03-14T10:00:00.000Z",
      idempotencyKey: "cancel-grant-after-terminate",
    }),
  );
  assert.equal(blocked.name, "GrantCancellationBlockedByExecutionsError");

  const preserveGrant = await createActiveGrant(ctx, {
    id: "grant-cancel-grant-preserve",
    policyId: "policy-cancel-grant-preserve",
  });
  const preserveClaim = await openReviewed(ctx, preserveGrant.id, "1", {
    id: "claim-cancel-grant-preserve",
    idempotencyKey: "open-cancel-grant-preserve",
  });
  await revise(ctx, preserveClaim.id, 2, [line("repair", "1")], {
    idempotencyKey: "res-cancel-grant-preserve",
  });
  await approve(ctx, preserveClaim.id, 3);
  await ctx.claims.confirmExecution(
    executionInput(preserveClaim.id, "1", "1", {
      expectedVersion: 4,
      idempotencyKey: "exec-cancel-grant-preserve",
      recordedAt: "2026-03-13T10:05:00.000Z",
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "wo-preserve",
      },
    }),
  );
  const cancelled = await ctx.grants.cancelGrant({
    grantId: preserveGrant.id,
    actorId: "actor-cancel",
    reason: "Anular",
    recordedAt: "2026-03-14T10:00:00.000Z",
    idempotencyKey: "cancel-grant-after-preserve",
  });
  assert.equal(cancelled.status, "cancelled");
});

test("coverage balances count only executions known and effective at the query instant", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const claim = await openReviewed(ctx, grant.id, "2", { id: "claim-effective" });
  await revise(ctx, claim.id, 2, [line("refund", "2", { effect: "terminate" })]);
  await approve(ctx, claim.id, 3);
  const execution = await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "1", {
      expectedVersion: 4,
      occurredAt: "2026-03-15T10:00:00.000Z",
      recordedAt: "2026-03-14T10:05:00.000Z",
      idempotencyKey: "exec-effective-window",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-window",
      },
    }),
  );
  assert.equal(execution.status, "inExecution");
  const beforeOccurred = await balance(ctx, grant.id, "2026-03-15T09:59:59.000Z");
  assert.equal(beforeOccurred.terminated, "0");
  assert.equal(beforeOccurred.reserved, "2");
  assert.equal(beforeOccurred.available, "3");
  const atOccurred = await balance(ctx, grant.id, "2026-03-15T10:00:00.000Z");
  assert.equal(atOccurred.terminated, "1");
  assert.equal(atOccurred.reserved, "1");
  assert.equal(atOccurred.available, "3");
});

test("coverage balance combines partial invoice slices, reservations and terminate executions", async () => {
  const ctx = setup();
  await ctx.policies.createPolicy(
    policyInput({
      id: "policy-slice-exec",
      startsOn: "invoice",
      term: { length: 1, unit: "month" },
    }),
  );
  await ctx.policies.createPolicySnapshot({ policyId: "policy-slice-exec", tracking: "quantity" });
  const grant = await ctx.grants.registerGrant({
    id: "grant-slice-exec",
    direction: "issued",
    subject: quantitySubject("10"),
    counterpartyId: "counterparty-1",
    snapshot: {
      source: "policy",
      policyId: "policy-slice-exec",
      policyVersion: 1,
      tracking: "quantity",
    },
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "fact-slice-exec",
      sourceDocumentId: "doc-fact-slice-exec",
      sourceLineId: "line-fact-slice-exec",
    },
    recordedAt: "2026-02-01T00:00:00.000Z",
  });
  await ctx.grants.activateFromInvoiceFact({
    grantId: grant.id,
    factId: "slice-exec-4",
    sourceDocumentId: "doc-slice-exec-4",
    sourceLineId: "line-slice-exec-4",
    occurredAt: "2026-03-01T00:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "4" },
    idempotencyKey: "activate-slice-exec-4",
    recordedAt: "2026-03-01T01:00:00.000Z",
  });
  const claim = await openReviewed(ctx, grant.id, "4", {
    id: "claim-slice-exec",
    idempotencyKey: "open-slice-exec",
    openedAt: "2026-03-10T10:00:00.000Z",
  });
  await revise(ctx, claim.id, 2, [line("refund", "4", { effect: "terminate" })], {
    idempotencyKey: "res-slice-exec",
  });
  await approve(ctx, claim.id, 3, { idempotencyKey: "approve-slice-exec" });
  const reserved = await balance(ctx, grant.id, "2026-03-12T10:00:00.000Z");
  assert.deepEqual(reserved, {
    granted: "10",
    pending: "6",
    reserved: "4",
    transferred: "0",
    terminated: "0",
    available: "0",
  });
  await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "2", {
      expectedVersion: 4,
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "slice-exec-partial",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "slice-refund-1",
      },
    }),
  );
  const partial = await balance(ctx, grant.id, "2026-03-13T10:05:00.000Z");
  assert.deepEqual(partial, {
    granted: "10",
    pending: "6",
    reserved: "2",
    transferred: "0",
    terminated: "2",
    available: "0",
  });
  await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "2", {
      expectedVersion: 5,
      occurredAt: "2026-03-13T11:00:00.000Z",
      recordedAt: "2026-03-13T11:05:00.000Z",
      idempotencyKey: "slice-exec-rest",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "slice-refund-2",
      },
    }),
  );
  const fullyTerminated = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-13T11:05:00.000Z",
  });
  assert.equal(fullyTerminated.status, "terminated");
  assert.deepEqual(fullyTerminated.balance, {
    granted: "10",
    pending: "6",
    reserved: "0",
    transferred: "0",
    terminated: "4",
    available: "0",
  });
});

test("getClaimExecutions orders by recordedAt and id and returns an empty list for missing claims", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const claim = await openReviewed(ctx, grant.id, "2", { id: "claim-order" });
  await revise(ctx, claim.id, 2, [line("repair", "2")]);
  await approve(ctx, claim.id, 3);
  await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "1", {
      expectedVersion: 4,
      executionId: "exec-b",
      recordedAt: "2026-03-13T10:05:00.000Z",
      occurredAt: "2026-03-13T10:00:00.000Z",
      idempotencyKey: "order-b",
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "wo-b",
      },
    }),
  );
  await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "1", {
      expectedVersion: 5,
      executionId: "exec-a",
      recordedAt: "2026-03-13T10:05:00.000Z",
      occurredAt: "2026-03-13T10:01:00.000Z",
      idempotencyKey: "order-a",
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "wo-a",
      },
    }),
  );
  const executions = await ctx.claimQueries.getClaimExecutions(claim.id);
  assert.deepEqual(
    executions.map((item) => item.id),
    ["exec-a", "exec-b"],
  );
  assert.deepEqual(await ctx.claimQueries.getClaimExecutions("missing"), []);
  assert.equal((await ctx.claimQueries.getClaim(claim.id)).status, "resolved");
});

test("claim execution errors stay typed ClaimApplicationError and rollback keeps prior state", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const claim = await openReviewed(ctx, grant.id, "1", { id: "claim-typed" });
  await revise(ctx, claim.id, 2, [line("repair", "1")]);
  await approve(ctx, claim.id, 3);
  const failure = await rejection(
    ctx.claims.confirmExecution(executionInput(claim.id, "missing", "1", { expectedVersion: 4 })),
  );
  assert.equal(failure.instance instanceof ClaimApplicationError, true);
  assert.equal((await ctx.claimQueries.getClaim(claim.id)).status, "approved");
  assert.equal((await ctx.claimQueries.getClaimExecutions(claim.id)).length, 0);
  assert.equal(
    (await ctx.store.claims.listActiveReservationsByClaim(ClaimId.from(claim.id))).length,
    1,
  );
});

test("preserve execution with future occurredAt keeps reservation active until settlement", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-future-preserve",
    policyId: "policy-future-preserve",
  });
  const claim = await openReviewed(ctx, grant.id, "3", {
    id: "claim-future-preserve",
    idempotencyKey: "open-future-preserve",
  });
  await revise(ctx, claim.id, 2, [line("repair", "3")], {
    idempotencyKey: "res-future-preserve",
  });
  const secondClaim = await openReviewed(ctx, grant.id, "3", {
    id: "claim-future-preserve-second",
    idempotencyKey: "open-future-preserve-second",
  });
  await revise(ctx, secondClaim.id, 2, [line("repair", "3")], {
    idempotencyKey: "res-future-preserve-second",
  });
  await approve(ctx, claim.id, 3, { idempotencyKey: "approve-future-preserve" });
  const resolved = await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "3", {
      expectedVersion: 4,
      occurredAt: "2026-03-15T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-future-preserve",
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "wo-future-preserve",
      },
    }),
  );
  assert.equal(resolved.status, "resolved");
  assert.equal(resolved.closedAt, "2026-03-13T10:05:00.000Z");

  const gap = await balance(ctx, grant.id, "2026-03-14T10:00:00.000Z");
  assert.deepEqual(gap, {
    granted: "5",
    pending: "0",
    reserved: "3",
    transferred: "0",
    terminated: "0",
    available: "2",
  });
  const openOver = await rejection(
    ctx.claims.openClaim({
      id: "claim-future-preserve-over",
      grantId: grant.id,
      counterpartyId: "counterparty-1",
      quantity: "3",
      description: "Falla de motor",
      actorId: "actor-open",
      openedAt: "2026-03-14T11:00:00.000Z",
      idempotencyKey: "open-future-preserve-over",
    }),
  );
  assert.equal(openOver.name, "ClaimInsufficientCoverageError");
  assert.equal(
    openOver.message,
    `claim quantity 3 exceeds available coverage 2 for grant ${grant.id}`,
  );
  const approveOver = await rejection(
    approve(ctx, secondClaim.id, 3, {
      at: "2026-03-14T12:00:00.000Z",
      idempotencyKey: "approve-future-preserve-second-over",
    }),
  );
  assert.equal(approveOver.name, "ClaimInsufficientCoverageError");
  assert.equal(
    approveOver.message,
    `claim quantity 3 exceeds available coverage 2 for grant ${grant.id}`,
  );
  assert.equal((await ctx.claimQueries.getClaim(secondClaim.id)).status, "inReview");

  const settled = await balance(ctx, grant.id, "2026-03-15T10:00:00.000Z");
  assert.equal(settled.reserved, "0");
  assert.equal(settled.available, "5");
  const reservations = await ctx.store.claims.listReservationsByGrant(GrantId.from(grant.id));
  const reservation = reservations.find((item) => item.claimId.value === claim.id);
  assert.ok(reservation);
  assert.equal(reservation.status, "released");
  assert.equal(reservation.releasedAt.toISOString(), "2026-03-15T10:00:00.000Z");
  assert.ok(reservation.releasedAt.getTime() >= reservation.createdAt.getTime());
  const approvedSecond = await approve(ctx, secondClaim.id, 3, {
    at: "2026-03-15T10:01:00.000Z",
    idempotencyKey: "approve-future-preserve-second-ok",
  });
  assert.equal(approvedSecond.status, "approved");
});

test("terminate execution with future occurredAt keeps reservation until termination settles", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-future-terminate",
    policyId: "policy-future-terminate",
  });
  const claim = await openReviewed(ctx, grant.id, "3", {
    id: "claim-future-terminate",
    idempotencyKey: "open-future-terminate",
  });
  await revise(ctx, claim.id, 2, [line("refund", "3", { effect: "terminate" })], {
    idempotencyKey: "res-future-terminate",
  });
  const secondClaim = await openReviewed(ctx, grant.id, "3", {
    id: "claim-future-terminate-second",
    idempotencyKey: "open-future-terminate-second",
  });
  await revise(ctx, secondClaim.id, 2, [line("repair", "3")], {
    idempotencyKey: "res-future-terminate-second",
  });
  await approve(ctx, claim.id, 3, { idempotencyKey: "approve-future-terminate" });
  const resolved = await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "3", {
      expectedVersion: 4,
      occurredAt: "2026-03-15T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-future-terminate",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-future-terminate",
      },
    }),
  );
  assert.equal(resolved.status, "resolved");
  assert.equal(resolved.closedAt, "2026-03-13T10:05:00.000Z");

  const gap = await balance(ctx, grant.id, "2026-03-14T10:00:00.000Z");
  assert.deepEqual(gap, {
    granted: "5",
    pending: "0",
    reserved: "3",
    transferred: "0",
    terminated: "0",
    available: "2",
  });
  const openOver = await rejection(
    ctx.claims.openClaim({
      id: "claim-future-terminate-over",
      grantId: grant.id,
      counterpartyId: "counterparty-1",
      quantity: "3",
      description: "Falla de motor",
      actorId: "actor-open",
      openedAt: "2026-03-14T11:00:00.000Z",
      idempotencyKey: "open-future-terminate-over",
    }),
  );
  assert.equal(openOver.name, "ClaimInsufficientCoverageError");
  const approveOver = await rejection(
    approve(ctx, secondClaim.id, 3, {
      at: "2026-03-14T12:00:00.000Z",
      idempotencyKey: "approve-future-terminate-second-over",
    }),
  );
  assert.equal(approveOver.name, "ClaimInsufficientCoverageError");
  assert.equal((await ctx.claimQueries.getClaim(secondClaim.id)).status, "inReview");

  const settled = await balance(ctx, grant.id, "2026-03-15T10:00:00.000Z");
  assert.deepEqual(settled, {
    granted: "5",
    pending: "0",
    reserved: "0",
    transferred: "0",
    terminated: "3",
    available: "2",
  });
  const reservation = (await ctx.store.claims.listReservationsByGrant(GrantId.from(grant.id))).find(
    (item) => item.claimId.value === claim.id,
  );
  assert.ok(reservation);
  assert.equal(reservation.status, "consumed");
  assert.equal(reservation.releasedAt.toISOString(), "2026-03-15T10:00:00.000Z");
  assert.ok(reservation.releasedAt.getTime() >= reservation.createdAt.getTime());
});

test("reviseResolution closes inExecution claims whose effective lines are all executed", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-revise-complete",
    policyId: "policy-revise-complete",
  });
  const claim = await openReviewed(ctx, grant.id, "3", {
    id: "claim-revise-complete",
    idempotencyKey: "open-revise-complete",
  });
  await revise(
    ctx,
    claim.id,
    2,
    [
      line("refund", "2", { lineId: "1", effect: "terminate" }),
      line("repair", "1", { lineId: "2" }),
    ],
    { idempotencyKey: "res-revise-complete-v1" },
  );
  await approve(ctx, claim.id, 3, { idempotencyKey: "approve-revise-complete" });
  const partial = await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "2", {
      expectedVersion: 4,
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-revise-complete-line1",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-revise-complete",
      },
    }),
  );
  assert.equal(partial.status, "inExecution");
  assert.equal(partial.version, 5);
  const beforeRevision = await balance(ctx, grant.id, "2026-03-14T09:00:00.000Z");
  assert.equal(beforeRevision.terminated, "2");
  assert.equal(beforeRevision.reserved, "1");
  assert.equal(beforeRevision.available, "2");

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
      idempotencyKey: "res-revise-complete-v2",
    },
  );
  assert.equal(revised.revision, 2);
  const stored = await ctx.claimQueries.getClaim(claim.id);
  assert.equal(stored.status, "resolved");
  assert.equal(stored.version, 6);
  assert.equal(stored.closedAt, "2026-03-14T10:00:00.000Z");
  assert.equal(stored.currentResolutionRevision, 2);
  assert.equal(stored.history.length, 4);
  assert.deepEqual(stored.history.at(-1), {
    previousStatus: "inExecution",
    newStatus: "resolved",
    at: "2026-03-14T10:00:00.000Z",
    actorId: "actor-resolution",
    reason: "Rechazar pendiente",
  });
  assert.equal((await ctx.claimQueries.listResolutionRevisions(claim.id)).length, 2);
  const reservations = await ctx.store.claims.listReservationsByGrant(GrantId.from(grant.id));
  assert.deepEqual(
    reservations.map((item) => [
      item.revision,
      item.lineId,
      item.quantity.toDecimal(),
      item.status,
    ]),
    [
      [1, "1", "2", "consumed"],
      [1, "2", "1", "released"],
    ],
  );
  assert.deepEqual(
    await ctx.store.claims.listActiveReservationsByClaim(ClaimId.from(claim.id)),
    [],
  );
  const afterRevision = await balance(ctx, grant.id, "2026-03-14T10:05:00.000Z");
  assert.equal(afterRevision.terminated, "2");
  assert.equal(afterRevision.reserved, "0");
  assert.equal(afterRevision.available, "3");
  const notStuck = await rejection(
    ctx.claims.confirmExecution(
      executionInput(claim.id, "2", "1", {
        expectedVersion: 6,
        occurredAt: "2026-03-14T11:00:00.000Z",
        recordedAt: "2026-03-14T11:05:00.000Z",
        idempotencyKey: "exec-revise-complete-after",
        reference: {
          source: "workorder",
          resourceType: "work-order",
          resourceId: "wo-revise-complete-after",
        },
      }),
    ),
  );
  assert.equal(notStuck.name, "ClaimExecutionNotAllowedError");
});

test("reviseResolution keeps inExecution claims open when a reduced pending line remains", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-revise-pending",
    policyId: "policy-revise-pending",
  });
  const claim = await openReviewed(ctx, grant.id, "4", {
    id: "claim-revise-pending",
    idempotencyKey: "open-revise-pending",
  });
  await revise(
    ctx,
    claim.id,
    2,
    [
      line("refund", "2", { lineId: "1", effect: "terminate" }),
      line("repair", "2", { lineId: "2" }),
    ],
    { idempotencyKey: "res-revise-pending-v1" },
  );
  await approve(ctx, claim.id, 3, { idempotencyKey: "approve-revise-pending" });
  await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "2", {
      expectedVersion: 4,
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-revise-pending-line1",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-revise-pending",
      },
    }),
  );
  const revised = await revise(
    ctx,
    claim.id,
    5,
    [
      line("refund", "2", { lineId: "1", effect: "terminate" }),
      line("repair", "1", { lineId: "2" }),
      line("reject", "1", { lineId: "3", description: "Ajuste rechazado" }),
    ],
    {
      recordedAt: "2026-03-15T10:00:00.000Z",
      reason: "Reducir pendiente",
      idempotencyKey: "res-revise-pending-v2",
    },
  );
  assert.equal(revised.revision, 2);
  const stored = await ctx.claimQueries.getClaim(claim.id);
  assert.equal(stored.status, "inExecution");
  assert.equal(stored.version, 6);
  assert.equal(stored.closedAt, undefined);
  assert.equal(stored.history.length, 3);
  assert.equal(stored.currentResolutionRevision, 2);
  const reservations = await ctx.store.claims.listReservationsByGrant(GrantId.from(grant.id));
  assert.deepEqual(
    reservations.map((item) => [
      item.revision,
      item.lineId,
      item.quantity.toDecimal(),
      item.status,
    ]),
    [
      [1, "1", "2", "consumed"],
      [1, "2", "2", "released"],
      [2, "2", "1", "active"],
    ],
  );
  const active = await ctx.store.claims.listActiveReservationsByClaim(ClaimId.from(claim.id));
  assert.equal(active.length, 1);
  assert.equal(active[0].revision, 2);
  assert.equal(active[0].lineId, "2");
  assert.equal(active[0].quantity.toDecimal(), "1");
  const balanceAfterRevision = await balance(ctx, grant.id, "2026-03-15T10:05:00.000Z");
  assert.equal(balanceAfterRevision.terminated, "2");
  assert.equal(balanceAfterRevision.reserved, "1");
  assert.equal(balanceAfterRevision.available, "2");
  const completed = await ctx.claims.confirmExecution(
    executionInput(claim.id, "2", "1", {
      expectedVersion: 6,
      occurredAt: "2026-03-16T10:00:00.000Z",
      recordedAt: "2026-03-16T10:05:00.000Z",
      idempotencyKey: "exec-revise-pending-line2",
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "wo-revise-pending-line2",
      },
    }),
  );
  assert.equal(completed.status, "resolved");
  assert.equal(completed.version, 7);
  const finalBalance = await balance(ctx, grant.id, "2026-03-16T10:05:00.000Z");
  assert.equal(finalBalance.terminated, "2");
  assert.equal(finalBalance.reserved, "0");
  assert.equal(finalBalance.available, "3");
});

test("capacity cannot re-consume coverage terminated after a claim was opened", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-cap-terminated",
    policyId: "policy-cap-terminated",
  });
  const claimA = await openReviewed(ctx, grant.id, "3", {
    id: "claim-cap-a",
    idempotencyKey: "open-cap-a",
  });
  await revise(ctx, claimA.id, 2, [line("refund", "3", { effect: "terminate" })], {
    idempotencyKey: "res-cap-a",
  });
  const claimB = await openReviewed(ctx, grant.id, "3", {
    id: "claim-cap-b",
    idempotencyKey: "open-cap-b",
  });
  await revise(ctx, claimB.id, 2, [line("repair", "3")], { idempotencyKey: "res-cap-b" });
  await approve(ctx, claimA.id, 3, { idempotencyKey: "approve-cap-a" });
  const blockedBefore = await rejection(
    approve(ctx, claimB.id, 3, {
      at: "2026-03-12T11:00:00.000Z",
      idempotencyKey: "approve-cap-b-before",
    }),
  );
  assert.equal(blockedBefore.name, "ClaimInsufficientCoverageError");
  assert.match(blockedBefore.message, /available coverage 2/);
  await ctx.claims.confirmExecution(
    executionInput(claimA.id, "1", "3", {
      expectedVersion: 4,
      idempotencyKey: "exec-cap-a",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-cap-a",
      },
    }),
  );
  const blockedAfter = await rejection(
    approve(ctx, claimB.id, 3, {
      at: "2026-03-14T10:00:00.000Z",
      idempotencyKey: "approve-cap-b-after",
    }),
  );
  assert.equal(blockedAfter.name, "ClaimInsufficientCoverageError");
  assert.match(blockedAfter.message, /available coverage 2/);
  assert.equal((await ctx.claimQueries.getClaim(claimB.id)).status, "inReview");
  const openAfter = await rejection(
    ctx.claims.openClaim({
      id: "claim-cap-after",
      grantId: grant.id,
      counterpartyId: "counterparty-1",
      quantity: "3",
      description: "Falla tardia",
      actorId: "actor-open",
      openedAt: "2026-03-14T10:01:00.000Z",
      idempotencyKey: "open-cap-after",
    }),
  );
  assert.equal(openAfter.name, "ClaimInsufficientCoverageError");
  assert.match(openAfter.message, /available coverage 2/);
  const settled = await balance(ctx, grant.id, "2026-03-14T10:05:00.000Z");
  assert.equal(settled.terminated, "3");
  assert.equal(settled.reserved, "0");
  assert.equal(settled.available, "2");
});

test("partial terminate plus pending reservation counts committed coverage and preserve frees it", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-cap-partial",
    policyId: "policy-cap-partial",
  });
  const termClaim = await openReviewed(ctx, grant.id, "3", {
    id: "claim-term-partial",
    idempotencyKey: "open-term-partial",
  });
  await revise(ctx, termClaim.id, 2, [line("refund", "3", { effect: "terminate" })], {
    idempotencyKey: "res-term-partial",
  });
  const overClaim = await openReviewed(ctx, grant.id, "3", {
    id: "claim-term-over",
    idempotencyKey: "open-term-over",
  });
  await revise(ctx, overClaim.id, 2, [line("repair", "3")], { idempotencyKey: "res-term-over" });
  const fitClaim = await openReviewed(ctx, grant.id, "2", {
    id: "claim-term-fit",
    idempotencyKey: "open-term-fit",
  });
  await revise(ctx, fitClaim.id, 2, [line("repair", "2")], { idempotencyKey: "res-term-fit" });
  await approve(ctx, termClaim.id, 3, { idempotencyKey: "approve-term-partial" });
  await ctx.claims.confirmExecution(
    executionInput(termClaim.id, "1", "1", {
      expectedVersion: 4,
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-term-partial",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-term-partial",
      },
    }),
  );
  const over = await rejection(
    approve(ctx, overClaim.id, 3, {
      at: "2026-03-14T10:00:00.000Z",
      idempotencyKey: "approve-term-over",
    }),
  );
  assert.equal(over.name, "ClaimInsufficientCoverageError");
  assert.match(over.message, /available coverage 2/);
  await approve(ctx, fitClaim.id, 3, {
    at: "2026-03-14T11:00:00.000Z",
    idempotencyKey: "approve-term-fit",
  });
  const partialBalance = await balance(ctx, grant.id, "2026-03-14T11:05:00.000Z");
  assert.deepEqual(partialBalance, {
    granted: "5",
    pending: "0",
    reserved: "4",
    transferred: "0",
    terminated: "1",
    available: "0",
  });

  const preserveGrant = await createActiveGrant(ctx, {
    id: "grant-cap-preserve",
    policyId: "policy-cap-preserve",
  });
  const preserveClaim = await openReviewed(ctx, preserveGrant.id, "3", {
    id: "claim-preserve-a",
    idempotencyKey: "open-preserve-a",
  });
  await revise(ctx, preserveClaim.id, 2, [line("repair", "3")], {
    idempotencyKey: "res-preserve-a",
  });
  const second = await openReviewed(ctx, preserveGrant.id, "3", {
    id: "claim-preserve-b",
    idempotencyKey: "open-preserve-b",
  });
  await revise(ctx, second.id, 2, [line("repair", "3")], { idempotencyKey: "res-preserve-b" });
  await approve(ctx, preserveClaim.id, 3, { idempotencyKey: "approve-preserve-a" });
  const blocked = await rejection(
    approve(ctx, second.id, 3, {
      at: "2026-03-12T11:00:00.000Z",
      idempotencyKey: "approve-preserve-b-over",
    }),
  );
  assert.equal(blocked.name, "ClaimInsufficientCoverageError");
  await ctx.claims.confirmExecution(
    executionInput(preserveClaim.id, "1", "1", {
      expectedVersion: 4,
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-preserve-a-1",
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "wo-preserve-a-1",
      },
    }),
  );
  const approvedSecond = await approve(ctx, second.id, 3, {
    at: "2026-03-13T11:00:00.000Z",
    idempotencyKey: "approve-preserve-b-ok",
  });
  assert.equal(approvedSecond.status, "approved");
  const afterPartial = await balance(ctx, preserveGrant.id, "2026-03-13T11:05:00.000Z");
  assert.equal(afterPartial.reserved, "5");
  assert.equal(afterPartial.available, "0");
  await ctx.claims.confirmExecution(
    executionInput(preserveClaim.id, "1", "2", {
      expectedVersion: 5,
      occurredAt: "2026-03-13T12:00:00.000Z",
      recordedAt: "2026-03-13T12:05:00.000Z",
      idempotencyKey: "exec-preserve-a-2",
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "wo-preserve-a-2",
      },
    }),
  );
  const afterFull = await balance(ctx, preserveGrant.id, "2026-03-13T12:05:00.000Z");
  assert.equal(afterFull.reserved, "3");
  assert.equal(afterFull.terminated, "0");
  assert.equal(afterFull.available, "2");
});

test("late authorized expired claim subtracts global terminations at approval", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-late-term",
    policyId: "policy-late-term",
    startsAt: "2026-03-01T00:00:00.000Z",
  });
  const first = await openReviewed(ctx, grant.id, "2", {
    id: "claim-late-term-first",
    idempotencyKey: "open-late-term-first",
  });
  await revise(ctx, first.id, 2, [line("refund", "2", { effect: "terminate" })], {
    idempotencyKey: "res-late-term-first",
  });
  await approve(ctx, first.id, 3, { idempotencyKey: "approve-late-term-first" });
  await ctx.claims.confirmExecution(
    executionInput(first.id, "1", "2", {
      expectedVersion: 4,
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-late-term-first",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-late-term-first",
      },
    }),
  );
  const late = await ctx.claims.openClaim({
    id: "claim-late-term-second",
    grantId: grant.id,
    counterpartyId: "counterparty-1",
    quantity: "3",
    description: "Tardia autorizada",
    actorId: "actor-open",
    openedAt: "2026-04-10T10:00:00.000Z",
    evidence: [
      {
        documentId: "doc-late-term",
        kind: "purchase-proof",
        addedAt: "2026-04-10T09:00:00.000Z",
        actorId: "actor-open",
      },
    ],
    externalAuthorization: {
      reference: "auth-late-term",
      reason: "Apertura tardia",
      evidenceDocumentId: "doc-late-term",
    },
    idempotencyKey: "open-late-term-second",
  });
  await ctx.claims.startClaimReview({
    claimId: late.id,
    expectedVersion: 1,
    actorId: "actor-review",
    at: "2026-04-10T11:00:00.000Z",
    idempotencyKey: "review-late-term-second",
  });
  await revise(ctx, late.id, 2, [line("refund", "3", { effect: "terminate" })], {
    recordedAt: "2026-04-11T10:00:00.000Z",
    idempotencyKey: "res-late-term-second",
  });
  const extra = await openReviewed(ctx, grant.id, "1", {
    id: "claim-late-term-extra",
    idempotencyKey: "open-late-term-extra",
  });
  await revise(ctx, extra.id, 2, [line("refund", "1", { effect: "terminate" })], {
    idempotencyKey: "res-late-term-extra",
  });
  await approve(ctx, extra.id, 3, {
    at: "2026-04-10T12:00:00.000Z",
    idempotencyKey: "approve-late-term-extra",
  });
  await ctx.claims.confirmExecution(
    executionInput(extra.id, "1", "1", {
      expectedVersion: 4,
      occurredAt: "2026-04-11T09:00:00.000Z",
      recordedAt: "2026-04-11T09:05:00.000Z",
      idempotencyKey: "exec-late-term-extra",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-late-term-extra",
      },
    }),
  );
  const rejected = await rejection(
    approve(ctx, late.id, 3, {
      at: "2026-04-12T10:00:00.000Z",
      idempotencyKey: "approve-late-term-second",
    }),
  );
  assert.equal(rejected.name, "ClaimInsufficientCoverageError");
  assert.equal(
    rejected.message,
    `claim quantity 3 exceeds available coverage 2 for grant ${grant.id}`,
  );
});

test("revision capacity excludes own reservations and includes own terminated executions", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-rev-capacity",
    policyId: "policy-rev-capacity",
  });
  const claim = await openReviewed(ctx, grant.id, "5", {
    id: "claim-rev-capacity",
    idempotencyKey: "open-rev-capacity",
  });
  await revise(
    ctx,
    claim.id,
    2,
    [
      line("refund", "3", { lineId: "1", effect: "terminate" }),
      line("reject", "2", { lineId: "2", description: "Pendiente" }),
    ],
    { idempotencyKey: "res-rev-capacity-v1" },
  );
  await approve(ctx, claim.id, 3, { idempotencyKey: "approve-rev-capacity" });
  await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "1", {
      expectedVersion: 4,
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-rev-capacity",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-rev-capacity",
      },
    }),
  );
  const other = await openReviewed(ctx, grant.id, "1", {
    id: "claim-rev-capacity-other",
    idempotencyKey: "open-rev-capacity-other",
  });
  await revise(ctx, other.id, 2, [line("repair", "1")], {
    idempotencyKey: "res-rev-capacity-other",
  });
  await approve(ctx, other.id, 3, {
    at: "2026-03-14T10:00:00.000Z",
    idempotencyKey: "approve-rev-capacity-other",
  });
  const revised = await revise(
    ctx,
    claim.id,
    5,
    [
      line("refund", "3", { lineId: "1", effect: "terminate" }),
      line("reject", "2", { lineId: "2", description: "Pendiente" }),
    ],
    {
      recordedAt: "2026-03-15T10:00:00.000Z",
      idempotencyKey: "res-rev-capacity-v2",
    },
  );
  assert.equal(revised.revision, 2);
  const balanceAfter = await balance(ctx, grant.id, "2026-03-15T10:05:00.000Z");
  assert.equal(balanceAfter.terminated, "1");
  assert.equal(balanceAfter.reserved, "3");
  assert.equal(balanceAfter.available, "1");
  const blocked = await rejection(
    revise(
      ctx,
      claim.id,
      6,
      [
        line("refund", "3", { lineId: "1", effect: "terminate" }),
        line("other", "2", { lineId: "2", effect: "preserve", description: "Otro" }),
      ],
      {
        recordedAt: "2026-03-16T10:00:00.000Z",
        idempotencyKey: "res-rev-capacity-v3",
      },
    ),
  );
  assert.equal(blocked.name, "ClaimInsufficientCoverageError");
  assert.equal(
    blocked.message,
    `claim quantity 4 exceeds available coverage 3 for grant ${grant.id}`,
  );
  const stored = await ctx.claimQueries.getClaim(claim.id);
  assert.equal(stored.version, 6);
  assert.equal(stored.currentResolutionRevision, 2);
  const active = await ctx.store.claims.listActiveReservationsByClaim(ClaimId.from(claim.id));
  assert.equal(active.length, 1);
  assert.equal(active[0].revision, 2);
});

test("out-of-order executions keep reservations committed until max effectiveAt", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-ooo-preserve",
    policyId: "policy-ooo-preserve",
  });
  const claim = await openReviewed(ctx, grant.id, "3", {
    id: "claim-ooo-preserve",
    idempotencyKey: "open-ooo-preserve",
  });
  await revise(ctx, claim.id, 2, [line("repair", "3")], {
    idempotencyKey: "res-ooo-preserve",
  });
  const other = await openReviewed(ctx, grant.id, "5", {
    id: "claim-ooo-preserve-other",
    idempotencyKey: "open-ooo-preserve-other",
  });
  await revise(ctx, other.id, 2, [line("repair", "5")], {
    idempotencyKey: "res-ooo-preserve-other",
  });
  await approve(ctx, claim.id, 3, { idempotencyKey: "approve-ooo-preserve" });
  await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "1", {
      expectedVersion: 4,
      executionId: "exec-ooo-1",
      occurredAt: "2026-03-20T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-ooo-1",
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "wo-ooo-1",
      },
    }),
  );
  const completed = await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "2", {
      expectedVersion: 5,
      executionId: "exec-ooo-2",
      occurredAt: "2026-03-15T10:00:00.000Z",
      recordedAt: "2026-03-15T10:05:00.000Z",
      idempotencyKey: "exec-ooo-2",
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "wo-ooo-2",
      },
    }),
  );
  assert.equal(completed.status, "resolved");
  const reservation = (await ctx.store.claims.listReservationsByGrant(GrantId.from(grant.id))).find(
    (item) => item.claimId.value === claim.id,
  );
  assert.ok(reservation);
  assert.equal(reservation.status, "released");
  assert.equal(reservation.releasedAt.toISOString(), "2026-03-20T10:00:00.000Z");
  const between = await balance(ctx, grant.id, "2026-03-16T10:00:00.000Z");
  assert.equal(between.reserved, "1");
  assert.equal(between.available, "4");
  const blocked = await rejection(
    approve(ctx, other.id, 3, {
      at: "2026-03-16T11:00:00.000Z",
      idempotencyKey: "approve-ooo-preserve-other-over",
    }),
  );
  assert.equal(blocked.name, "ClaimInsufficientCoverageError");
  assert.equal(
    blocked.message,
    `claim quantity 5 exceeds available coverage 4 for grant ${grant.id}`,
  );
  const later = await balance(ctx, grant.id, "2026-03-20T10:00:00.000Z");
  assert.equal(later.reserved, "0");
  assert.equal(later.available, "5");
  const approved = await approve(ctx, other.id, 3, {
    at: "2026-03-20T10:01:00.000Z",
    idempotencyKey: "approve-ooo-preserve-other-ok",
  });
  assert.equal(approved.status, "approved");

  const terminateGrant = await createActiveGrant(ctx, {
    id: "grant-ooo-terminate",
    policyId: "policy-ooo-terminate",
  });
  const termClaim = await openReviewed(ctx, terminateGrant.id, "3", {
    id: "claim-ooo-terminate",
    idempotencyKey: "open-ooo-terminate",
  });
  await revise(ctx, termClaim.id, 2, [line("refund", "3", { effect: "terminate" })], {
    idempotencyKey: "res-ooo-terminate",
  });
  await approve(ctx, termClaim.id, 3, { idempotencyKey: "approve-ooo-terminate" });
  await ctx.claims.confirmExecution(
    executionInput(termClaim.id, "1", "1", {
      expectedVersion: 4,
      executionId: "exec-ooo-term-1",
      occurredAt: "2026-03-20T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-ooo-term-1",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-ooo-term-1",
      },
    }),
  );
  await ctx.claims.confirmExecution(
    executionInput(termClaim.id, "1", "2", {
      expectedVersion: 5,
      executionId: "exec-ooo-term-2",
      occurredAt: "2026-03-15T10:00:00.000Z",
      recordedAt: "2026-03-15T10:05:00.000Z",
      idempotencyKey: "exec-ooo-term-2",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-ooo-term-2",
      },
    }),
  );
  const termBetween = await balance(ctx, terminateGrant.id, "2026-03-16T10:00:00.000Z");
  assert.equal(termBetween.terminated, "2");
  assert.equal(termBetween.reserved, "1");
  assert.equal(termBetween.available, "2");
  const termLater = await balance(ctx, terminateGrant.id, "2026-03-20T10:00:00.000Z");
  assert.equal(termLater.terminated, "3");
  assert.equal(termLater.reserved, "0");
  assert.equal(termLater.available, "2");
});

test("revision with future execution reserves effective pending quantity", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-rev-future",
    policyId: "policy-rev-future",
  });
  const claim = await openReviewed(ctx, grant.id, "3", {
    id: "claim-rev-future",
    idempotencyKey: "open-rev-future",
  });
  await revise(ctx, claim.id, 2, [line("repair", "3")], {
    idempotencyKey: "res-rev-future-v1",
  });
  const other = await openReviewed(ctx, grant.id, "4", {
    id: "claim-rev-future-other",
    idempotencyKey: "open-rev-future-other",
  });
  await revise(ctx, other.id, 2, [line("repair", "4")], {
    idempotencyKey: "res-rev-future-other",
  });
  await approve(ctx, claim.id, 3, { idempotencyKey: "approve-rev-future" });
  await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "1", {
      expectedVersion: 4,
      occurredAt: "2026-03-20T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-rev-future",
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "wo-rev-future",
      },
    }),
  );
  const revised = await revise(
    ctx,
    claim.id,
    5,
    [
      line("repair", "2", { lineId: "1" }),
      line("reject", "1", { lineId: "2", description: "Ajuste" }),
    ],
    { recordedAt: "2026-03-14T10:00:00.000Z", idempotencyKey: "res-rev-future-v2" },
  );
  assert.equal(revised.revision, 2);
  const reservations = await ctx.store.claims.listReservationsByGrant(GrantId.from(grant.id));
  assert.deepEqual(
    reservations
      .filter((item) => item.claimId.value === claim.id)
      .map((item) => [item.revision, item.lineId, item.quantity.toDecimal(), item.status]),
    [
      [1, "1", "3", "released"],
      [2, "1", "2", "active"],
    ],
  );
  const between = await balance(ctx, grant.id, "2026-03-15T10:00:00.000Z");
  assert.equal(between.reserved, "2");
  assert.equal(between.available, "3");
  const blocked = await rejection(
    approve(ctx, other.id, 3, {
      at: "2026-03-15T11:00:00.000Z",
      idempotencyKey: "approve-rev-future-other-over",
    }),
  );
  assert.equal(blocked.name, "ClaimInsufficientCoverageError");
  assert.match(blocked.message, /available coverage 3/);
  const later = await balance(ctx, grant.id, "2026-03-20T10:00:00.000Z");
  assert.equal(later.reserved, "1");
  assert.equal(later.available, "4");
  const approved = await approve(ctx, other.id, 3, {
    at: "2026-03-20T10:01:00.000Z",
    idempotencyKey: "approve-rev-future-other-ok",
  });
  assert.equal(approved.status, "approved");
});

test("revision resolving claim keeps pending reservation for future effective execution", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-rev-resolve-future",
    policyId: "policy-rev-resolve-future",
  });
  const claim = await openReviewed(ctx, grant.id, "3", {
    id: "claim-rev-resolve-future",
    idempotencyKey: "open-rev-resolve-future",
  });
  await revise(ctx, claim.id, 2, [line("repair", "3")], {
    idempotencyKey: "res-rev-resolve-future-v1",
  });
  const other = await openReviewed(ctx, grant.id, "5", {
    id: "claim-rev-resolve-future-other",
    idempotencyKey: "open-rev-resolve-future-other",
  });
  await revise(ctx, other.id, 2, [line("repair", "5")], {
    idempotencyKey: "res-rev-resolve-future-other",
  });
  await approve(ctx, claim.id, 3, { idempotencyKey: "approve-rev-resolve-future" });
  await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "1", {
      expectedVersion: 4,
      occurredAt: "2026-03-20T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-rev-resolve-future",
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "wo-rev-resolve-future",
      },
    }),
  );
  const revised = await revise(
    ctx,
    claim.id,
    5,
    [
      line("repair", "1", { lineId: "1" }),
      line("reject", "2", { lineId: "2", description: "Rechazo" }),
    ],
    { recordedAt: "2026-03-14T10:00:00.000Z", idempotencyKey: "res-rev-resolve-future-v2" },
  );
  assert.equal(revised.revision, 2);
  const stored = await ctx.claimQueries.getClaim(claim.id);
  assert.equal(stored.status, "resolved");
  assert.equal(stored.closedAt, "2026-03-14T10:00:00.000Z");
  const reservations = (
    await ctx.store.claims.listReservationsByGrant(GrantId.from(grant.id))
  ).filter((item) => item.claimId.value === claim.id);
  assert.deepEqual(
    reservations.map((item) => [
      item.revision,
      item.lineId,
      item.quantity.toDecimal(),
      item.status,
    ]),
    [
      [1, "1", "3", "released"],
      [2, "1", "1", "released"],
    ],
  );
  const between = await balance(ctx, grant.id, "2026-03-15T10:00:00.000Z");
  assert.equal(between.reserved, "1");
  assert.equal(between.available, "4");
  const blocked = await rejection(
    approve(ctx, other.id, 3, {
      at: "2026-03-15T11:00:00.000Z",
      idempotencyKey: "approve-rev-resolve-future-other-over",
    }),
  );
  assert.equal(blocked.name, "ClaimInsufficientCoverageError");
  assert.match(blocked.message, /available coverage 4/);
  const later = await balance(ctx, grant.id, "2026-03-20T10:00:00.000Z");
  assert.equal(later.reserved, "0");
  assert.equal(later.available, "5");
  const approved = await approve(ctx, other.id, 3, {
    at: "2026-03-20T10:01:00.000Z",
    idempotencyKey: "approve-rev-resolve-future-other-ok",
  });
  assert.equal(approved.status, "approved");
});

test("confirmExecution enforces reference contracts per line kind without side effects", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-ref-contract",
    policyId: "policy-ref-contract",
  });
  const claim = await openReviewed(ctx, grant.id, "3", {
    id: "claim-ref-contract",
    idempotencyKey: "open-ref-contract",
  });
  await revise(ctx, claim.id, 2, [
    line("repair", "1"),
    line("refund", "1", { effect: "terminate" }),
    line("other", "1", { effect: "preserve", description: "Evidencia" }),
  ]);
  await approve(ctx, claim.id, 3, { idempotencyKey: "approve-ref-contract" });
  const failures = [
    await rejection(
      ctx.claims.confirmExecution(
        executionInput(claim.id, "1", "1", {
          expectedVersion: 4,
          idempotencyKey: "ref-bad-repair",
          reference: {
            source: "billing",
            resourceType: "refund-confirmation",
            resourceId: "refund-bad-repair",
          },
        }),
      ),
    ),
    await rejection(
      ctx.claims.confirmExecution(
        executionInput(claim.id, "2", "1", {
          expectedVersion: 4,
          idempotencyKey: "ref-bad-refund",
          reference: {
            source: "workorder",
            resourceType: "work-order",
            resourceId: "wo-bad-refund",
          },
        }),
      ),
    ),
    await rejection(
      ctx.claims.confirmExecution(
        executionInput(claim.id, "3", "1", {
          expectedVersion: 4,
          idempotencyKey: "ref-bad-other",
          reference: {
            source: "workorder",
            resourceType: "work-order",
            resourceId: "wo-bad-other",
          },
        }),
      ),
    ),
  ];
  for (const failure of failures) {
    assert.equal(failure.name, "ExecutionReferenceContractError");
    assert.equal(failure.instance instanceof ExecutionError, true);
  }
  const stored = await ctx.claimQueries.getClaim(claim.id);
  assert.equal(stored.version, 4);
  assert.equal(stored.status, "approved");
  assert.deepEqual(await ctx.claimQueries.getClaimExecutions(claim.id), []);
  assert.equal(
    (await ctx.store.claims.listActiveReservationsByClaim(ClaimId.from(claim.id))).length,
    3,
  );
});

test("revision after future-executed line keeps exact reserved capacity and blocks overcommit", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-r3-001",
    policyId: "policy-r3-001",
  });
  const claim = await openReviewed(ctx, grant.id, "4", {
    id: "claim-r3-001",
    idempotencyKey: "open-r3-001",
  });
  await revise(
    ctx,
    claim.id,
    2,
    [
      line("refund", "3", { lineId: "1", effect: "terminate" }),
      line("repair", "1", { lineId: "2" }),
    ],
    { idempotencyKey: "res-r3-001-v1" },
  );
  const other = await openReviewed(ctx, grant.id, "2", {
    id: "claim-r3-001-other",
    idempotencyKey: "open-r3-001-other",
  });
  await revise(ctx, other.id, 2, [line("repair", "2")], {
    idempotencyKey: "res-r3-001-other",
  });
  await approve(ctx, claim.id, 3, { idempotencyKey: "approve-r3-001" });
  const executionSpecs = [
    {
      quantity: "1",
      occurredAt: "2026-03-13T09:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      resourceId: "refund-r3-001-past",
    },
    {
      quantity: "1",
      occurredAt: "2026-03-20T10:00:00.000Z",
      recordedAt: "2026-03-13T10:06:00.000Z",
      resourceId: "refund-r3-001-future-a",
    },
    {
      quantity: "1",
      occurredAt: "2026-03-25T10:00:00.000Z",
      recordedAt: "2026-03-13T10:07:00.000Z",
      resourceId: "refund-r3-001-future-b",
    },
  ];
  let version = 4;
  for (const [index, spec] of executionSpecs.entries()) {
    await ctx.claims.confirmExecution(
      executionInput(claim.id, "1", spec.quantity, {
        expectedVersion: version,
        occurredAt: spec.occurredAt,
        recordedAt: spec.recordedAt,
        idempotencyKey: `exec-r3-001-${index}`,
        reference: {
          source: "billing",
          resourceType: "refund-confirmation",
          resourceId: spec.resourceId,
        },
      }),
    );
    version += 1;
  }
  {
    const stored = await ctx.claimQueries.getClaim(claim.id);
    assert.equal(stored.status, "inExecution");
    assert.equal(stored.version, 7);
  }
  const revised = await revise(
    ctx,
    claim.id,
    7,
    [line("refund", "4", { lineId: "1", effect: "terminate" })],
    {
      recordedAt: "2026-03-14T10:00:00.000Z",
      idempotencyKey: "res-r3-001-v2",
    },
  );
  assert.equal(revised.revision, 2);
  const reservations = (
    await ctx.store.claims.listReservationsByGrant(GrantId.from(grant.id))
  ).filter((item) => item.claimId.value === claim.id);
  assert.deepEqual(
    reservations.map((item) => [
      item.revision,
      item.lineId,
      item.quantity.toDecimal(),
      item.executedBaseline,
      item.status,
    ]),
    [
      [1, "1", "3", "0", "consumed"],
      [1, "2", "1", "0", "released"],
      [2, "1", "1", "3", "active"],
    ],
  );

  const beforeSecond = await balance(ctx, grant.id, "2026-03-14T11:00:00.000Z");
  assert.deepEqual(beforeSecond, {
    granted: "5",
    pending: "0",
    reserved: "3",
    transferred: "0",
    terminated: "1",
    available: "1",
  });
  const justBeforeSecond = await balance(ctx, grant.id, "2026-03-20T09:59:59.999Z");
  assert.deepEqual(justBeforeSecond, {
    granted: "5",
    pending: "0",
    reserved: "3",
    transferred: "0",
    terminated: "1",
    available: "1",
  });
  const atSecond = await balance(ctx, grant.id, "2026-03-20T10:00:00.000Z");
  assert.deepEqual(atSecond, {
    granted: "5",
    pending: "0",
    reserved: "2",
    transferred: "0",
    terminated: "2",
    available: "1",
  });
  const atThird = await balance(ctx, grant.id, "2026-03-25T10:00:00.000Z");
  assert.deepEqual(atThird, {
    granted: "5",
    pending: "0",
    reserved: "1",
    transferred: "0",
    terminated: "3",
    available: "1",
  });

  const blockedAtSecond = await rejection(
    approve(ctx, other.id, 3, {
      at: "2026-03-20T11:00:00.000Z",
      idempotencyKey: "approve-r3-001-other-second",
    }),
  );
  assert.equal(blockedAtSecond.name, "ClaimInsufficientCoverageError");
  assert.match(blockedAtSecond.message, /available coverage 1/);
  const blockedAtThird = await rejection(
    approve(ctx, other.id, 3, {
      at: "2026-03-25T11:00:00.000Z",
      idempotencyKey: "approve-r3-001-other-third",
    }),
  );
  assert.equal(blockedAtThird.name, "ClaimInsufficientCoverageError");
  assert.match(blockedAtThird.message, /available coverage 1/);
});

test("revision resolving future executions pre-finalizes reservations and unblocks preserve cancelGrant", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-r3-002-preserve",
    policyId: "policy-r3-002-preserve",
  });
  const claim = await openReviewed(ctx, grant.id, "3", {
    id: "claim-r3-002-preserve",
    idempotencyKey: "open-r3-002-preserve",
  });
  await revise(ctx, claim.id, 2, [line("repair", "3")], {
    idempotencyKey: "res-r3-002-preserve-v1",
  });
  await approve(ctx, claim.id, 3, { idempotencyKey: "approve-r3-002-preserve" });
  await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "1", {
      expectedVersion: 4,
      occurredAt: "2026-03-20T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-r3-002-preserve",
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "wo-r3-002-preserve",
      },
    }),
  );
  const revised = await ctx.claims.reviseResolution({
    claimId: claim.id,
    expectedVersion: 5,
    actorId: "actor-resolution",
    reason: "Cierre con ejecucion futura",
    lines: [
      line("repair", "1", { lineId: "1" }),
      line("reject", "2", { lineId: "2", description: "Resto rechazado" }),
    ],
    recordedAt: "2026-03-14T10:00:00.000Z",
    idempotencyKey: "res-r3-002-preserve-v2",
  });
  assert.equal(revised.revision, 2);
  const stored = await ctx.claimQueries.getClaim(claim.id);
  assert.equal(stored.status, "resolved");
  assert.equal(stored.closedAt, "2026-03-14T10:00:00.000Z");
  const reservations = (
    await ctx.store.claims.listReservationsByGrant(GrantId.from(grant.id))
  ).filter((item) => item.claimId.value === claim.id);
  assert.deepEqual(
    reservations.map((item) => [
      item.revision,
      item.lineId,
      item.quantity.toDecimal(),
      item.status,
      item.releasedAt?.toISOString() ?? null,
      item.releasedActorId ?? null,
      item.releaseReason ?? null,
    ]),
    [
      [
        1,
        "1",
        "3",
        "released",
        "2026-03-14T10:00:00.000Z",
        "actor-resolution",
        "Cierre con ejecucion futura",
      ],
      [
        2,
        "1",
        "1",
        "released",
        "2026-03-20T10:00:00.000Z",
        "actor-resolution",
        "Cierre con ejecucion futura",
      ],
    ],
  );
  assert.deepEqual(
    await ctx.store.claims.listActiveReservationsByClaim(ClaimId.from(claim.id)),
    [],
  );
  const beforeEffective = await balance(ctx, grant.id, "2026-03-15T10:00:00.000Z");
  assert.deepEqual(beforeEffective, {
    granted: "5",
    pending: "0",
    reserved: "1",
    transferred: "0",
    terminated: "0",
    available: "4",
  });
  const blockedCancel = await rejection(
    ctx.grants.cancelGrant({
      grantId: grant.id,
      actorId: "actor-cancel",
      reason: "Anular antes de efectividad",
      recordedAt: "2026-03-15T10:00:00.000Z",
      idempotencyKey: "cancel-r3-002-preserve-before",
    }),
  );
  assert.equal(blockedCancel.name, "GrantCancellationBlockedByReservationsError");
  const atEffective = await balance(ctx, grant.id, "2026-03-20T10:00:00.000Z");
  assert.deepEqual(atEffective, {
    granted: "5",
    pending: "0",
    reserved: "0",
    transferred: "0",
    terminated: "0",
    available: "5",
  });
  const cancelled = await ctx.grants.cancelGrant({
    grantId: grant.id,
    actorId: "actor-cancel",
    reason: "Anular tras efectividad",
    recordedAt: "2026-03-20T10:00:00.000Z",
    idempotencyKey: "cancel-r3-002-preserve-after",
  });
  assert.equal(cancelled.status, "cancelled");

  const terminateGrant = await createActiveGrant(ctx, {
    id: "grant-r3-002-terminate",
    policyId: "policy-r3-002-terminate",
  });
  const terminateClaim = await openReviewed(ctx, terminateGrant.id, "3", {
    id: "claim-r3-002-terminate",
    idempotencyKey: "open-r3-002-terminate",
  });
  await revise(ctx, terminateClaim.id, 2, [line("refund", "3", { effect: "terminate" })], {
    idempotencyKey: "res-r3-002-terminate-v1",
  });
  await approve(ctx, terminateClaim.id, 3, {
    idempotencyKey: "approve-r3-002-terminate",
  });
  await ctx.claims.confirmExecution(
    executionInput(terminateClaim.id, "1", "1", {
      expectedVersion: 4,
      occurredAt: "2026-03-20T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-r3-002-terminate",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-r3-002-terminate",
      },
    }),
  );
  await ctx.claims.reviseResolution({
    claimId: terminateClaim.id,
    expectedVersion: 5,
    actorId: "actor-resolution",
    reason: "Cierre terminando cobertura",
    lines: [
      line("refund", "1", { lineId: "1", effect: "terminate" }),
      line("reject", "2", { lineId: "2", description: "Resto rechazado" }),
    ],
    recordedAt: "2026-03-14T10:00:00.000Z",
    idempotencyKey: "res-r3-002-terminate-v2",
  });
  const terminateReservations = (
    await ctx.store.claims.listReservationsByGrant(GrantId.from(terminateGrant.id))
  ).filter((item) => item.claimId.value === terminateClaim.id);
  assert.deepEqual(
    terminateReservations.map((item) => [
      item.revision,
      item.lineId,
      item.status,
      item.releasedAt?.toISOString() ?? null,
    ]),
    [
      [1, "1", "released", "2026-03-14T10:00:00.000Z"],
      [2, "1", "consumed", "2026-03-20T10:00:00.000Z"],
    ],
  );
  const terminateBefore = await balance(ctx, terminateGrant.id, "2026-03-15T10:00:00.000Z");
  assert.deepEqual(terminateBefore, {
    granted: "5",
    pending: "0",
    reserved: "1",
    transferred: "0",
    terminated: "0",
    available: "4",
  });
  const terminateAt = await balance(ctx, terminateGrant.id, "2026-03-20T10:00:00.000Z");
  assert.deepEqual(terminateAt, {
    granted: "5",
    pending: "0",
    reserved: "0",
    transferred: "0",
    terminated: "1",
    available: "4",
  });
  const blockedTerminateCancel = await rejection(
    ctx.grants.cancelGrant({
      grantId: terminateGrant.id,
      actorId: "actor-cancel",
      reason: "Anular con terminacion",
      recordedAt: "2026-03-20T10:00:00.000Z",
      idempotencyKey: "cancel-r3-002-terminate-after",
    }),
  );
  assert.equal(blockedTerminateCancel.name, "GrantCancellationBlockedByExecutionsError");
});
