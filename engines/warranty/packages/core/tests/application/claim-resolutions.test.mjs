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
  await ctx.claims.approveClaim({
    claimId: first.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-first",
  });

  const second = await openReviewed(ctx, grant.id, "3", {
    id: "claim-second",
    idempotencyKey: "open-second",
  });
  await ctx.claims.reviseResolution(
    reviseInput(second.id, 2, [line("repair", "3")], { idempotencyKey: "res-second" }),
  );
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

  const third = await openReviewed(ctx, grant.id, "2", {
    id: "claim-third",
    idempotencyKey: "open-third",
  });
  await ctx.claims.reviseResolution(
    reviseInput(third.id, 2, [line("repair", "2")], { idempotencyKey: "res-third" }),
  );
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

  const fourth = await openReviewed(ctx, grant.id, "1", {
    id: "claim-fourth",
    idempotencyKey: "open-fourth",
  });
  await ctx.claims.reviseResolution(
    reviseInput(fourth.id, 2, [line("repair", "1")], { idempotencyKey: "res-fourth" }),
  );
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

  const rejectClaim = await openReviewed(ctx, grant.id, "1", {
    id: "claim-unit-reject",
    idempotencyKey: "open-unit-reject",
  });
  await ctx.claims.reviseResolution(
    reviseInput(rejectClaim.id, 2, [line("reject", "1", { description: "No" })], {
      idempotencyKey: "res-unit-reject",
    }),
  );
  const rejected = await ctx.claims.rejectClaim({
    claimId: rejectClaim.id,
    expectedVersion: 3,
    actorId: "actor-reject",
    idempotencyKey: "reject-unit",
  });
  assert.equal(rejected.status, "rejected");
});

test("reviseResolution rejects claims in non-editable statuses such as inExecution", async () => {
  const ctx = setup();
  const claim = WarrantyClaim.create({
    id: ClaimId.from("claim-in-execution"),
    grantId: GrantId.from("grant-missing"),
    counterpartyId: CounterpartyId.from("counterparty-1"),
    quantity: Quantity.fromDecimal("1"),
    description: "En ejecucion",
    status: "inExecution",
    actorId: "actor-open",
    openedAt: "2026-03-10T10:00:00.000Z",
    version: 1,
    history: [],
  });
  await ctx.store.run(ctx.scope, async () => {
    await ctx.store.claims.insert(claim);
  });
  const rejected = await rejection(
    ctx.claims.reviseResolution(
      reviseInput(claim.id.value, 1, [line("repair", "1")], {
        idempotencyKey: "resolution-in-execution",
      }),
    ),
  );
  assert.equal(rejected.name, "ClaimResolutionNotAllowedError");
  const stored = await ctx.claimQueries.getClaim(claim.id.value);
  assert.equal(stored.version, 1);
  assert.equal(stored.currentResolutionRevision, undefined);
});

// Referencias usadas por los asserts de errores de dominio.
assert.equal(typeof ResolutionError, "function");
assert.equal(typeof ClaimApplicationError, "function");
assert.equal(typeof ClaimError, "function");
assert.equal(typeof IdempotencyError, "function");
