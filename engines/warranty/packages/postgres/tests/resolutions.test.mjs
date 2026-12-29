import test from "node:test";
import assert from "node:assert/strict";
import {
  ClaimApplicationError,
  ClaimCommands,
  ClaimId,
  ClaimQueries,
  CompanyScope,
  GrantCommands,
  GrantId,
  GrantQueries,
  InMemoryWarrantyPolicyStore,
  PolicyCommands,
} from "../../core/dist/internal.js";
import { PostgresWarrantyPolicyStore } from "../dist/index.js";
import { appRole, withDatabase } from "./support/database.mjs";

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

async function rejection(promise) {
  try {
    await promise;
    return { name: "resolved", code: null, message: "" };
  } catch (error) {
    return {
      name: error instanceof Error ? error.name : "unknown",
      code: typeof error?.code === "string" ? error.code : null,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

function commandsFor(store) {
  return {
    policies: new PolicyCommands(store, { idGenerator: createIds("pol") }),
    grants: new GrantCommands(store, {
      idGenerator: createIds("gr"),
      clock: fixedClock("2026-01-01T00:00:00.000Z"),
    }),
    claims: new ClaimCommands(store, {
      idGenerator: createIds("claim"),
      clock: fixedClock(),
    }),
    grantQueries: new GrantQueries(store),
    claimQueries: new ClaimQueries(store),
  };
}

async function seedGrant(ctx, overrides = {}) {
  const policyId = overrides.policyId ?? "policy-resolution";
  const grantId = overrides.grantId ?? "grant-resolution";
  await ctx.policies.createPolicy(
    policyInput({ id: policyId, ...(overrides.startsOn ? { startsOn: overrides.startsOn } : {}) }),
  );
  await ctx.policies.createPolicySnapshot({ policyId, tracking: "quantity" });
  return ctx.grants.registerManualGrant({
    id: grantId,
    direction: "issued",
    subject: quantitySubject(overrides.quantity ?? "5"),
    counterpartyId: "counterparty-resolution",
    snapshot: { source: "policy", policyId, policyVersion: 1, tracking: "quantity" },
    actorId: "actor-grant",
    reason: "Alta manual",
    idempotencyKey: `manual-${grantId}`,
    recordedAt: "2026-01-01T00:00:00.000Z",
    startsAt: overrides.startsAt ?? "2026-03-01T00:00:00.000Z",
  });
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

async function openReviewed(ctx, grantId, quantity, id, idempotencyKey) {
  const opened = await ctx.claims.openClaim({
    id,
    grantId,
    counterpartyId: "counterparty-resolution",
    quantity,
    description: "Falla de motor",
    actorId: "actor-open",
    openedAt: "2026-03-10T10:00:00.000Z",
    idempotencyKey,
  });
  return ctx.claims.startClaimReview({
    claimId: opened.id,
    expectedVersion: 1,
    actorId: "actor-review",
    at: "2026-03-11T09:00:00.000Z",
    idempotencyKey: `review-${id}`,
  });
}

function reservationView(reservation) {
  return {
    grantId: reservation.grantId.value,
    claimId: reservation.claimId.value,
    revision: reservation.revision,
    lineId: reservation.lineId,
    quantity: reservation.quantity.toDecimal(),
    status: reservation.status,
    createdAt: reservation.createdAt.toISOString(),
    releasedAt: reservation.releasedAt?.toISOString() ?? null,
    releasedActorId: reservation.releasedActorId ?? null,
    releaseReason: reservation.releaseReason ?? null,
  };
}

async function parityScenario(store) {
  const ctx = commandsFor(store);
  const grant = await seedGrant(ctx, { grantId: "grant-parity" });
  const reviewed = await openReviewed(ctx, grant.id, "3", "claim-parity", "open-parity");
  const revision1 = await ctx.claims.reviseResolution(
    reviseInput(
      reviewed.id,
      2,
      [line("repair", "1"), line("reject", "2", { description: "Sin cobertura" })],
      { idempotencyKey: "res-parity-v1" },
    ),
  );
  const afterRevision = await ctx.claimQueries.getClaim(reviewed.id);
  const resolutionBeforeApprove = await ctx.claimQueries.getResolution(reviewed.id);
  const coverageBeforeApprove = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-11T11:00:00.000Z",
  });
  const approved = await ctx.claims.approveClaim({
    claimId: reviewed.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-parity",
  });
  const coverageAfterApprove = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-12T10:00:00.000Z",
  });
  const reservationsAfterApprove = (
    await store.claims.listReservationsByGrant(GrantId.from(grant.id))
  ).map(reservationView);

  const revision2 = await ctx.claims.reviseResolution(
    reviseInput(
      reviewed.id,
      4,
      [
        line("repair", "1"),
        line("replacement", "1"),
        line("reject", "1", { description: "Sin cobertura" }),
      ],
      {
        recordedAt: "2026-03-13T10:00:00.000Z",
        idempotencyKey: "res-parity-v2",
        reason: "Ajuste",
      },
    ),
  );
  const afterRevise = await ctx.claimQueries.getClaim(reviewed.id);
  const history = await ctx.claimQueries.listResolutionRevisions(reviewed.id);
  const coverageAfterRevise = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-13T10:00:00.000Z",
  });
  const historicalCoverage = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-12T12:00:00.000Z",
  });
  const reservationsAfterRevise = (
    await store.claims.listReservationsByGrant(GrantId.from(grant.id))
  ).map(reservationView);
  const activeAfterRevise = (
    await store.claims.listActiveReservationsByClaim(ClaimId.from(reviewed.id))
  ).map(reservationView);

  const cancelled = await ctx.claims.cancelClaim({
    claimId: reviewed.id,
    expectedVersion: 5,
    actorId: "actor-cancel",
    reason: "Desistimiento",
    at: "2026-03-15T10:00:00.000Z",
    idempotencyKey: "cancel-parity",
  });
  const afterCancel = await ctx.claimQueries.getClaim(reviewed.id);
  const coverageAfterCancel = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-15T10:00:00.000Z",
  });
  const reservationsAfterCancel = (
    await store.claims.listReservationsByGrant(GrantId.from(grant.id))
  ).map(reservationView);

  const rejectGrant = await seedGrant(ctx, {
    policyId: "policy-reject",
    grantId: "grant-reject",
  });
  const rejectReviewed = await openReviewed(
    ctx,
    rejectGrant.id,
    "2",
    "claim-reject",
    "open-reject",
  );
  const missingReject = await rejection(
    ctx.claims.rejectClaim({
      claimId: rejectReviewed.id,
      expectedVersion: 2,
      actorId: "actor-reject",
      idempotencyKey: "reject-missing-resolution",
    }),
  );
  await ctx.claims.reviseResolution(
    reviseInput(
      rejectReviewed.id,
      2,
      [line("repair", "1"), line("reject", "1", { description: "Parte" })],
      { idempotencyKey: "res-reject-partial" },
    ),
  );
  const partialReject = await rejection(
    ctx.claims.rejectClaim({
      claimId: rejectReviewed.id,
      expectedVersion: 3,
      actorId: "actor-reject",
      idempotencyKey: "reject-partial",
    }),
  );
  await ctx.claims.reviseResolution(
    reviseInput(rejectReviewed.id, 3, [line("reject", "2", { description: "Sin cobertura" })], {
      recordedAt: "2026-03-11T12:00:00.000Z",
      idempotencyKey: "res-reject-all",
    }),
  );
  const rejected = await ctx.claims.rejectClaim({
    claimId: rejectReviewed.id,
    expectedVersion: 4,
    actorId: "actor-reject",
    reason: "Fuera de cobertura",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "reject-all",
  });
  const rejectCoverage = await ctx.grantQueries.getCoverage({
    grantId: rejectGrant.id,
    at: "2026-03-12T10:00:00.000Z",
  });
  const rejectReservations = (
    await store.claims.listReservationsByGrant(GrantId.from(rejectGrant.id))
  ).map(reservationView);
  const rejectResolution = await ctx.claimQueries.getResolution(rejectReviewed.id);
  const rejectRevisions = await ctx.claimQueries.listResolutionRevisions(rejectReviewed.id);

  return {
    revision1,
    afterRevision,
    resolutionBeforeApprove,
    coverageBeforeApprove: coverageBeforeApprove.balance,
    approved,
    coverageAfterApprove: coverageAfterApprove.balance,
    reservationsAfterApprove,
    revision2,
    afterRevise,
    history,
    coverageAfterRevise: coverageAfterRevise.balance,
    historicalCoverage: historicalCoverage.balance,
    reservationsAfterRevise,
    activeAfterRevise,
    cancelled,
    afterCancel,
    coverageAfterCancel: coverageAfterCancel.balance,
    reservationsAfterCancel,
    missingReject,
    partialReject,
    rejected,
    rejectCoverage: rejectCoverage.balance,
    rejectReservations,
    rejectResolution,
    rejectRevisions,
    missingResolution: await ctx.claimQueries.getResolution("missing"),
    missingRevisions: await ctx.claimQueries.listResolutionRevisions("missing"),
  };
}

test("resolutions repository: Postgres matches memory for resolutions, reservations and balances", async () => {
  const memoryScope = new CompanyScope("company-a", "actor-1");
  const memory = await parityScenario(new InMemoryWarrantyPolicyStore(memoryScope));

  await withDatabase(async (_admin, app) => {
    const postgresScope = new CompanyScope("company-a", "actor-1");
    const postgres = await parityScenario(new PostgresWarrantyPolicyStore(app, postgresScope));
    assert.deepEqual(postgres, memory);
    assert.equal(postgres.missingReject.name, "ClaimResolutionRequiredError");
    assert.equal(postgres.partialReject.name, "ClaimResolutionAllRejectRequiredError");
    assert.equal(postgres.rejected.status, "rejected");
    assert.equal(postgres.afterRevise.version, 5);
    assert.equal(postgres.afterRevise.currentResolutionRevision, 2);
    assert.deepEqual(
      postgres.history.map((item) => item.revision),
      [1, 2],
    );
    assert.deepEqual(
      postgres.reservationsAfterRevise.map((item) => [item.revision, item.status]),
      [
        [1, "released"],
        [2, "active"],
        [2, "active"],
      ],
    );
    assert.deepEqual(
      postgres.reservationsAfterCancel.map((item) => item.status),
      ["released", "released", "released"],
    );
    assert.equal(postgres.missingResolution, null);
    assert.deepEqual(postgres.missingRevisions, []);
  });
});

test("resolutions repository: historical capacity matches memory and rolls back backdated releases", async () => {
  const memoryScope = new CompanyScope("company-a", "actor-1");
  const memory = await capacityHistoryScenario(new InMemoryWarrantyPolicyStore(memoryScope));

  await withDatabase(async (_admin, app) => {
    const postgres = await capacityHistoryScenario(
      new PostgresWarrantyPolicyStore(app, new CompanyScope("company-a", "actor-1")),
    );
    assert.deepEqual(postgres, memory);
    assert.equal(postgres.invalidCancel.name, "CoverageReservationInvalidReleaseTimeError");
    assert.equal(postgres.invalidRevision.name, "CoverageReservationInvalidReleaseTimeError");
    assert.equal(postgres.backdatedRejected.name, "ClaimInsufficientCoverageError");
    assert.equal(
      postgres.backdatedRejected.message,
      "claim quantity 3 exceeds available coverage 2 for grant grant-capacity-history",
    );
    assert.deepEqual(postgres.afterInvalidCancel, {
      status: "approved",
      version: 4,
      currentResolutionRevision: 1,
      revisions: [1],
      activeReservations: [
        {
          revision: 1,
          lineId: "1",
          quantity: "3",
          status: "active",
          releasedAt: null,
        },
      ],
    });
    assert.deepEqual(postgres.afterInvalidRevision, postgres.afterInvalidCancel);
    assert.equal(postgres.backdatedAfter.status, "inReview");
    assert.equal(postgres.backdatedAfter.version, 3);
    assert.equal(postgres.backdatedAfter.currentResolutionRevision, 1);
    assert.deepEqual(postgres.backdatedAfter.activeReservations, []);
    assert.deepEqual(postgres.coverageBackdated, {
      granted: "5",
      pending: "0",
      reserved: "5",
      transferred: "0",
      terminated: "0",
      available: "0",
    });
    assert.equal(postgres.coverageAfterRelease.reserved, "2");
    assert.equal(postgres.coverageAfterRelease.available, "3");
  });
});

async function capacityHistoryScenario(store) {
  const ctx = commandsFor(store);
  const grant = await seedGrant(ctx, { grantId: "grant-capacity-history" });
  const first = await openReviewed(ctx, grant.id, "3", "claim-cap-a", "open-cap-a");
  await ctx.claims.reviseResolution(
    reviseInput(first.id, 2, [line("repair", "3")], { idempotencyKey: "res-cap-a-v1" }),
  );
  const second = await openReviewed(ctx, grant.id, "3", "claim-cap-b", "open-cap-b");
  await ctx.claims.reviseResolution(
    reviseInput(second.id, 2, [line("repair", "3")], { idempotencyKey: "res-cap-b-v1" }),
  );
  const third = await openReviewed(ctx, grant.id, "2", "claim-cap-c", "open-cap-c");
  await ctx.claims.reviseResolution(
    reviseInput(third.id, 2, [line("repair", "2")], { idempotencyKey: "res-cap-c-v1" }),
  );
  await ctx.claims.approveClaim({
    claimId: first.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-cap-a",
  });
  const snapshot = async (claimId) => {
    const claim = await ctx.claimQueries.getClaim(claimId);
    return {
      status: claim.status,
      version: claim.version,
      currentResolutionRevision: claim.currentResolutionRevision,
      revisions: (await ctx.claimQueries.listResolutionRevisions(claimId)).map(
        (item) => item.revision,
      ),
      activeReservations: (
        await store.claims.listActiveReservationsByClaim(ClaimId.from(claimId))
      ).map((item) => ({
        revision: item.revision,
        lineId: item.lineId,
        quantity: item.quantity.toDecimal(),
        status: item.status,
        releasedAt: item.releasedAt?.toISOString() ?? null,
      })),
    };
  };
  const invalidCancel = await rejection(
    ctx.claims.cancelClaim({
      claimId: first.id,
      expectedVersion: 4,
      actorId: "actor-cancel",
      reason: "Retroactivo",
      at: "2026-03-11T10:00:00.000Z",
      idempotencyKey: "cancel-cap-a-invalid",
    }),
  );
  const afterInvalidCancel = await snapshot(first.id);
  const invalidRevision = await rejection(
    ctx.claims.reviseResolution(
      reviseInput(
        first.id,
        4,
        [line("repair", "2"), line("reject", "1", { description: "Ajuste" })],
        { recordedAt: "2026-03-11T10:00:00.000Z", idempotencyKey: "res-cap-a-invalid" },
      ),
    ),
  );
  const afterInvalidRevision = await snapshot(first.id);
  await ctx.claims.cancelClaim({
    claimId: first.id,
    expectedVersion: 4,
    actorId: "actor-cancel",
    reason: "Desistimiento",
    at: "2026-03-15T10:00:00.000Z",
    idempotencyKey: "cancel-cap-a",
  });

  const backdatedRejected = await rejection(
    ctx.claims.approveClaim({
      claimId: second.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-13T10:00:00.000Z",
      idempotencyKey: "approve-cap-b",
    }),
  );
  const backdatedAfter = await snapshot(second.id);

  await ctx.claims.approveClaim({
    claimId: third.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-13T10:00:00.000Z",
    idempotencyKey: "approve-cap-c",
  });
  const coverageBackdated = (
    await ctx.grantQueries.getCoverage({ grantId: grant.id, at: "2026-03-13T10:00:00.000Z" })
  ).balance;
  const coverageAfterRelease = (
    await ctx.grantQueries.getCoverage({ grantId: grant.id, at: "2026-03-15T10:00:00.000Z" })
  ).balance;
  return {
    invalidCancel,
    afterInvalidCancel,
    invalidRevision,
    afterInvalidRevision,
    backdatedRejected,
    backdatedAfter,
    coverageBackdated,
    coverageAfterRelease,
    reservations: (await store.claims.listReservationsByGrant(GrantId.from(grant.id))).map(
      reservationView,
    ),
  };
}

test("resolutions repository: concurrent backdated approvals respect historical reservations", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store);
    const grant = await seedGrant(ctx, { grantId: "grant-race-backdated" });
    const first = await openReviewed(ctx, grant.id, "3", "claim-race-back-a", "open-race-back-a");
    await ctx.claims.reviseResolution(
      reviseInput(first.id, 2, [line("repair", "3")], { idempotencyKey: "res-race-back-a" }),
    );
    await ctx.claims.approveClaim({
      claimId: first.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-12T10:00:00.000Z",
      idempotencyKey: "approve-race-back-a",
    });
    await ctx.claims.cancelClaim({
      claimId: first.id,
      expectedVersion: 4,
      actorId: "actor-cancel",
      reason: "Desistimiento",
      at: "2026-03-15T10:00:00.000Z",
      idempotencyKey: "cancel-race-back-a",
    });
    const second = await openReviewed(ctx, grant.id, "2", "claim-race-back-b", "open-race-back-b");
    const third = await openReviewed(ctx, grant.id, "1", "claim-race-back-c", "open-race-back-c");
    await ctx.claims.reviseResolution(
      reviseInput(second.id, 2, [line("repair", "2")], { idempotencyKey: "res-race-back-b" }),
    );
    await ctx.claims.reviseResolution(
      reviseInput(third.id, 2, [line("repair", "1")], { idempotencyKey: "res-race-back-c" }),
    );
    const results = await Promise.allSettled([
      ctx.claims.approveClaim({
        claimId: second.id,
        expectedVersion: 3,
        actorId: "actor-approve",
        at: "2026-03-13T10:00:00.000Z",
        idempotencyKey: "approve-race-back-b",
      }),
      ctx.claims.approveClaim({
        claimId: third.id,
        expectedVersion: 3,
        actorId: "actor-approve",
        at: "2026-03-13T10:00:00.000Z",
        idempotencyKey: "approve-race-back-c",
      }),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason instanceof ClaimApplicationError, true);
    assert.equal(rejected[0].reason.name, "ClaimInsufficientCoverageError");
    const claims = await ctx.claimQueries.listClaims({ grantId: grant.id });
    assert.deepEqual(claims.map((claim) => claim.status).toSorted(), [
      "approved",
      "cancelled",
      "inReview",
    ]);
    const reservations = await store.claims.listReservationsByGrant(GrantId.from(grant.id));
    assert.equal(reservations.length, 2);
    assert.equal(reservations.filter((item) => item.status === "active").length, 1);
    assert.equal(reservations.filter((item) => item.status === "released").length, 1);
    const winner = claims.find((claim) => claim.status === "approved");
    assert.ok(winner);
    const winnerReservation = reservations.find(
      (item) => item.status === "active" && item.claimId.value === winner.id,
    );
    assert.ok(winnerReservation);
    assert.equal(winnerReservation.releasedAt, undefined);
    const historicalCoverage = (
      await ctx.grantQueries.getCoverage({ grantId: grant.id, at: "2026-03-13T10:00:00.000Z" })
    ).balance;
    assert.equal(
      historicalCoverage.reserved,
      winnerReservation.quantity.toDecimal() === "2" ? "5" : "4",
    );
    assert.equal(
      historicalCoverage.available,
      winnerReservation.quantity.toDecimal() === "2" ? "0" : "1",
    );
  });
});

test("resolutions repository: late authorized expired claims reserve historical invoice coverage", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store);
    await ctx.policies.createPolicy(
      policyInput({
        id: "policy-late",
        startsOn: "invoice",
        term: { length: 1, unit: "month" },
      }),
    );
    await ctx.policies.createPolicySnapshot({ policyId: "policy-late", tracking: "quantity" });
    const grant = await ctx.grants.registerGrant({
      id: "grant-late",
      direction: "issued",
      subject: quantitySubject("10"),
      counterpartyId: "counterparty-resolution",
      snapshot: {
        source: "policy",
        policyId: "policy-late",
        policyVersion: 1,
        tracking: "quantity",
      },
      sourceFact: {
        producer: "billing",
        factKind: "product-delivery",
        factId: "fact-late",
        sourceDocumentId: "doc-fact-late",
        sourceLineId: "line-fact-late",
      },
      recordedAt: "2026-01-01T00:00:00.000Z",
    });
    for (const slice of [
      {
        factId: "slice-late-4",
        quantity: "4",
        occurredAt: "2026-04-05T00:00:00.000Z",
        recordedAt: "2026-04-05T01:00:00.000Z",
      },
      {
        factId: "slice-late-6",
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
    const opened = await ctx.claims.openClaim({
      id: "claim-late",
      grantId: grant.id,
      counterpartyId: "counterparty-resolution",
      quantity: "10",
      description: "Tardia autorizada",
      evidence: [
        {
          documentId: "doc-late-auth",
          kind: "purchase-proof",
          addedAt: "2026-05-10T09:00:00.000Z",
          actorId: "actor-open",
        },
      ],
      externalAuthorization: {
        reference: "host-late-auth",
        reason: "Apertura tardia autorizada",
        evidenceDocumentId: "doc-late-auth",
      },
      actorId: "actor-open",
      openedAt: "2026-05-10T10:00:00.000Z",
      idempotencyKey: "open-late",
    });
    await ctx.claims.startClaimReview({
      claimId: opened.id,
      expectedVersion: 1,
      actorId: "actor-review",
      idempotencyKey: "review-late",
    });
    await ctx.claims.reviseResolution(
      reviseInput(opened.id, 2, [line("repair", "10")], {
        recordedAt: "2026-05-10T12:00:00.000Z",
        idempotencyKey: "res-late",
      }),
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
});

test("resolutions repository: concurrent approvals on the same grant reserve once", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store);
    const grant = await seedGrant(ctx, { grantId: "grant-race" });
    const claimA = await openReviewed(ctx, grant.id, "3", "claim-a", "open-a");
    const claimB = await openReviewed(ctx, grant.id, "3", "claim-b", "open-b");
    await ctx.claims.reviseResolution(
      reviseInput(claimA.id, 2, [line("repair", "3")], { idempotencyKey: "res-a" }),
    );
    await ctx.claims.reviseResolution(
      reviseInput(claimB.id, 2, [line("repair", "3")], { idempotencyKey: "res-b" }),
    );
    const results = await Promise.allSettled([
      ctx.claims.approveClaim({
        claimId: claimA.id,
        expectedVersion: 3,
        actorId: "actor-approve-a",
        at: "2026-03-12T10:00:00.000Z",
        idempotencyKey: "approve-race-a",
      }),
      ctx.claims.approveClaim({
        claimId: claimB.id,
        expectedVersion: 3,
        actorId: "actor-approve-b",
        at: "2026-03-12T10:00:00.000Z",
        idempotencyKey: "approve-race-b",
      }),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason instanceof ClaimApplicationError, true);
    assert.equal(rejected[0].reason.name, "ClaimInsufficientCoverageError");
    const active = await store.claims.listActiveReservationsByGrant(GrantId.from(grant.id));
    assert.equal(active.length, 1);
    assert.equal(active[0].quantity.toDecimal(), "3");
    const coverage = await ctx.grantQueries.getCoverage({
      grantId: grant.id,
      at: "2026-03-12T10:00:00.000Z",
    });
    assert.equal(coverage.balance.reserved, "3");
    assert.equal(coverage.balance.available, "2");
    const claims = await ctx.claimQueries.listClaims({ grantId: grant.id });
    assert.deepEqual(claims.map((claim) => claim.status).toSorted(), ["approved", "inReview"]);
    const outbox = await _admin.query(
      `select distinct topic from warranty.outbox_message
        where company_id = 'company-a'
          and (topic like 'warranty.claim%' or topic like 'warranty.resolution%')
        order by topic`,
    );
    assert.deepEqual(
      outbox.rows.map((row) => row.topic),
      ["warranty.claim-approved", "warranty.claim-opened", "warranty.resolution-revised"],
    );
  });
});

test("resolutions repository: concurrent revision and cancel serialize with one winner", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store);
    const grant = await seedGrant(ctx, { grantId: "grant-race-cancel" });
    const claim = await openReviewed(ctx, grant.id, "3", "claim-race", "open-race");
    await ctx.claims.reviseResolution(
      reviseInput(claim.id, 2, [line("repair", "3")], { idempotencyKey: "res-race-v1" }),
    );
    await ctx.claims.approveClaim({
      claimId: claim.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-12T10:00:00.000Z",
      idempotencyKey: "approve-race",
    });

    const results = await Promise.allSettled([
      ctx.claims.reviseResolution(
        reviseInput(
          claim.id,
          4,
          [line("repair", "2"), line("reject", "1", { description: "Parte" })],
          {
            recordedAt: "2026-03-13T10:00:00.000Z",
            idempotencyKey: "res-race-v2",
          },
        ),
      ),
      ctx.claims.cancelClaim({
        claimId: claim.id,
        expectedVersion: 4,
        actorId: "actor-cancel",
        reason: "Carrera",
        at: "2026-03-13T10:00:00.000Z",
        idempotencyKey: "cancel-race",
      }),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason instanceof ClaimApplicationError, true);
    assert.equal(rejected[0].reason.name, "ClaimVersionConflictError");

    const stored = await ctx.claimQueries.getClaim(claim.id);
    const active = await store.claims.listActiveReservationsByClaim(ClaimId.from(claim.id));
    const all = await store.claims.listReservationsByGrant(GrantId.from(grant.id));
    if (stored.status === "cancelled") {
      assert.equal(stored.version, 5);
      assert.equal(stored.currentResolutionRevision, 1);
      assert.deepEqual(active, []);
      assert.deepEqual(
        all.map((item) => [item.revision, item.status]),
        [[1, "released"]],
      );
    } else {
      assert.equal(stored.status, "approved");
      assert.equal(stored.version, 5);
      assert.equal(stored.currentResolutionRevision, 2);
      assert.deepEqual(
        active.map((item) => [item.revision, item.lineId, item.quantity.toDecimal()]),
        [[2, "1", "2"]],
      );
      assert.deepEqual(
        all.map((item) => [item.revision, item.lineId, item.status]),
        [
          [1, "1", "released"],
          [2, "1", "active"],
        ],
      );
    }
    const coverage = await ctx.grantQueries.getCoverage({
      grantId: grant.id,
      at: "2026-03-13T10:05:00.000Z",
    });
    if (stored.status === "cancelled") {
      assert.equal(coverage.balance.reserved, "0");
      assert.equal(coverage.balance.available, "5");
    } else {
      assert.equal(coverage.balance.reserved, "2");
      assert.equal(coverage.balance.available, "3");
    }
  });
});

test("resolutions constraints: immutability, checks, pointers, RLS and cross-company isolation", async () => {
  await withDatabase(
    async (admin, app) => {
      const scopeA = new CompanyScope("company-a", "actor-1");
      const scopeB = new CompanyScope("company-b", "actor-1");
      const storeA = new PostgresWarrantyPolicyStore(app, scopeA);
      const storeB = new PostgresWarrantyPolicyStore(app, scopeB);
      const ctxA = commandsFor(storeA);
      const ctxB = commandsFor(storeB);
      const grantA = await seedGrant(ctxA, {
        policyId: "policy-ca",
        grantId: "grant-ca",
      });
      const grantB = await seedGrant(ctxB, {
        policyId: "policy-cb",
        grantId: "grant-cb",
      });
      const grantA2 = await seedGrant(ctxA, {
        policyId: "policy-ca2",
        grantId: "grant-ca2",
      });
      const claimA = await openReviewed(ctxA, grantA.id, "3", "claim-ca", "open-ca");
      await ctxA.claims.reviseResolution(
        reviseInput(claimA.id, 2, [line("repair", "3")], { idempotencyKey: "res-ca-v1" }),
      );
      await ctxA.claims.approveClaim({
        claimId: claimA.id,
        expectedVersion: 3,
        actorId: "actor-approve",
        at: "2026-03-12T10:00:00.000Z",
        idempotencyKey: "approve-ca",
      });
      const claimB = await openReviewed(ctxB, grantB.id, "1", "claim-cb", "open-cb");
      await ctxB.claims.reviseResolution(
        reviseInput(claimB.id, 2, [line("repair", "1")], { idempotencyKey: "res-cb-v1" }),
      );
      const claimC = await openReviewed(ctxA, grantA.id, "1", "claim-cc", "open-cc");
      await ctxA.claims.reviseResolution(
        reviseInput(claimC.id, 2, [line("repair", "1")], { idempotencyKey: "res-cc-v1" }),
      );

      const client = await app.connect();
      try {
        await client.query("begin");
        await client.query("select set_config('app.company_id', $1, true)", ["company-a"]);
        const expectSqlError = async (sql, values, predicate) => {
          await client.query("savepoint expected_error");
          try {
            await assert.rejects(client.query(sql, values), predicate);
          } finally {
            await client.query("rollback to savepoint expected_error");
          }
        };

        await expectSqlError(
          `update warranty.claim_resolution_revisions set reason = 'cambiado'
            where company_id = 'company-a' and claim_id = $1 and revision = 1`,
          [claimA.id],
          (error) => error.code === "55000",
        );
        await expectSqlError(
          `delete from warranty.claim_resolution_revisions
            where company_id = 'company-a' and claim_id = $1 and revision = 1`,
          [claimA.id],
          (error) => error.code === "55000",
        );
        await expectSqlError(
          `update warranty.claim_resolution_lines set quantity = '1'
            where company_id = 'company-a' and claim_id = $1 and revision = 1`,
          [claimA.id],
          (error) => error.code === "55000",
        );
        await expectSqlError(
          `delete from warranty.claim_resolution_lines
            where company_id = 'company-a' and claim_id = $1 and revision = 1`,
          [claimA.id],
          (error) => error.code === "55000",
        );
        await expectSqlError(
          `update warranty.claim_resolutions set current_revision = 1
            where company_id = 'company-a' and claim_id = $1`,
          [claimA.id],
          (error) => error.code === "23514",
        );
        await expectSqlError(
          `delete from warranty.claim_resolutions
            where company_id = 'company-a' and claim_id = $1`,
          [claimA.id],
          (error) => error.code === "55000",
        );
        await expectSqlError(
          `update warranty.grant_coverage_reservations set quantity = '1'
            where company_id = 'company-a' and claim_id = $1`,
          [claimA.id],
          (error) => error.code === "55000",
        );
        await expectSqlError(
          `delete from warranty.grant_coverage_reservations
            where company_id = 'company-a' and claim_id = $1`,
          [claimA.id],
          (error) => error.code === "55000",
        );
        await expectSqlError(
          `update warranty.grant_coverage_reservations set status = 'released', released_at = now()
            where company_id = 'company-a' and claim_id = $1`,
          [claimA.id],
          (error) => error.code === "23514",
        );
        await expectSqlError(
          `update warranty.grant_coverage_reservations
              set status = 'released', released_at = created_at - interval '1 second',
                  released_actor_id = 'actor', release_reason = 'invertida'
            where company_id = 'company-a' and claim_id = $1`,
          [claimA.id],
          (error) => error.code === "23514",
        );
        await expectSqlError(
          `insert into warranty.grant_coverage_reservations
             (company_id, grant_id, claim_id, revision, line_id, quantity, status, created_at,
              released_at, released_actor_id, release_reason)
           values ('company-a', $1, $2, 1, '1', '1', 'released',
                   '2026-03-12T10:00:00.000Z', '2026-03-12T09:59:59.000Z', 'actor', 'invertida')`,
          [grantA.id, claimC.id],
          (error) =>
            error.code === "23514" && /released_at|release_time/i.test(error.message ?? ""),
        );
        await client.query(
          `update warranty.grant_coverage_reservations
              set status = 'released', released_at = now(), released_actor_id = 'actor',
                  release_reason = 'manual'
            where company_id = 'company-a' and claim_id = $1`,
          [claimA.id],
        );
        await expectSqlError(
          `update warranty.grant_coverage_reservations set status = 'active', released_at = null,
                  released_actor_id = null, release_reason = null
            where company_id = 'company-a' and claim_id = $1`,
          [claimA.id],
          (error) => error.code === "55000",
        );

        await expectSqlError(
          `insert into warranty.claim_resolution_revisions
             (company_id, claim_id, revision, line_count, actor_id, reason, recorded_at)
           values ('company-a', $1, 1, 1, 'actor', 'reason', now())`,
          [claimA.id],
          (error) => error.code === "23505",
        );
        await expectSqlError(
          `insert into warranty.claim_resolution_revisions
             (company_id, claim_id, revision, line_count, actor_id, reason, recorded_at)
           values ('company-a', $1, 2, 0, 'actor', 'reason', now())`,
          [claimA.id],
          (error) =>
            error.code === "23514" &&
            error.constraint === "claim_resolution_revisions_line_count_check",
        );
        await expectSqlError(
          `insert into warranty.claim_resolution_lines
             (company_id, claim_id, revision, line_id, kind, quantity, effect, description)
           values ('company-a', $1, 1, 'extra', 'repair', '1', 'preserve', null)`,
          [claimA.id],
          (error) =>
            error.code === "55000" && /immutable|complete|lines/i.test(error.message ?? ""),
        );
        await expectSqlError(
          `insert into warranty.grant_coverage_reservations
             (company_id, grant_id, claim_id, revision, line_id, quantity, status, created_at)
           values ('company-a', $1, $2, 1, '1', '1', 'active', now())`,
          [grantA2.id, claimC.id],
          (error) =>
            error.code === "23503" && error.constraint === "grant_coverage_reservations_claim_fk",
        );
        await client.query(
          `insert into warranty.claim_resolution_revisions
             (company_id, claim_id, revision, line_count, actor_id, reason, recorded_at)
           values ('company-a', $1, 2, 10, 'actor', 'reason', now())`,
          [claimA.id],
        );
        await expectSqlError(
          `insert into warranty.claim_resolution_lines
             (company_id, claim_id, revision, line_id, kind, quantity, effect, description)
           values ('company-a', $1, 2, '9', 'unknown', '1', 'preserve', null)`,
          [claimA.id],
          (error) => error.code === "23514",
        );
        await expectSqlError(
          `insert into warranty.claim_resolution_lines
             (company_id, claim_id, revision, line_id, kind, quantity, effect, description)
           values ('company-a', $1, 2, '9', 'repair', '1', 'transfer', null)`,
          [claimA.id],
          (error) => error.code === "23514",
        );
        await expectSqlError(
          `insert into warranty.claim_resolution_lines
             (company_id, claim_id, revision, line_id, kind, quantity, effect, description)
           values ('company-a', $1, 2, '9', 'repair', '0', 'preserve', null)`,
          [claimA.id],
          (error) => error.code === "23514",
        );
        await expectSqlError(
          `insert into warranty.claim_resolution_lines
             (company_id, claim_id, revision, line_id, kind, quantity, effect, description)
           values ('company-a', $1, 2, '9', 'reject', '1', 'preserve', null)`,
          [claimA.id],
          (error) => error.code === "23514",
        );
        await expectSqlError(
          `insert into warranty.claim_resolution_lines
             (company_id, claim_id, revision, line_id, kind, quantity, effect, description)
           values ('company-a', $1, 2, '9', 'other', '1', 'preserve', null)`,
          [claimA.id],
          (error) => error.code === "23514",
        );
        await expectSqlError(
          `insert into warranty.grant_coverage_reservations
             (company_id, grant_id, claim_id, revision, line_id, quantity, status, created_at)
           values ('company-a', $1, $2, 1, '1', '3', 'active', now())`,
          [grantA.id, claimA.id],
          (error) => error.code === "23505",
        );
        await expectSqlError(
          `insert into warranty.grant_coverage_reservations
             (company_id, grant_id, claim_id, revision, line_id, quantity, status, created_at)
           values ('company-a', $1, $2, 1, '1', '1', 'active', now())`,
          [grantB.id, claimB.id],
          (error) => error.code === "23503" || error.code === "42501",
        );
        await client.query("rollback");
      } finally {
        client.release();
      }

      const probe = await app.connect();
      try {
        for (const table of [
          "claim_resolutions",
          "claim_resolution_revisions",
          "claim_resolution_lines",
          "grant_coverage_reservations",
        ]) {
          const counted = await probe.query(`select count(*)::int as count from warranty.${table}`);
          assert.equal(counted.rows[0].count, 0, `${table} without context`);
        }
        await assert.rejects(
          probe.query(
            `insert into warranty.claim_resolution_revisions
               (company_id, claim_id, revision, line_count, actor_id, reason, recorded_at)
             values ('company-a', $1, 1, 1, 'actor', 'reason', now())`,
            [claimA.id],
          ),
          (error) => {
            assert.equal(error.code, "42501");
            return true;
          },
        );
      } finally {
        probe.release();
      }

      const cross = await app.connect();
      try {
        await cross.query("begin");
        await cross.query("select set_config('app.company_id', $1, true)", ["company-a"]);
        await cross.query("savepoint expected_error");
        await assert.rejects(
          cross.query(
            `insert into warranty.claim_resolution_revisions
               (company_id, claim_id, revision, line_count, actor_id, reason, recorded_at)
             values ('company-b', $1, 1, 1, 'actor', 'reason', now())`,
            [claimA.id],
          ),
          (error) => {
            assert.equal(error.code, "42501");
            return true;
          },
        );
        await cross.query("rollback to savepoint expected_error");
        await cross.query("rollback");
      } finally {
        cross.release();
      }

      const role = await admin.query(
        "select rolbypassrls, rolsuper from pg_roles where rolname = $1",
        [appRole],
      );
      assert.equal(role.rows[0].rolbypassrls, false);
      assert.equal(role.rows[0].rolsuper, false);
      for (const table of [
        "claim_resolutions",
        "claim_resolution_revisions",
        "claim_resolution_lines",
        "grant_coverage_reservations",
      ]) {
        const owner = await admin.query(
          "select tableowner from pg_tables where schemaname = 'warranty' and tablename = $1",
          [table],
        );
        assert.notEqual(owner.rows[0].tableowner, appRole);
      }
    },
    { max: 1 },
  );
});

function countingPool(pool, statements) {
  const wrapped = new WeakSet();
  return {
    async connect() {
      const client = await pool.connect();
      if (!wrapped.has(client)) {
        wrapped.add(client);
        const originalQuery = client.query.bind(client);
        client.query = (...args) => {
          const sql = typeof args[0] === "string" ? args[0] : args[0]?.text;
          if (typeof sql === "string") statements.push(sql.trim().toLowerCase());
          return originalQuery(...args);
        };
      }
      return client;
    },
  };
}

test("resolutions repository: cancelGrant blocks reservations, rolls back rejection and succeeds after release", async () => {
  await withDatabase(async (admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store);
    const grant = await seedGrant(ctx, {
      grantId: "grant-cancel-reservations-pg",
      policyId: "policy-cancel-reservations-pg",
    });
    const claim = await openReviewed(
      ctx,
      grant.id,
      "4",
      "claim-cancel-reservations-pg",
      "open-cancel-reservations-pg",
    );
    await ctx.claims.reviseResolution(
      reviseInput(claim.id, 2, [line("repair", "4")], {
        recordedAt: "2026-03-11T10:00:00.000Z",
        idempotencyKey: "res-cancel-reservations-pg",
      }),
    );
    await ctx.claims.approveClaim({
      claimId: claim.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-13T10:00:00.000Z",
      idempotencyKey: "approve-cancel-reservations-pg",
    });

    const blocked = await rejection(
      ctx.grants.cancelGrant({
        grantId: grant.id,
        actorId: "actor-cancel-grant",
        reason: "Anulacion",
        idempotencyKey: "cancel-grant-pg-after-release",
        recordedAt: "2026-03-14T10:00:00.000Z",
      }),
    );
    assert.equal(blocked.name, "GrantCancellationBlockedByReservationsError");
    const stillActive = await ctx.grantQueries.getCoverage({
      grantId: grant.id,
      at: "2026-03-14T10:00:00.000Z",
    });
    assert.equal(stillActive.status, "active");
    assert.equal(stillActive.history.cancellation, undefined);
    const countsBefore = await admin.query(
      `select
         (select count(*)::int from warranty.grant_cancellations where grant_id = $1) as cancellations,
         (select count(*)::int from warranty.outbox_message
           where aggregate_id = $1 and topic = 'warranty.grant-cancelled') as events`,
      [grant.id],
    );
    assert.deepEqual(countsBefore.rows[0], { cancellations: 0, events: 0 });

    await ctx.claims.cancelClaim({
      claimId: claim.id,
      expectedVersion: 4,
      actorId: "actor-cancel-claim",
      reason: "Desistimiento",
      at: "2026-03-15T10:00:00.000Z",
      idempotencyKey: "cancel-claim-reservations-pg",
    });
    const cancelled = await ctx.grants.cancelGrant({
      grantId: grant.id,
      actorId: "actor-cancel-grant",
      reason: "Anulacion",
      idempotencyKey: "cancel-grant-pg-after-release",
      recordedAt: "2026-03-15T10:00:00.000Z",
    });
    assert.equal(cancelled.status, "cancelled");
    const countsAfter = await admin.query(
      `select
         (select count(*)::int from warranty.grant_cancellations where grant_id = $1) as cancellations,
         (select count(*)::int from warranty.outbox_message
           where aggregate_id = $1 and topic = 'warranty.grant-cancelled') as events`,
      [grant.id],
    );
    assert.deepEqual(countsAfter.rows[0], { cancellations: 1, events: 1 });
  });
});

test("resolutions repository: concurrent cancelGrant and approve serialize on the grant lock", async () => {
  await withDatabase(async (admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store);
    const grant = await seedGrant(ctx, {
      grantId: "grant-cancel-race-pg",
      policyId: "policy-cancel-race-pg",
    });
    const claim = await openReviewed(
      ctx,
      grant.id,
      "3",
      "claim-cancel-race-pg",
      "open-cancel-race-pg",
    );
    await ctx.claims.reviseResolution(
      reviseInput(claim.id, 2, [line("repair", "3")], {
        recordedAt: "2026-03-11T10:00:00.000Z",
        idempotencyKey: "res-cancel-race-pg",
      }),
    );
    const results = await Promise.allSettled([
      ctx.claims.approveClaim({
        claimId: claim.id,
        expectedVersion: 3,
        actorId: "actor-approve",
        at: "2026-03-12T10:00:00.000Z",
        idempotencyKey: "approve-cancel-race-pg",
      }),
      ctx.grants.cancelGrant({
        grantId: grant.id,
        actorId: "actor-cancel-grant",
        reason: "Anulacion",
        idempotencyKey: "cancel-cancel-race-pg",
        recordedAt: "2026-03-12T10:00:00.000Z",
      }),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason instanceof Error, true);
    const stored = await ctx.claimQueries.getClaim(claim.id);
    const coverage = await ctx.grantQueries.getCoverage({
      grantId: grant.id,
      at: "2026-03-12T10:00:00.000Z",
    });
    const events = await admin.query(
      `select count(*)::int as count from warranty.outbox_message
        where aggregate_id = $1 and topic = 'warranty.grant-cancelled'`,
      [grant.id],
    );
    if (stored.status === "approved") {
      assert.equal(rejected[0].reason.name, "GrantCancellationBlockedByReservationsError");
      assert.equal(coverage.status, "active");
      assert.equal(coverage.balance.reserved, "3");
      assert.equal(events.rows[0].count, 0);
      const active = await store.claims.listActiveReservationsByClaim(ClaimId.from(claim.id));
      assert.equal(active.length, 1);
    } else {
      assert.equal(stored.status, "inReview");
      assert.equal(rejected[0].reason.name, "ClaimGrantCancelledError");
      assert.equal(coverage.status, "cancelled");
      assert.equal(coverage.balance.reserved, "0");
      assert.equal(events.rows[0].count, 1);
      assert.deepEqual(
        await store.claims.listActiveReservationsByClaim(ClaimId.from(claim.id)),
        [],
      );
    }
  });
});

test("resolutions repository: openClaim subtracts reservations for active and late invoice grants", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store);
    const grant = await seedGrant(ctx, {
      grantId: "grant-open-capacity-pg",
      policyId: "policy-open-capacity-pg",
    });
    const first = await openReviewed(
      ctx,
      grant.id,
      "3",
      "claim-open-capacity-pg",
      "open-open-capacity-pg",
    );
    await ctx.claims.reviseResolution(
      reviseInput(first.id, 2, [line("repair", "3")], {
        recordedAt: "2026-03-11T10:00:00.000Z",
        idempotencyKey: "res-open-capacity-pg",
      }),
    );
    await ctx.claims.approveClaim({
      claimId: first.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-12T10:00:00.000Z",
      idempotencyKey: "approve-open-capacity-pg",
    });
    const rejected = await rejection(
      ctx.claims.openClaim({
        id: "claim-open-capacity-over-pg",
        grantId: grant.id,
        counterpartyId: "counterparty-resolution",
        quantity: "3",
        description: "Falla de motor",
        actorId: "actor-open",
        openedAt: "2026-03-13T10:00:00.000Z",
        idempotencyKey: "open-over-capacity-pg",
      }),
    );
    assert.equal(rejected.name, "ClaimInsufficientCoverageError");
    assert.equal(
      rejected.message,
      `claim quantity 3 exceeds available coverage 2 for grant ${grant.id}`,
    );
    const accepted = await ctx.claims.openClaim({
      id: "claim-open-capacity-fit-pg",
      grantId: grant.id,
      counterpartyId: "counterparty-resolution",
      quantity: "2",
      description: "Falla de motor",
      actorId: "actor-open",
      openedAt: "2026-03-13T10:00:00.000Z",
      idempotencyKey: "open-fit-capacity-pg",
    });
    assert.equal(accepted.status, "open");
    assert.equal((await store.claims.listReservationsByGrant(GrantId.from(grant.id))).length, 1);

    await ctx.policies.createPolicy(
      policyInput({
        id: "policy-open-late-pg",
        startsOn: "invoice",
        term: { length: 1, unit: "month" },
      }),
    );
    await ctx.policies.createPolicySnapshot({
      policyId: "policy-open-late-pg",
      tracking: "quantity",
    });
    const lateGrant = await ctx.grants.registerGrant({
      id: "grant-open-late-pg",
      direction: "issued",
      subject: quantitySubject("10"),
      counterpartyId: "counterparty-resolution",
      snapshot: {
        source: "policy",
        policyId: "policy-open-late-pg",
        policyVersion: 1,
        tracking: "quantity",
      },
      sourceFact: {
        producer: "billing",
        factKind: "product-delivery",
        factId: "fact-open-late-pg",
        sourceDocumentId: "doc-open-late-pg",
        sourceLineId: "line-open-late-pg",
      },
      recordedAt: "2026-01-01T00:00:00.000Z",
    });
    for (const slice of [
      {
        factId: "slice-open-late-pg-4",
        quantity: "4",
        occurredAt: "2026-04-05T00:00:00.000Z",
        recordedAt: "2026-04-05T01:00:00.000Z",
      },
      {
        factId: "slice-open-late-pg-6",
        quantity: "6",
        occurredAt: "2026-04-06T00:00:00.000Z",
        recordedAt: "2026-04-06T01:00:00.000Z",
      },
    ]) {
      await ctx.grants.activateFromInvoiceFact({
        grantId: lateGrant.id,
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
      reference: "host-open-late-pg-auth",
      reason: "Apertura tardia autorizada",
      evidenceDocumentId: "doc-open-late-pg-auth",
    };
    const lateFirst = await ctx.claims.openClaim({
      id: "claim-open-late-first-pg",
      grantId: lateGrant.id,
      counterpartyId: "counterparty-resolution",
      quantity: "6",
      description: "Tardia",
      evidence: [
        {
          documentId: "doc-open-late-pg-auth",
          kind: "purchase-proof",
          addedAt: "2026-05-10T09:00:00.000Z",
          actorId: "actor-open",
        },
      ],
      externalAuthorization: authorization,
      actorId: "actor-open",
      openedAt: "2026-05-10T10:00:00.000Z",
      idempotencyKey: "open-late-first-pg",
    });
    await ctx.claims.startClaimReview({
      claimId: lateFirst.id,
      expectedVersion: 1,
      actorId: "actor-review",
      idempotencyKey: "review-late-first-pg",
    });
    await ctx.claims.reviseResolution(
      reviseInput(lateFirst.id, 2, [line("repair", "6")], {
        recordedAt: "2026-05-10T12:00:00.000Z",
        idempotencyKey: "res-late-first-pg",
      }),
    );
    await ctx.claims.approveClaim({
      claimId: lateFirst.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-05-11T10:00:00.000Z",
      idempotencyKey: "approve-late-first-pg",
    });
    const lateRejected = await rejection(
      ctx.claims.openClaim({
        id: "claim-open-late-over-pg",
        grantId: lateGrant.id,
        counterpartyId: "counterparty-resolution",
        quantity: "5",
        description: "Tardia",
        evidence: [
          {
            documentId: "doc-open-late-pg-auth",
            kind: "purchase-proof",
            addedAt: "2026-05-12T09:00:00.000Z",
            actorId: "actor-open",
          },
        ],
        externalAuthorization: authorization,
        actorId: "actor-open",
        openedAt: "2026-05-12T10:00:00.000Z",
        idempotencyKey: "open-late-over-pg",
      }),
    );
    assert.equal(lateRejected.name, "ClaimInsufficientCoverageError");
    assert.equal(
      lateRejected.message,
      `claim quantity 5 exceeds available coverage 4 for grant ${lateGrant.id}`,
    );
    const lateAccepted = await ctx.claims.openClaim({
      id: "claim-open-late-fit-pg",
      grantId: lateGrant.id,
      counterpartyId: "counterparty-resolution",
      quantity: "4",
      description: "Tardia",
      evidence: [
        {
          documentId: "doc-open-late-pg-auth",
          kind: "purchase-proof",
          addedAt: "2026-05-12T09:00:00.000Z",
          actorId: "actor-open",
        },
      ],
      externalAuthorization: authorization,
      actorId: "actor-open",
      openedAt: "2026-05-12T10:00:00.000Z",
      idempotencyKey: "open-late-fit-pg",
    });
    assert.equal(lateAccepted.status, "open");
    const lateActive = await store.claims.listActiveReservationsByGrant(GrantId.from(lateGrant.id));
    assert.equal(lateActive.length, 1);
    assert.equal(lateActive[0].quantity.toDecimal(), "6");
  });
});

test("resolutions repository: claim queries read claim and resolution snapshot in one SQL statement", async () => {
  await withDatabase(async (_admin, app) => {
    const scope = new CompanyScope("company-a", "actor-1");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store);
    const grant = await seedGrant(ctx, {
      grantId: "grant-query-snapshot-pg",
      policyId: "policy-query-snapshot-pg",
    });
    const claim = await openReviewed(
      ctx,
      grant.id,
      "3",
      "claim-query-snapshot-pg",
      "open-query-snapshot-pg",
    );
    await ctx.claims.reviseResolution(
      reviseInput(
        claim.id,
        2,
        [line("repair", "1"), line("reject", "2", { description: "Sin cobertura" })],
        { idempotencyKey: "res-query-snapshot-pg" },
      ),
    );
    const snapshot = await store.claims.findByIdWithResolution(ClaimId.from(claim.id));
    assert.equal(snapshot.claim.version, 3);
    assert.equal(snapshot.currentResolution.revision, 1);
    assert.equal(snapshot.currentResolution.lines.length, 2);
    const snapshots = await store.claims.listWithResolution({ grantId: GrantId.from(grant.id) });
    assert.equal(snapshots.length, 1);
    assert.equal(snapshots[0].currentResolution.revision, 1);

    const statements = [];
    const countedStore = new PostgresWarrantyPolicyStore(countingPool(app, statements), scope);
    const countedQueries = new ClaimQueries(countedStore);
    const dataSelects = () =>
      statements.filter((sql) => sql.startsWith("select") && !sql.includes("set_config"));
    statements.length = 0;
    const fetched = await countedQueries.getClaim(claim.id);
    assert.equal(fetched.version, 3);
    assert.equal(fetched.currentResolutionRevision, 1);
    const getSelects = dataSelects();
    assert.equal(getSelects.length, 1);
    assert.match(getSelects[0], /claim_resolutions/);
    assert.match(getSelects[0], /claim_resolution_lines/);
    assert.match(getSelects[0], /jsonb_agg/);

    statements.length = 0;
    const listed = await countedQueries.listClaims({ grantId: grant.id });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].version, 3);
    assert.equal(listed[0].currentResolutionRevision, 1);
    const listSelects = dataSelects();
    assert.equal(listSelects.length, 1);
    assert.match(listSelects[0], /claim_resolutions/);
    assert.match(listSelects[0], /claim_resolution_lines/);
  });
});
