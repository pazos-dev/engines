import test from "node:test";
import assert from "node:assert/strict";
import {
  ClaimApplicationError,
  ClaimCommands,
  ClaimError,
  ClaimId,
  ClaimQueries,
  CompanyScope,
  GrantCommands,
  GrantId,
  GrantQueries,
  IdempotencyError,
  InMemoryWarrantyPolicyStore,
  PolicyCommands,
  ResolutionError,
  CounterpartyId,
  Quantity,
  WarrantyClaim,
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

function setup(companyId = "company-a", claimClock = fixedClock()) {
  const scope = new CompanyScope(companyId, "scope-actor");
  const store = new InMemoryWarrantyPolicyStore(scope);
  const policies = new PolicyCommands(store, { idGenerator: createIds("policy") });
  const grants = new GrantCommands(store, {
    idGenerator: createIds("grant"),
    clock: fixedClock("2026-01-01T00:00:00.000Z"),
  });
  const claims = new ClaimCommands(store, {
    idGenerator: createIds("claim"),
    clock: claimClock,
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
    counterpartyId = "counterparty-1",
    startsAt = "2026-03-01T00:00:00.000Z",
  } = {},
) {
  await ctx.policies.createPolicy(policyInput({ id: policyId }));
  await ctx.policies.createPolicySnapshot({ policyId, tracking });
  return ctx.grants.registerManualGrant({
    id,
    direction: "issued",
    subject,
    counterpartyId,
    snapshot: { source: "policy", policyId, policyVersion: 1, tracking },
    actorId: "actor-grant",
    reason: "Alta manual",
    idempotencyKey: `manual-${id}`,
    recordedAt: "2026-01-01T00:00:00.000Z",
    startsAt,
  });
}

function openInput(grantId, overrides = {}) {
  return {
    grantId,
    counterpartyId: "counterparty-1",
    quantity: "2.50",
    description: "Falla de motor",
    actorId: "actor-open",
    openedAt: "2026-03-10T10:00:00.000Z",
    idempotencyKey: "claim-open-1",
    ...overrides,
  };
}

function line(kind, quantity, overrides = {}) {
  return { kind, quantity, ...overrides };
}

function reviseInput(claimId, expectedVersion, lines, overrides = {}) {
  return {
    claimId,
    expectedVersion,
    actorId: "actor-resolution",
    reason: "Decision de resolucion",
    lines,
    recordedAt: "2026-03-11T10:00:00.000Z",
    idempotencyKey: "resolution-1",
    ...overrides,
  };
}

async function openReviewed(ctx, grantId, quantity, overrides = {}) {
  const opened = await ctx.claims.openClaim(
    openInput(grantId, {
      quantity,
      idempotencyKey: `open-${overrides.id ?? "claim"}`,
      ...overrides,
    }),
  );
  const reviewed = await ctx.claims.startClaimReview({
    claimId: opened.id,
    expectedVersion: 1,
    actorId: "actor-review",
    at: "2026-03-11T09:00:00.000Z",
    idempotencyKey: `review-${opened.id}`,
  });
  return reviewed;
}

function rejection(promise) {
  return promise.then(
    () => ({ name: "resolved", message: "" }),
    (error) => ({
      name: error instanceof Error ? error.name : "unknown",
      message: error instanceof Error ? error.message : String(error),
    }),
  );
}

test("reviseResolution validates lines, sums, unit subjects and versions without reserving on open", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const claim = await ctx.claims.openClaim(openInput(grant.id));
  const input = reviseInput(claim.id, 1, [
    line("repair", "1.50"),
    line("reject", "1", { description: "Sin cobertura" }),
  ]);
  const revision = await ctx.claims.reviseResolution(input);
  assert.deepEqual(revision, {
    claimId: claim.id,
    revision: 1,
    lines: [
      {
        lineId: "1",
        kind: "repair",
        quantity: "1.50",
        effect: "preserve",
      },
      {
        lineId: "2",
        kind: "reject",
        quantity: "1",
        effect: "preserve",
        description: "Sin cobertura",
      },
    ],
    effectiveQuantity: "1.50",
    reservedQuantity: "1.50",
    allRejected: false,
    actorId: "actor-resolution",
    reason: "Decision de resolucion",
    recordedAt: "2026-03-11T10:00:00.000Z",
  });
  assert.equal(Object.getPrototypeOf(revision), Object.prototype);
  assert.equal("companyId" in revision, false);
  assert.deepEqual(await ctx.claims.reviseResolution(input), revision);

  const stored = await ctx.claimQueries.getClaim(claim.id);
  assert.equal(stored.status, "open");
  assert.equal(stored.version, 2);
  assert.equal(stored.history.length, 0);
  assert.equal(stored.currentResolutionRevision, 1);
  assert.deepEqual(await ctx.claimQueries.getResolution(claim.id), revision);
  assert.deepEqual(await ctx.claimQueries.listResolutionRevisions(claim.id), [revision]);
  assert.equal(await ctx.claimQueries.getResolution("missing"), null);
  assert.deepEqual(await ctx.claimQueries.listResolutionRevisions("missing"), []);

  const second = await ctx.claims.reviseResolution(
    reviseInput(claim.id, 2, [line("reject", "2.50", { description: "Rechazo total" })], {
      recordedAt: "2026-03-11T11:00:00.000Z",
      idempotencyKey: "resolution-2",
    }),
  );
  assert.equal(second.revision, 2);
  assert.equal(second.allRejected, true);
  assert.equal(second.effectiveQuantity, "0");
  assert.equal(second.reservedQuantity, "0");
  assert.equal((await ctx.claimQueries.getClaim(claim.id)).version, 3);
  assert.equal((await ctx.claimQueries.getClaim(claim.id)).currentResolutionRevision, 2);
  assert.deepEqual(
    (await ctx.claimQueries.listResolutionRevisions(claim.id)).map((item) => item.revision),
    [1, 2],
  );
  assert.deepEqual(
    (await ctx.claimQueries.listResolutionRevisions(claim.id))[0].lines[0].kind,
    "repair",
  );

  const sumError = await rejection(
    ctx.claims.reviseResolution(
      reviseInput(claim.id, 3, [line("repair", "1")], { idempotencyKey: "resolution-bad-sum" }),
    ),
  );
  assert.equal(sumError.name, "ResolutionQuantitySumMismatchError");
  assert.equal((await ctx.claimQueries.getClaim(claim.id)).version, 3);

  const dupError = await rejection(
    ctx.claims.reviseResolution(
      reviseInput(
        claim.id,
        3,
        [line("repair", "1.25", { lineId: "dup" }), line("repair", "1.25", { lineId: "dup" })],
        { idempotencyKey: "resolution-dup" },
      ),
    ),
  );
  assert.equal(dupError.name, "DuplicateResolutionLineIdError");
  assert.equal((await ctx.claimQueries.getClaim(claim.id)).version, 3);

  const rejectedKey = await rejection(
    ctx.claims.reviseResolution(
      reviseInput(claim.id, 3, [line("repair", "1")], { idempotencyKey: "resolution-bad-sum" }),
    ),
  );
  assert.equal(rejectedKey.name, "ResolutionQuantitySumMismatchError");
  const retried = await ctx.claims.reviseResolution(
    reviseInput(claim.id, 3, [line("repair", "2.50")], {
      idempotencyKey: "resolution-bad-sum",
      recordedAt: "2026-03-11T12:00:00.000Z",
    }),
  );
  assert.equal(retried.revision, 3);

  const coverage = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-12T00:00:00.000Z",
  });
  assert.equal(coverage.balance.reserved, "0");
  assert.equal(coverage.balance.available, "5");

  const unitGrant = await createActiveGrant(ctx, {
    id: "grant-unit",
    policyId: "policy-unit",
    tracking: "unit",
    subject: unitSubject("unit-unit"),
  });
  const unitClaim = await ctx.claims.openClaim(
    openInput(unitGrant.id, {
      quantity: "1",
      idempotencyKey: "open-unit",
      id: "claim-unit",
    }),
  );
  const unitError = await rejection(
    ctx.claims.reviseResolution(
      reviseInput(
        unitClaim.id,
        1,
        [line("repair", "0.4"), line("reject", "0.6", { description: "Parte" })],
        { idempotencyKey: "resolution-unit-bad" },
      ),
    ),
  );
  assert.equal(unitError.name, "ResolutionUnitSubjectLineError");
  const unitRevision = await ctx.claims.reviseResolution(
    reviseInput(unitClaim.id, 1, [line("repair", "1")], {
      idempotencyKey: "resolution-unit-ok",
    }),
  );
  assert.equal(unitRevision.revision, 1);

  // Revisar una resolucion no toca el historial de transiciones ni el estado.
  const reviewed = await ctx.claims.startClaimReview({
    claimId: claim.id,
    expectedVersion: 4,
    actorId: "actor-review",
    idempotencyKey: "review-after-resolution",
  });
  assert.equal(reviewed.status, "inReview");
  assert.equal(reviewed.version, 5);
  assert.equal(reviewed.history.length, 1);
  assert.equal(reviewed.currentResolutionRevision, 3);
});

test("approveClaim requires an effective resolution and reserves only non-reject lines", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const claim = await openReviewed(ctx, grant.id, "3", { id: "claim-approve" });
  assert.equal(claim.status, "inReview");

  const missing = await rejection(
    ctx.claims.approveClaim({
      claimId: claim.id,
      expectedVersion: 2,
      actorId: "actor-approve",
      idempotencyKey: "approve-without-resolution",
    }),
  );
  assert.equal(missing.name, "ClaimResolutionRequiredError");
  assert.equal((await ctx.claimQueries.getClaim(claim.id)).status, "inReview");

  const allReject = await ctx.claims.reviseResolution(
    reviseInput(claim.id, 2, [line("reject", "3", { description: "Sin cobertura" })], {
      idempotencyKey: "resolution-reject",
    }),
  );
  assert.equal(allReject.revision, 1);
  const noEffective = await rejection(
    ctx.claims.approveClaim({
      claimId: claim.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      idempotencyKey: "approve-all-rejected",
    }),
  );
  assert.equal(noEffective.name, "ClaimEffectiveLineRequiredError");
  assert.equal((await ctx.claimQueries.getClaim(claim.id)).status, "inReview");
  assert.equal((await ctx.claimQueries.getClaim(claim.id)).version, 3);

  // Mezcla: repair + replacement reservan; reject decide sin efecto.
  const mixed = await ctx.claims.reviseResolution(
    reviseInput(
      claim.id,
      3,
      [
        line("repair", "1"),
        line("replacement", "1"),
        line("reject", "1", { description: "Sin cobertura" }),
      ],
      {
        recordedAt: "2026-03-11T12:00:00.000Z",
        idempotencyKey: "resolution-mixed",
      },
    ),
  );
  assert.equal(mixed.revision, 2);
  assert.equal(mixed.effectiveQuantity, "2");
  assert.equal(mixed.reservedQuantity, "2");

  const approved = await ctx.claims.approveClaim({
    claimId: claim.id,
    expectedVersion: 4,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-mixed",
  });
  assert.equal(approved.status, "approved");
  assert.equal(approved.version, 5);
  assert.equal(approved.history.length, 2);
  assert.equal(approved.history[1].previousStatus, "inReview");
  assert.equal(approved.history[1].newStatus, "approved");
  assert.equal(approved.currentResolutionRevision, 2);

  const before = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-12T09:59:59.999Z",
  });
  assert.deepEqual(before.balance, {
    granted: "5",
    pending: "0",
    reserved: "0",
    transferred: "0",
    terminated: "0",
    available: "5",
  });
  const after = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-12T10:00:00.000Z",
  });
  assert.deepEqual(after.balance, {
    granted: "5",
    pending: "0",
    reserved: "2",
    transferred: "0",
    terminated: "0",
    available: "3",
  });
  const activeReservations = await ctx.store.claims.listActiveReservationsByClaim(
    ClaimId.from(claim.id),
  );
  assert.equal(activeReservations.length, 2);
  assert.deepEqual(
    activeReservations.map((reservation) => [
      reservation.lineId,
      reservation.quantity.toDecimal(),
      reservation.status,
    ]),
    [
      ["1", "1", "active"],
      ["2", "1", "active"],
    ],
  );
});

test("rejectClaim requires an all-reject current resolution and never reserves coverage", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const claim = await openReviewed(ctx, grant.id, "2", { id: "claim-reject" });

  const missing = await rejection(
    ctx.claims.rejectClaim({
      claimId: claim.id,
      expectedVersion: 2,
      actorId: "actor-reject",
      idempotencyKey: "reject-without-resolution",
    }),
  );
  assert.equal(missing.name, "ClaimResolutionRequiredError");

  await ctx.claims.reviseResolution(
    reviseInput(claim.id, 2, [line("repair", "1"), line("reject", "1", { description: "Parte" })], {
      idempotencyKey: "resolution-partial-reject",
    }),
  );
  const notAllReject = await rejection(
    ctx.claims.rejectClaim({
      claimId: claim.id,
      expectedVersion: 3,
      actorId: "actor-reject",
      idempotencyKey: "reject-non-all",
    }),
  );
  assert.equal(notAllReject.name, "ClaimResolutionAllRejectRequiredError");

  const allReject = await ctx.claims.reviseResolution(
    reviseInput(claim.id, 3, [line("reject", "2", { description: "Sin cobertura" })], {
      recordedAt: "2026-03-11T12:00:00.000Z",
      idempotencyKey: "resolution-all-reject",
    }),
  );
  assert.equal(allReject.allRejected, true);
  const rejected = await ctx.claims.rejectClaim({
    claimId: claim.id,
    expectedVersion: 4,
    actorId: "actor-reject",
    reason: "Fuera de cobertura",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "reject-all",
  });
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.version, 5);
  assert.equal(rejected.closedAt, "2026-03-12T10:00:00.000Z");
  assert.equal(rejected.currentResolutionRevision, 2);
  const coverage = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-12T10:00:00.000Z",
  });
  assert.equal(coverage.balance.reserved, "0");
  assert.equal(coverage.balance.available, "5");
  assert.deepEqual(
    await ctx.store.claims.listActiveReservationsByClaim(ClaimId.from(claim.id)),
    [],
  );
});

test("reviseResolution on approved claims releases old reservations and reserves new effective lines", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const claim = await openReviewed(ctx, grant.id, "3", { id: "claim-approved" });
  await ctx.claims.reviseResolution(
    reviseInput(
      claim.id,
      2,
      [line("repair", "1"), line("reject", "2", { description: "Sin cobertura" })],
      { recordedAt: "2026-03-11T10:00:00.000Z", idempotencyKey: "resolution-v1" },
    ),
  );
  const approved = await ctx.claims.approveClaim({
    claimId: claim.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-v1",
  });
  assert.equal(approved.version, 4);
  assert.equal(
    (
      await ctx.grantQueries.getCoverage({
        grantId: grant.id,
        at: "2026-03-12T12:00:00.000Z",
      })
    ).balance.reserved,
    "1",
  );

  const revised = await ctx.claims.reviseResolution(
    reviseInput(
      claim.id,
      4,
      [
        line("repair", "1"),
        line("replacement", "1"),
        line("reject", "1", { description: "Sin cobertura" }),
      ],
      {
        recordedAt: "2026-03-13T10:00:00.000Z",
        idempotencyKey: "resolution-v2",
        reason: "Ajuste de linea",
      },
    ),
  );
  assert.equal(revised.revision, 2);
  const stored = await ctx.claimQueries.getClaim(claim.id);
  assert.equal(stored.status, "approved");
  assert.equal(stored.version, 5);
  assert.equal(stored.history.length, 2);
  assert.equal(stored.currentResolutionRevision, 2);

  const historicalAtApproval = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-12T12:00:00.000Z",
  });
  assert.equal(historicalAtApproval.balance.reserved, "1");
  assert.equal(historicalAtApproval.balance.available, "4");
  const atRevision = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-13T10:00:00.000Z",
  });
  assert.equal(atRevision.balance.reserved, "2");
  assert.equal(atRevision.balance.available, "3");

  const reservations = await ctx.store.claims.listReservationsByGrant(GrantId.from(grant.id));
  assert.equal(reservations.length, 3);
  const released = reservations.filter((item) => item.status === "released");
  assert.equal(released.length, 1);
  assert.equal(released[0].revision, 1);
  assert.equal(released[0].releasedAt.toISOString(), "2026-03-13T10:00:00.000Z");
  assert.equal(released[0].releasedActorId, "actor-resolution");
  assert.equal(released[0].releaseReason, "Ajuste de linea");

  const allReject = await rejection(
    ctx.claims.reviseResolution(
      reviseInput(claim.id, 5, [line("reject", "3", { description: "No" })], {
        recordedAt: "2026-03-14T10:00:00.000Z",
        idempotencyKey: "resolution-v3-all-reject",
      }),
    ),
  );
  assert.equal(allReject.name, "ClaimEffectiveLineRequiredError");
  assert.equal((await ctx.claimQueries.getClaim(claim.id)).version, 5);
  assert.equal((await ctx.claimQueries.getClaim(claim.id)).currentResolutionRevision, 2);

  const cancelled = await ctx.claims.cancelClaim({
    claimId: claim.id,
    expectedVersion: 5,
    actorId: "actor-cancel",
    reason: "Desistimiento",
    at: "2026-03-15T10:00:00.000Z",
    idempotencyKey: "cancel-approved",
  });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.version, 6);
  assert.deepEqual(
    await ctx.store.claims.listActiveReservationsByClaim(ClaimId.from(claim.id)),
    [],
  );
  const releasedAfterCancel = (
    await ctx.store.claims.listReservationsByGrant(GrantId.from(grant.id))
  ).filter((item) => item.status === "released");
  assert.equal(releasedAfterCancel.length, 3);
  assert.equal(
    releasedAfterCancel.filter((item) => item.releaseReason === "Desistimiento").length,
    2,
  );
  const afterCancel = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-15T10:01:00.000Z",
  });
  assert.equal(afterCancel.balance.reserved, "0");
  assert.equal(afterCancel.balance.available, "5");

  const terminalRevision = await rejection(
    ctx.claims.reviseResolution(
      reviseInput(claim.id, 6, [line("repair", "3")], { idempotencyKey: "resolution-cancelled" }),
    ),
  );
  assert.equal(terminalRevision.name, "ClaimResolutionNotAllowedError");
});

test("approved reservations never exceed grant entitlement across claims", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const first = await openReviewed(ctx, grant.id, "3", {
    id: "claim-first",
    idempotencyKey: "open-first",
  });
  await ctx.claims.reviseResolution(
    reviseInput(first.id, 2, [line("repair", "3")], { idempotencyKey: "res-first" }),
  );
  const second = await openReviewed(ctx, grant.id, "3", {
    id: "claim-second",
    idempotencyKey: "open-second",
  });
  await ctx.claims.reviseResolution(
    reviseInput(second.id, 2, [line("repair", "3")], { idempotencyKey: "res-second" }),
  );
  const third = await openReviewed(ctx, grant.id, "2", {
    id: "claim-third",
    idempotencyKey: "open-third",
  });
  await ctx.claims.reviseResolution(
    reviseInput(third.id, 2, [line("repair", "2")], { idempotencyKey: "res-third" }),
  );
  const fourth = await openReviewed(ctx, grant.id, "1", {
    id: "claim-fourth",
    idempotencyKey: "open-fourth",
  });
  await ctx.claims.reviseResolution(
    reviseInput(fourth.id, 2, [line("repair", "1")], { idempotencyKey: "res-fourth" }),
  );

  await ctx.claims.approveClaim({
    claimId: first.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-first",
  });
  const insufficient = await rejection(
    ctx.claims.approveClaim({
      claimId: second.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-12T11:00:00.000Z",
      idempotencyKey: "approve-second",
    }),
  );
  assert.equal(insufficient.name, "ClaimInsufficientCoverageError");
  assert.equal(
    insufficient.message,
    `claim quantity 3 exceeds available coverage 2 for grant ${grant.id}`,
  );
  assert.equal((await ctx.claimQueries.getClaim(second.id)).status, "inReview");
  assert.equal((await ctx.claimQueries.getClaim(second.id)).version, 3);

  await ctx.claims.approveClaim({
    claimId: third.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T12:00:00.000Z",
    idempotencyKey: "approve-third",
  });
  const full = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-12T12:00:00.000Z",
  });
  assert.equal(full.balance.reserved, "5");
  assert.equal(full.balance.available, "0");

  const zeroAvailable = await rejection(
    ctx.claims.approveClaim({
      claimId: fourth.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-12T13:00:00.000Z",
      idempotencyKey: "approve-fourth",
    }),
  );
  assert.equal(zeroAvailable.name, "ClaimInsufficientCoverageError");
  assert.match(zeroAvailable.message, /available coverage 0/);
});

test("approved revision exceeding remaining entitlement rolls back revision and reservations", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const first = await openReviewed(ctx, grant.id, "3", {
    id: "claim-a",
    idempotencyKey: "open-a",
  });
  await ctx.claims.reviseResolution(
    reviseInput(
      first.id,
      2,
      [line("repair", "1"), line("reject", "2", { description: "Sin cobertura" })],
      { idempotencyKey: "res-a-v1" },
    ),
  );
  await ctx.claims.approveClaim({
    claimId: first.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-a",
  });
  const second = await openReviewed(ctx, grant.id, "4", {
    id: "claim-b",
    idempotencyKey: "open-b",
  });
  await ctx.claims.reviseResolution(
    reviseInput(second.id, 2, [line("repair", "4")], { idempotencyKey: "res-b" }),
  );
  await ctx.claims.approveClaim({
    claimId: second.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T11:00:00.000Z",
    idempotencyKey: "approve-b",
  });

  const failed = await rejection(
    ctx.claims.reviseResolution(
      reviseInput(first.id, 4, [line("repair", "3")], {
        recordedAt: "2026-03-13T10:00:00.000Z",
        idempotencyKey: "res-a-v2",
      }),
    ),
  );
  assert.equal(failed.name, "ClaimInsufficientCoverageError");
  assert.equal(
    failed.message,
    `claim quantity 3 exceeds available coverage 1 for grant ${grant.id}`,
  );
  const stored = await ctx.claimQueries.getClaim(first.id);
  assert.equal(stored.version, 4);
  assert.equal(stored.currentResolutionRevision, 1);
  assert.deepEqual(
    (await ctx.claimQueries.listResolutionRevisions(first.id)).map((item) => item.revision),
    [1],
  );
  const active = await ctx.store.claims.listActiveReservationsByClaim(ClaimId.from(first.id));
  assert.equal(active.length, 1);
  assert.equal(active[0].revision, 1);
  const coverage = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-13T10:00:00.000Z",
  });
  assert.equal(coverage.balance.reserved, "5");
  assert.equal(coverage.balance.available, "0");
});

test("late authorized claims anchor historical invoiced coverage at openedAt", async () => {
  const ctx = setup();
  await ctx.policies.createPolicy(
    policyInput({
      id: "policy-invoice",
      startsOn: "invoice",
      term: { length: 1, unit: "month" },
    }),
  );
  await ctx.policies.createPolicySnapshot({ policyId: "policy-invoice", tracking: "quantity" });
  const grant = await ctx.grants.registerGrant({
    id: "grant-history",
    direction: "issued",
    subject: quantitySubject("10"),
    counterpartyId: "counterparty-1",
    snapshot: {
      source: "policy",
      policyId: "policy-invoice",
      policyVersion: 1,
      tracking: "quantity",
    },
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "fact-history",
      sourceDocumentId: "doc-fact-history",
      sourceLineId: "line-fact-history",
    },
    recordedAt: "2026-01-01T00:00:00.000Z",
  });
  for (const slice of [
    {
      factId: "slice-4",
      quantity: "4",
      occurredAt: "2026-04-05T00:00:00.000Z",
      recordedAt: "2026-04-05T01:00:00.000Z",
    },
    {
      factId: "slice-6",
      quantity: "6",
      occurredAt: "2026-04-06T00:00:00.000Z",
      recordedAt: "2026-04-06T01:00:00.000Z",
    },
  ]) {
    await ctx.grants.activateFromInvoiceFact({
      grantId: grant.id,
      factId: slice.factId,
      sourceDocumentId: `doc-${slice.factId}`,
      sourceLineId: `line-${slice.factId}`,
      occurredAt: slice.occurredAt,
      slice: { kind: "quantity", sellableId: "sellable-1", quantity: slice.quantity },
      idempotencyKey: `activate-${slice.factId}`,
      recordedAt: slice.recordedAt,
    });
  }
  const openedAt = "2026-05-10T10:00:00.000Z";
  const authorization = {
    reference: "host-late-auth",
    reason: "Apertura tardia autorizada",
    evidenceDocumentId: "doc-claim-1",
  };
  const opened = await ctx.claims.openClaim(
    openInput(grant.id, {
      id: "claim-late",
      quantity: "10",
      openedAt,
      evidence: [
        {
          documentId: "doc-claim-1",
          kind: "purchase-proof",
          addedAt: "2026-05-10T09:00:00.000Z",
          actorId: "actor-open",
        },
      ],
      externalAuthorization: authorization,
      idempotencyKey: "open-late",
    }),
  );
  const reviewed = await ctx.claims.startClaimReview({
    claimId: opened.id,
    expectedVersion: 1,
    actorId: "actor-review",
    idempotencyKey: "review-late",
  });
  await ctx.claims.reviseResolution(
    reviseInput(reviewed.id, 2, [line("repair", "10")], { idempotencyKey: "res-late" }),
  );
  const approved = await ctx.claims.approveClaim({
    claimId: opened.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-05-11T10:00:00.000Z",
    idempotencyKey: "approve-late",
  });
  assert.equal(approved.status, "approved");
  const coverage = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-05-11T10:00:00.000Z",
  });
  assert.equal(coverage.status, "expired");
  assert.deepEqual(coverage.balance, {
    granted: "10",
    pending: "0",
    reserved: "10",
    transferred: "0",
    terminated: "0",
    available: "0",
  });
  const revised = await ctx.claims.reviseResolution(
    reviseInput(
      opened.id,
      4,
      [line("repair", "4"), line("reject", "6", { description: "Sin cobertura" })],
      { recordedAt: "2026-05-12T10:00:00.000Z", idempotencyKey: "res-late-v2" },
    ),
  );
  assert.equal(revised.revision, 2);
  const after = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-05-12T10:00:00.000Z",
  });
  assert.equal(after.balance.reserved, "4");
  assert.equal(after.balance.available, "0");
});

test("coverage balance exposes reserved with pending invoice coverage and historical intervals", async () => {
  const ctx = setup();
  await ctx.policies.createPolicy(
    policyInput({
      id: "policy-pending",
      startsOn: "invoice",
      term: { length: 1, unit: "month" },
    }),
  );
  await ctx.policies.createPolicySnapshot({ policyId: "policy-pending", tracking: "quantity" });
  const grant = await ctx.grants.registerGrant({
    id: "grant-pending-invoice",
    direction: "issued",
    subject: quantitySubject("10"),
    counterpartyId: "counterparty-1",
    snapshot: {
      source: "policy",
      policyId: "policy-pending",
      policyVersion: 1,
      tracking: "quantity",
    },
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "fact-pending",
      sourceDocumentId: "doc-fact-pending",
      sourceLineId: "line-fact-pending",
    },
    recordedAt: "2026-01-01T00:00:00.000Z",
  });
  await ctx.grants.activateFromInvoiceFact({
    grantId: grant.id,
    factId: "invoice-slice-4",
    sourceDocumentId: "doc-invoice-4",
    sourceLineId: "line-invoice-4",
    occurredAt: "2026-03-01T00:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "4" },
    idempotencyKey: "activate-invoice-4",
    recordedAt: "2026-03-01T01:00:00.000Z",
  });
  const claim = await openReviewed(ctx, grant.id, "3", {
    id: "claim-pending",
    idempotencyKey: "open-pending",
    openedAt: "2026-03-10T10:00:00.000Z",
  });
  await ctx.claims.reviseResolution(
    reviseInput(claim.id, 2, [line("repair", "3")], { idempotencyKey: "res-pending" }),
  );
  await ctx.claims.approveClaim({
    claimId: claim.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-10T12:00:00.000Z",
    idempotencyKey: "approve-pending",
  });
  const before = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-10T11:00:00.000Z",
  });
  assert.deepEqual(before.balance, {
    granted: "10",
    pending: "6",
    reserved: "0",
    transferred: "0",
    terminated: "0",
    available: "4",
  });
  const after = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-10T12:00:00.000Z",
  });
  assert.deepEqual(after.balance, {
    granted: "10",
    pending: "6",
    reserved: "3",
    transferred: "0",
    terminated: "0",
    available: "1",
  });
  await ctx.claims.cancelClaim({
    claimId: claim.id,
    expectedVersion: 4,
    actorId: "actor-cancel",
    reason: "Desistimiento",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "cancel-pending",
  });
  const historical = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-10T12:00:00.000Z",
  });
  assert.equal(historical.balance.reserved, "3");
  assert.equal(historical.balance.available, "1");
  const atRelease = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-12T10:00:00.000Z",
  });
  assert.equal(atRelease.balance.reserved, "0");
  assert.equal(atRelease.balance.available, "4");
});

test("resolution commands preserve idempotency, conflicts and unit of work rollback", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const claim = await ctx.claims.openClaim(openInput(grant.id, { id: "claim-idem" }));
  const input = reviseInput(claim.id, 1, [line("repair", "2.50")], {
    idempotencyKey: "resolution-idem",
  });
  const first = await ctx.claims.reviseResolution(input);
  assert.deepEqual(await ctx.claims.reviseResolution(input), first);
  const conflict = await rejection(
    ctx.claims.reviseResolution({
      ...input,
      reason: "Otra",
    }),
  );
  assert.equal(conflict.name, "IdempotencyKeyConflictError");
  const stale = await rejection(
    ctx.claims.reviseResolution(
      reviseInput(claim.id, 1, [line("repair", "2.50")], { idempotencyKey: "resolution-stale" }),
    ),
  );
  assert.equal(stale.name, "ClaimVersionConflictError");

  let forced;
  await assert.rejects(
    ctx.store.run(ctx.scope, async () => {
      forced = await ctx.claims.reviseResolution(
        reviseInput(claim.id, 2, [line("reject", "2.50", { description: "No" })], {
          idempotencyKey: "resolution-rollback",
          recordedAt: "2026-03-12T10:00:00.000Z",
        }),
      );
      throw new Error("force resolution rollback");
    }),
    /force resolution rollback/,
  );
  assert.equal(forced.revision, 2);
  const stored = await ctx.claimQueries.getClaim(claim.id);
  assert.equal(stored.version, 2);
  assert.equal(stored.currentResolutionRevision, 1);
  assert.deepEqual(
    (await ctx.claimQueries.listResolutionRevisions(claim.id)).map((item) => item.revision),
    [1],
  );
  const retried = await ctx.claims.reviseResolution(
    reviseInput(claim.id, 2, [line("reject", "2.50", { description: "No" })], {
      idempotencyKey: "resolution-rollback",
      recordedAt: "2026-03-12T10:00:00.000Z",
    }),
  );
  assert.equal(retried.revision, 2);

  const invalidInput = await rejection(
    ctx.claims.reviseResolution({
      ...reviseInput(claim.id, 3, [line("repair", "2.50")], { idempotencyKey: " " }),
    }),
  );
  assert.equal(invalidInput.name, "InvalidClaimCommandError");
  const invalidLine = await rejection(
    ctx.claims.reviseResolution(
      reviseInput(claim.id, 3, [{ kind: "repair", quantity: "2.50", lineId: " " }], {
        idempotencyKey: "resolution-invalid-line",
      }),
    ),
  );
  assert.equal(invalidLine.name, "InvalidResolutionLineIdError");

  const emptyLines = await rejection(
    ctx.claims.reviseResolution(
      reviseInput(claim.id, 3, [], { idempotencyKey: "resolution-empty-lines" }),
    ),
  );
  assert.equal(emptyLines.name, "InvalidResolutionLinesError");

  const rolledBackApproved = await openReviewed(ctx, grant.id, "1", {
    id: "claim-rollback-approved",
    idempotencyKey: "open-rollback-approved",
  });
  await ctx.claims.reviseResolution(
    reviseInput(rolledBackApproved.id, 2, [line("repair", "1")], {
      idempotencyKey: "res-rollback-approved",
    }),
  );
  await ctx.claims.approveClaim({
    claimId: rolledBackApproved.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-rollback-approved",
  });
  await assert.rejects(
    ctx.store.run(ctx.scope, async () => {
      await ctx.claims.reviseResolution(
        reviseInput(
          rolledBackApproved.id,
          4,
          [line("repair", "0.5"), line("reject", "0.5", { description: "Parte" })],
          {
            recordedAt: "2026-03-13T10:00:00.000Z",
            idempotencyKey: "res-rollback-approved-v2",
          },
        ),
      );
      throw new Error("force approved resolution rollback");
    }),
    /force approved resolution rollback/,
  );
  const afterRollback = await ctx.claimQueries.getClaim(rolledBackApproved.id);
  assert.equal(afterRollback.version, 4);
  assert.equal(afterRollback.currentResolutionRevision, 1);
  const active = await ctx.store.claims.listActiveReservationsByClaim(
    ClaimId.from(rolledBackApproved.id),
  );
  assert.equal(active.length, 1);
  assert.equal(active[0].revision, 1);
  assert.equal(active[0].quantity.toDecimal(), "1");
  const coverage = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-13T10:00:00.000Z",
  });
  assert.equal(coverage.balance.reserved, "1");
  assert.equal(coverage.balance.available, "4");
});

test("unit claims can only be approved with a single quantity-one effective line", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-unit-approve",
    policyId: "policy-unit-approve",
    tracking: "unit",
    subject: unitSubject("unit-approve"),
  });
  const claim = await openReviewed(ctx, grant.id, "1", {
    id: "claim-unit-approve",
    idempotencyKey: "open-unit-approve",
  });
  await ctx.claims.reviseResolution(
    reviseInput(claim.id, 2, [line("repair", "1")], { idempotencyKey: "res-unit-approve" }),
  );
  const rejectClaim = await openReviewed(ctx, grant.id, "1", {
    id: "claim-unit-reject",
    idempotencyKey: "open-unit-reject",
  });
  await ctx.claims.reviseResolution(
    reviseInput(rejectClaim.id, 2, [line("reject", "1", { description: "No" })], {
      idempotencyKey: "res-unit-reject",
    }),
  );
  const approved = await ctx.claims.approveClaim({
    claimId: claim.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-unit",
  });
  assert.equal(approved.status, "approved");
  const coverage = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-12T10:00:00.000Z",
  });
  assert.equal(coverage.balance.reserved, "1");
  assert.equal(coverage.balance.available, "0");

  const rejected = await ctx.claims.rejectClaim({
    claimId: rejectClaim.id,
    expectedVersion: 3,
    actorId: "actor-reject",
    idempotencyKey: "reject-unit",
  });
  assert.equal(rejected.status, "rejected");
});

test("reviseResolution rejects terminal claims such as cancelled", async () => {
  const ctx = setup();
  const claim = WarrantyClaim.create({
    id: ClaimId.from("claim-cancelled-terminal"),
    grantId: GrantId.from("grant-missing"),
    counterpartyId: CounterpartyId.from("counterparty-1"),
    quantity: Quantity.fromDecimal("1"),
    description: "Cancelado",
    status: "cancelled",
    actorId: "actor-open",
    openedAt: "2026-03-10T10:00:00.000Z",
    closedAt: "2026-03-11T10:00:00.000Z",
    version: 1,
    history: [],
  });
  await ctx.store.run(ctx.scope, async () => {
    await ctx.store.claims.insert(claim);
  });
  const rejected = await rejection(
    ctx.claims.reviseResolution(
      reviseInput(claim.id.value, 1, [line("repair", "1")], {
        idempotencyKey: "resolution-terminal-cancelled",
      }),
    ),
  );
  assert.equal(rejected.name, "ClaimResolutionNotAllowedError");
  const stored = await ctx.claimQueries.getClaim(claim.id.value);
  assert.equal(stored.version, 1);
  assert.equal(stored.currentResolutionRevision, undefined);
});

test("reservations released in the future still count for backdated approvals", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const first = await openReviewed(ctx, grant.id, "4", {
    id: "claim-future-release",
    idempotencyKey: "open-future-release",
  });
  await ctx.claims.reviseResolution(
    reviseInput(first.id, 2, [line("repair", "4")], {
      recordedAt: "2026-03-11T10:00:00.000Z",
      idempotencyKey: "res-future-release-v1",
    }),
  );
  const second = await openReviewed(ctx, grant.id, "2", {
    id: "claim-backdated-approval",
    idempotencyKey: "open-backdated-approval",
  });
  await ctx.claims.reviseResolution(
    reviseInput(second.id, 2, [line("repair", "2")], {
      recordedAt: "2026-03-13T09:00:00.000Z",
      idempotencyKey: "res-backdated-approval",
    }),
  );
  await ctx.claims.approveClaim({
    claimId: first.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-future-release",
  });
  await ctx.claims.reviseResolution(
    reviseInput(
      first.id,
      4,
      [line("repair", "1"), line("reject", "3", { description: "Ajuste" })],
      {
        recordedAt: "2026-03-14T10:00:00.000Z",
        idempotencyKey: "res-future-release-v2",
        reason: "Ajuste",
      },
    ),
  );

  const rejected = await rejection(
    ctx.claims.approveClaim({
      claimId: second.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-13T10:00:00.000Z",
      idempotencyKey: "approve-backdated",
    }),
  );
  assert.equal(rejected.name, "ClaimInsufficientCoverageError");
  assert.equal(
    rejected.message,
    `claim quantity 2 exceeds available coverage 0 for grant ${grant.id}`,
  );
  const storedSecond = await ctx.claimQueries.getClaim(second.id);
  assert.equal(storedSecond.status, "inReview");
  assert.equal(storedSecond.version, 3);
  assert.deepEqual(
    await ctx.store.claims.listActiveReservationsByClaim(ClaimId.from(second.id)),
    [],
  );
  const historical = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-13T10:00:00.000Z",
  });
  assert.equal(historical.balance.reserved, "4");
  assert.equal(historical.balance.available, "1");
  const afterRelease = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-14T10:00:00.000Z",
  });
  assert.equal(afterRelease.balance.reserved, "1");
  assert.equal(afterRelease.balance.available, "4");
});

test("backdated approvals count reservations released after the operation instant", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const first = await openReviewed(ctx, grant.id, "3", {
    id: "claim-released-interval",
    idempotencyKey: "open-released-interval",
  });
  await ctx.claims.reviseResolution(
    reviseInput(first.id, 2, [line("repair", "3")], {
      recordedAt: "2026-03-11T10:00:00.000Z",
      idempotencyKey: "res-released-interval-v1",
    }),
  );
  const backdated = await openReviewed(ctx, grant.id, "3", {
    id: "claim-into-released-interval",
    idempotencyKey: "open-into-released-interval",
  });
  await ctx.claims.reviseResolution(
    reviseInput(backdated.id, 2, [line("repair", "3")], {
      recordedAt: "2026-03-13T09:00:00.000Z",
      idempotencyKey: "res-into-released-interval",
    }),
  );
  const fitting = await openReviewed(ctx, grant.id, "2", {
    id: "claim-fitting-released-interval",
    idempotencyKey: "open-fitting-released-interval",
  });
  await ctx.claims.reviseResolution(
    reviseInput(fitting.id, 2, [line("repair", "2")], {
      recordedAt: "2026-03-13T09:30:00.000Z",
      idempotencyKey: "res-fitting-released-interval",
    }),
  );
  await ctx.claims.approveClaim({
    claimId: first.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-released-interval",
  });
  await ctx.claims.cancelClaim({
    claimId: first.id,
    expectedVersion: 4,
    actorId: "actor-cancel",
    reason: "Desistimiento",
    at: "2026-03-15T10:00:00.000Z",
    idempotencyKey: "cancel-released-interval",
  });

  const rejected = await rejection(
    ctx.claims.approveClaim({
      claimId: backdated.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-13T10:00:00.000Z",
      idempotencyKey: "approve-into-released-interval",
    }),
  );
  assert.equal(rejected.name, "ClaimInsufficientCoverageError");
  assert.equal(
    rejected.message,
    `claim quantity 3 exceeds available coverage 2 for grant ${grant.id}`,
  );
  const storedBackdated = await ctx.claimQueries.getClaim(backdated.id);
  assert.equal(storedBackdated.status, "inReview");
  assert.equal(storedBackdated.version, 3);
  assert.deepEqual(
    await ctx.store.claims.listActiveReservationsByClaim(ClaimId.from(backdated.id)),
    [],
  );

  const approved = await ctx.claims.approveClaim({
    claimId: fitting.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-13T10:00:00.000Z",
    idempotencyKey: "approve-fitting-released-interval",
  });
  assert.equal(approved.status, "approved");
  const historical = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-13T10:00:00.000Z",
  });
  assert.equal(historical.balance.reserved, "5");
  assert.equal(historical.balance.available, "0");
  const afterRelease = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-15T10:00:00.000Z",
  });
  assert.equal(afterRelease.balance.reserved, "2");
  assert.equal(afterRelease.balance.available, "3");
});

test("future-created reservations count conservatively for backdated approvals", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const future = await openReviewed(ctx, grant.id, "4", {
    id: "claim-future-created",
    idempotencyKey: "open-future-created",
  });
  await ctx.claims.reviseResolution(
    reviseInput(future.id, 2, [line("repair", "4")], {
      recordedAt: "2026-03-14T10:00:00.000Z",
      idempotencyKey: "res-future-created",
    }),
  );
  const backdated = await openReviewed(ctx, grant.id, "2", {
    id: "claim-before-future",
    idempotencyKey: "open-before-future",
  });
  await ctx.claims.reviseResolution(
    reviseInput(backdated.id, 2, [line("repair", "2")], {
      recordedAt: "2026-03-13T09:00:00.000Z",
      idempotencyKey: "res-before-future",
    }),
  );
  const fitting = await openReviewed(ctx, grant.id, "1", {
    id: "claim-fit-before-future",
    idempotencyKey: "open-fit-before-future",
  });
  await ctx.claims.reviseResolution(
    reviseInput(fitting.id, 2, [line("repair", "1")], {
      recordedAt: "2026-03-13T09:30:00.000Z",
      idempotencyKey: "res-fit-before-future",
    }),
  );
  await ctx.claims.approveClaim({
    claimId: future.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-15T10:00:00.000Z",
    idempotencyKey: "approve-future-created",
  });

  const rejected = await rejection(
    ctx.claims.approveClaim({
      claimId: backdated.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-13T10:00:00.000Z",
      idempotencyKey: "approve-before-future",
    }),
  );
  assert.equal(rejected.name, "ClaimInsufficientCoverageError");
  assert.equal(
    rejected.message,
    `claim quantity 2 exceeds available coverage 1 for grant ${grant.id}`,
  );
  assert.deepEqual(
    await ctx.store.claims.listActiveReservationsByClaim(ClaimId.from(backdated.id)),
    [],
  );

  await ctx.claims.approveClaim({
    claimId: fitting.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-13T10:00:00.000Z",
    idempotencyKey: "approve-fit-before-future",
  });
  const beforeFuture = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-13T10:00:00.000Z",
  });
  assert.equal(beforeFuture.balance.reserved, "1");
  assert.equal(beforeFuture.balance.available, "4");
  const atFuture = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-15T10:00:00.000Z",
  });
  assert.equal(atFuture.balance.reserved, "5");
  assert.equal(atFuture.balance.available, "0");
});

test("approved revisions exclude own reservations and count others at record time", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const first = await openReviewed(ctx, grant.id, "4", {
    id: "claim-revise-own",
    idempotencyKey: "open-revise-own",
  });
  await ctx.claims.reviseResolution(
    reviseInput(
      first.id,
      2,
      [line("repair", "3"), line("reject", "1", { description: "Sin cobertura" })],
      { recordedAt: "2026-03-11T10:00:00.000Z", idempotencyKey: "res-revise-own-v1" },
    ),
  );
  await ctx.claims.approveClaim({
    claimId: first.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-revise-own",
  });
  const second = await openReviewed(ctx, grant.id, "2", {
    id: "claim-other-released",
    idempotencyKey: "open-other-released",
  });
  await ctx.claims.reviseResolution(
    reviseInput(second.id, 2, [line("repair", "2")], {
      recordedAt: "2026-03-12T09:00:00.000Z",
      idempotencyKey: "res-other-released",
    }),
  );
  await ctx.claims.approveClaim({
    claimId: second.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-13T10:00:00.000Z",
    idempotencyKey: "approve-other-released",
  });
  await ctx.claims.cancelClaim({
    claimId: second.id,
    expectedVersion: 4,
    actorId: "actor-cancel",
    reason: "Desistimiento",
    at: "2026-03-15T10:00:00.000Z",
    idempotencyKey: "cancel-other-released",
  });

  const rejected = await rejection(
    ctx.claims.reviseResolution(
      reviseInput(first.id, 4, [line("repair", "4")], {
        recordedAt: "2026-03-14T10:00:00.000Z",
        idempotencyKey: "res-revise-own-v2-rejected",
      }),
    ),
  );
  assert.equal(rejected.name, "ClaimInsufficientCoverageError");
  assert.equal(
    rejected.message,
    `claim quantity 4 exceeds available coverage 3 for grant ${grant.id}`,
  );
  const unchanged = await ctx.claimQueries.getClaim(first.id);
  assert.equal(unchanged.version, 4);
  assert.equal(unchanged.currentResolutionRevision, 1);
  assert.deepEqual(
    (await ctx.claimQueries.listResolutionRevisions(first.id)).map((item) => item.revision),
    [1],
  );

  const revised = await ctx.claims.reviseResolution(
    reviseInput(
      first.id,
      4,
      [line("repair", "3"), line("reject", "1", { description: "Sin cobertura" })],
      {
        recordedAt: "2026-03-14T10:00:00.000Z",
        idempotencyKey: "res-revise-own-v2",
        reason: "Mismo saldo",
      },
    ),
  );
  assert.equal(revised.revision, 2);
  const stored = await ctx.claimQueries.getClaim(first.id);
  assert.equal(stored.version, 5);
  assert.equal(stored.currentResolutionRevision, 2);
  const coverage = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-14T10:00:00.000Z",
  });
  assert.equal(coverage.balance.reserved, "5");
  assert.equal(coverage.balance.available, "0");
});

test("backdated cancel and revision before reservation creation are rejected and rolled back", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx);
  const claim = await openReviewed(ctx, grant.id, "2", {
    id: "claim-backdated-release",
    idempotencyKey: "open-backdated-release",
  });
  await ctx.claims.reviseResolution(
    reviseInput(claim.id, 2, [line("repair", "2")], {
      recordedAt: "2026-03-11T10:00:00.000Z",
      idempotencyKey: "res-backdated-release-v1",
    }),
  );
  const approved = await ctx.claims.approveClaim({
    claimId: claim.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-15T10:00:00.000Z",
    idempotencyKey: "approve-backdated-release",
  });
  assert.equal(approved.status, "approved");
  assert.equal(approved.version, 4);

  const invalidCancel = await rejection(
    ctx.claims.cancelClaim({
      claimId: claim.id,
      expectedVersion: 4,
      actorId: "actor-cancel",
      reason: "Retroactivo",
      at: "2026-03-14T10:00:00.000Z",
      idempotencyKey: "cancel-before-reservation",
    }),
  );
  assert.equal(invalidCancel.name, "CoverageReservationInvalidReleaseTimeError");
  const afterInvalidCancel = await ctx.claimQueries.getClaim(claim.id);
  assert.equal(afterInvalidCancel.status, "approved");
  assert.equal(afterInvalidCancel.version, 4);
  assert.equal(afterInvalidCancel.closedAt, undefined);
  assert.equal(afterInvalidCancel.history.length, 2);
  const activeAfterCancel = await ctx.store.claims.listActiveReservationsByClaim(
    ClaimId.from(claim.id),
  );
  assert.equal(activeAfterCancel.length, 1);
  assert.equal(activeAfterCancel[0].revision, 1);
  assert.equal(activeAfterCancel[0].status, "active");
  assert.equal(activeAfterCancel[0].releasedAt, undefined);

  const invalidRevision = await rejection(
    ctx.claims.reviseResolution(
      reviseInput(
        claim.id,
        4,
        [line("repair", "1"), line("reject", "1", { description: "Ajuste" })],
        {
          recordedAt: "2026-03-14T10:00:00.000Z",
          idempotencyKey: "revise-before-reservation",
        },
      ),
    ),
  );
  assert.equal(invalidRevision.name, "CoverageReservationInvalidReleaseTimeError");
  const afterInvalidRevision = await ctx.claimQueries.getClaim(claim.id);
  assert.equal(afterInvalidRevision.status, "approved");
  assert.equal(afterInvalidRevision.version, 4);
  assert.equal(afterInvalidRevision.currentResolutionRevision, 1);
  assert.deepEqual(
    (await ctx.claimQueries.listResolutionRevisions(claim.id)).map((item) => item.revision),
    [1],
  );
  const reservations = await ctx.store.claims.listReservationsByGrant(GrantId.from(grant.id));
  assert.equal(reservations.length, 1);
  assert.equal(reservations[0].status, "active");
  assert.equal(reservations[0].revision, 1);
  assert.equal(reservations[0].quantity.toDecimal(), "2");
  assert.equal(reservations[0].releasedAt, undefined);
  const coverage = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-15T10:00:00.000Z",
  });
  assert.equal(coverage.balance.reserved, "2");
  assert.equal(coverage.balance.available, "3");
});

test("cancelGrant blocks active or committed reservations and succeeds after release", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-cancel-reservations",
    policyId: "policy-cancel-reservations",
  });
  const claim = await openReviewed(ctx, grant.id, "4", {
    id: "claim-cancel-reservations",
    idempotencyKey: "open-cancel-reservations",
  });
  await ctx.claims.reviseResolution(
    reviseInput(claim.id, 2, [line("repair", "4")], {
      recordedAt: "2026-03-11T10:00:00.000Z",
      idempotencyKey: "res-cancel-reservations",
    }),
  );
  await ctx.claims.approveClaim({
    claimId: claim.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-13T10:00:00.000Z",
    idempotencyKey: "approve-cancel-reservations",
  });

  const blockedFuture = await rejection(
    ctx.grants.cancelGrant({
      grantId: grant.id,
      actorId: "actor-cancel-grant",
      reason: "Anulacion",
      idempotencyKey: "cancel-grant-future-created",
      recordedAt: "2026-03-12T10:00:00.000Z",
    }),
  );
  assert.equal(blockedFuture.name, "GrantCancellationBlockedByReservationsError");

  const blockedActive = await rejection(
    ctx.grants.cancelGrant({
      grantId: grant.id,
      actorId: "actor-cancel-grant",
      reason: "Anulacion",
      idempotencyKey: "cancel-grant-after-release",
      recordedAt: "2026-03-14T10:00:00.000Z",
    }),
  );
  assert.equal(blockedActive.name, "GrantCancellationBlockedByReservationsError");

  const stillActive = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-14T10:00:00.000Z",
  });
  assert.equal(stillActive.status, "active");
  assert.equal(stillActive.history.cancellation, undefined);
  assert.equal(
    ctx.store.outbox
      .listMessages()
      .filter(
        (message) =>
          message.topic === "warranty.grant-cancelled" && message.aggregateId === grant.id,
      ).length,
    0,
  );
  assert.equal(
    (await ctx.store.claims.listActiveReservationsByGrant(GrantId.from(grant.id))).length,
    1,
  );

  await ctx.claims.cancelClaim({
    claimId: claim.id,
    expectedVersion: 4,
    actorId: "actor-cancel-claim",
    reason: "Desistimiento",
    at: "2026-03-15T10:00:00.000Z",
    idempotencyKey: "cancel-claim-reservations",
  });
  const cancelled = await ctx.grants.cancelGrant({
    grantId: grant.id,
    actorId: "actor-cancel-grant",
    reason: "Anulacion",
    idempotencyKey: "cancel-grant-after-release",
    recordedAt: "2026-03-15T10:00:00.000Z",
  });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(
    ctx.store.outbox
      .listMessages()
      .filter(
        (message) =>
          message.topic === "warranty.grant-cancelled" && message.aggregateId === grant.id,
      ).length,
    1,
  );
});

test("openClaim subtracts committed reservations before accepting quantity", async () => {
  const ctx = setup();
  const partialGrant = await createActiveGrant(ctx, {
    id: "grant-open-partial",
    policyId: "policy-open-partial",
  });
  const partialClaim = await openReviewed(ctx, partialGrant.id, "3", {
    id: "claim-open-partial",
    idempotencyKey: "open-open-partial",
  });
  await ctx.claims.reviseResolution(
    reviseInput(partialClaim.id, 2, [line("repair", "3")], {
      recordedAt: "2026-03-11T10:00:00.000Z",
      idempotencyKey: "res-open-partial",
    }),
  );
  await ctx.claims.approveClaim({
    claimId: partialClaim.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-open-partial",
  });

  const partialRejected = await rejection(
    ctx.claims.openClaim(
      openInput(partialGrant.id, {
        id: "claim-open-partial-over",
        quantity: "3",
        openedAt: "2026-03-13T10:00:00.000Z",
        idempotencyKey: "open-partial-over",
      }),
    ),
  );
  assert.equal(partialRejected.name, "ClaimInsufficientCoverageError");
  assert.equal(
    partialRejected.message,
    `claim quantity 3 exceeds available coverage 2 for grant ${partialGrant.id}`,
  );
  const partialAccepted = await ctx.claims.openClaim(
    openInput(partialGrant.id, {
      id: "claim-open-partial-fit",
      quantity: "2",
      openedAt: "2026-03-13T10:00:00.000Z",
      idempotencyKey: "open-partial-fit",
    }),
  );
  assert.equal(partialAccepted.status, "open");
  const reservationsAfterOpen = await ctx.store.claims.listReservationsByGrant(
    GrantId.from(partialGrant.id),
  );
  assert.equal(reservationsAfterOpen.length, 1);

  const fullGrant = await createActiveGrant(ctx, {
    id: "grant-open-full",
    policyId: "policy-open-full",
  });
  const fullClaim = await openReviewed(ctx, fullGrant.id, "5", {
    id: "claim-open-full",
    idempotencyKey: "open-open-full",
  });
  await ctx.claims.reviseResolution(
    reviseInput(fullClaim.id, 2, [line("repair", "5")], {
      recordedAt: "2026-03-11T10:00:00.000Z",
      idempotencyKey: "res-open-full",
    }),
  );
  await ctx.claims.approveClaim({
    claimId: fullClaim.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-open-full",
  });
  const fullRejected = await rejection(
    ctx.claims.openClaim(
      openInput(fullGrant.id, {
        id: "claim-open-full-over",
        quantity: "1",
        openedAt: "2026-03-13T10:00:00.000Z",
        idempotencyKey: "open-full-over",
      }),
    ),
  );
  assert.equal(fullRejected.name, "ClaimInsufficientCoverageError");
  assert.equal(
    fullRejected.message,
    `claim quantity 1 exceeds available coverage 0 for grant ${fullGrant.id}`,
  );

  await ctx.claims.cancelClaim({
    claimId: partialClaim.id,
    expectedVersion: 4,
    actorId: "actor-cancel-claim",
    reason: "Desistimiento",
    at: "2026-03-14T10:00:00.000Z",
    idempotencyKey: "cancel-open-partial",
  });
  const afterRelease = await ctx.claims.openClaim(
    openInput(partialGrant.id, {
      id: "claim-open-after-release",
      quantity: "5",
      openedAt: "2026-03-14T10:00:00.000Z",
      idempotencyKey: "open-after-release",
    }),
  );
  assert.equal(afterRelease.quantity, "5");
  assert.deepEqual(
    await ctx.store.claims.listActiveReservationsByGrant(GrantId.from(partialGrant.id)),
    [],
  );
});

test("late authorized openClaim subtracts reservations from historical invoice coverage", async () => {
  const ctx = setup();
  await ctx.policies.createPolicy(
    policyInput({
      id: "policy-open-late",
      startsOn: "invoice",
      term: { length: 1, unit: "month" },
    }),
  );
  await ctx.policies.createPolicySnapshot({ policyId: "policy-open-late", tracking: "quantity" });
  const grant = await ctx.grants.registerGrant({
    id: "grant-open-late",
    direction: "issued",
    subject: quantitySubject("10"),
    counterpartyId: "counterparty-1",
    snapshot: {
      source: "policy",
      policyId: "policy-open-late",
      policyVersion: 1,
      tracking: "quantity",
    },
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "fact-open-late",
      sourceDocumentId: "doc-open-late",
      sourceLineId: "line-open-late",
    },
    recordedAt: "2026-01-01T00:00:00.000Z",
  });
  for (const slice of [
    {
      factId: "slice-open-late-4",
      quantity: "4",
      occurredAt: "2026-04-05T00:00:00.000Z",
      recordedAt: "2026-04-05T01:00:00.000Z",
    },
    {
      factId: "slice-open-late-6",
      quantity: "6",
      occurredAt: "2026-04-06T00:00:00.000Z",
      recordedAt: "2026-04-06T01:00:00.000Z",
    },
  ]) {
    await ctx.grants.activateFromInvoiceFact({
      grantId: grant.id,
      factId: slice.factId,
      sourceDocumentId: `doc-${slice.factId}`,
      sourceLineId: `line-${slice.factId}`,
      occurredAt: slice.occurredAt,
      slice: { kind: "quantity", sellableId: "sellable-1", quantity: slice.quantity },
      idempotencyKey: `activate-${slice.factId}`,
      recordedAt: slice.recordedAt,
    });
  }
  const authorization = {
    reference: "host-open-late-auth",
    reason: "Apertura tardia autorizada",
    evidenceDocumentId: "doc-claim-1",
  };
  const lateEvidence = [
    {
      documentId: "doc-claim-1",
      kind: "purchase-proof",
      addedAt: "2026-05-10T09:00:00.000Z",
      actorId: "actor-open",
    },
  ];
  const first = await openReviewed(ctx, grant.id, "6", {
    id: "claim-open-late-first",
    idempotencyKey: "open-late-first",
    openedAt: "2026-05-10T10:00:00.000Z",
    evidence: lateEvidence,
    externalAuthorization: authorization,
  });
  await ctx.claims.reviseResolution(
    reviseInput(first.id, 2, [line("repair", "6")], {
      recordedAt: "2026-05-10T12:00:00.000Z",
      idempotencyKey: "res-open-late-first",
    }),
  );
  await ctx.claims.approveClaim({
    claimId: first.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-05-11T10:00:00.000Z",
    idempotencyKey: "approve-open-late-first",
  });
  const lateRejected = await rejection(
    ctx.claims.openClaim(
      openInput(grant.id, {
        id: "claim-open-late-over",
        quantity: "5",
        openedAt: "2026-05-12T10:00:00.000Z",
        evidence: lateEvidence,
        externalAuthorization: authorization,
        idempotencyKey: "open-late-over",
      }),
    ),
  );
  assert.equal(lateRejected.name, "ClaimInsufficientCoverageError");
  assert.equal(
    lateRejected.message,
    `claim quantity 5 exceeds available coverage 4 for grant ${grant.id}`,
  );
  const lateAccepted = await ctx.claims.openClaim(
    openInput(grant.id, {
      id: "claim-open-late-fit",
      quantity: "4",
      openedAt: "2026-05-12T10:00:00.000Z",
      evidence: lateEvidence,
      externalAuthorization: authorization,
      idempotencyKey: "open-late-fit",
    }),
  );
  assert.equal(lateAccepted.status, "open");
  const reservations = await ctx.store.claims.listActiveReservationsByGrant(GrantId.from(grant.id));
  assert.equal(reservations.length, 1);
  assert.equal(reservations[0].quantity.toDecimal(), "6");
});

test("getClaim and listClaims read claim and current resolution from one snapshot", async () => {
  const ctx = setup();
  const grant = await createActiveGrant(ctx, {
    id: "grant-query-snapshot",
    policyId: "policy-query-snapshot",
  });
  const claim = await openReviewed(ctx, grant.id, "3", {
    id: "claim-query-snapshot",
    idempotencyKey: "open-query-snapshot",
  });
  await ctx.claims.reviseResolution(
    reviseInput(
      claim.id,
      2,
      [line("repair", "1"), line("reject", "2", { description: "Sin cobertura" })],
      { idempotencyKey: "res-query-snapshot" },
    ),
  );

  let snapshotReads = 0;
  let listReads = 0;
  const snapshotStore = {
    scope: ctx.store.scope,
    run: (scope, work) => ctx.store.run(scope, work),
    claims: {
      ...ctx.store.claims,
      findByIdWithResolution: async (claimId) => {
        snapshotReads += 1;
        return ctx.store.claims.findByIdWithResolution(claimId);
      },
      listWithResolution: async (criteria) => {
        listReads += 1;
        return ctx.store.claims.listWithResolution(criteria);
      },
      findById: async () => {
        throw new Error("getClaim must not perform a separate claim read");
      },
      list: async () => {
        throw new Error("listClaims must not perform a separate claim list read");
      },
      currentResolutionRevision: async () => {
        throw new Error("queries must not perform a separate resolution read");
      },
    },
  };
  const queries = new ClaimQueries(snapshotStore);
  const fetched = await queries.getClaim(claim.id);
  assert.equal(fetched.version, 3);
  assert.equal(fetched.currentResolutionRevision, 1);
  const listed = await queries.listClaims({ grantId: grant.id });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].version, 3);
  assert.equal(listed[0].currentResolutionRevision, 1);
  assert.equal(snapshotReads, 1);
  assert.equal(listReads, 1);

  const snapshot = await ctx.store.claims.findByIdWithResolution(ClaimId.from(claim.id));
  assert.equal(snapshot.claim.version, fetched.version);
  assert.equal(snapshot.currentResolution.revision, 1);
  assert.deepEqual(
    snapshot.currentResolution.lines.map((item) => [item.lineId, item.kind]),
    [
      ["1", "repair"],
      ["2", "reject"],
    ],
  );
  const snapshots = await ctx.store.claims.listWithResolution({ grantId: GrantId.from(grant.id) });
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].currentResolution.revision, 1);
});

// Referencias usadas por los asserts de errores de dominio.
assert.equal(typeof ResolutionError, "function");
assert.equal(typeof ClaimApplicationError, "function");
assert.equal(typeof ClaimError, "function");
assert.equal(typeof IdempotencyError, "function");
