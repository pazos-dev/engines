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
  InMemoryWarrantyPolicyStore,
  PolicyCommands,
  WarrantyExecution,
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
    idempotencyKey: `res-${claimId}-${expectedVersion}`,
    ...overrides,
  };
}

async function seedGrant(ctx, overrides = {}) {
  const policyId = overrides.policyId ?? "policy-exec";
  const grantId = overrides.grantId ?? "grant-exec";
  await ctx.policies.createPolicy(policyInput({ id: policyId }));
  await ctx.policies.createPolicySnapshot({ policyId, tracking: "quantity" });
  return ctx.grants.registerManualGrant({
    id: grantId,
    direction: "issued",
    subject: quantitySubject(overrides.quantity ?? "5"),
    counterpartyId: "counterparty-exec",
    snapshot: { source: "policy", policyId, policyVersion: 1, tracking: "quantity" },
    actorId: "actor-grant",
    reason: "Alta manual",
    idempotencyKey: `manual-${grantId}`,
    recordedAt: "2026-02-01T00:00:00.000Z",
    startsAt: "2026-03-01T00:00:00.000Z",
  });
}

async function openReviewed(ctx, grantId, quantity, id, overrides = {}) {
  const opened = await ctx.claims.openClaim({
    id,
    grantId,
    counterpartyId: "counterparty-exec",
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
    executionId:
      overrides.executionId ??
      `id-${overrides.idempotencyKey ?? `${claimId}-${lineId}-${quantity}`}`,
    ...overrides,
  };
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
  const claim = await openReviewed(ctx, grant.id, "3", "claim-parity");
  await ctx.claims.reviseResolution(
    reviseInput(claim.id, 2, [
      line("repair", "1"),
      line("reject", "1", { description: "No cubierto" }),
      line("refund", "1", { effect: "terminate" }),
    ]),
  );
  await ctx.claims.approveClaim({
    claimId: claim.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-parity",
  });
  const firstExecution = executionInput(claim.id, "1", "1", {
    expectedVersion: 4,
    executionId: "exec-parity-1",
    occurredAt: "2026-03-13T10:00:00.000Z",
    recordedAt: "2026-03-13T10:05:00.000Z",
    idempotencyKey: "exec-parity-1",
  });
  const first = await ctx.claims.confirmExecution(firstExecution);
  const replay = await ctx.claims.confirmExecution(firstExecution);
  const conflict = await rejection(
    ctx.claims.confirmExecution({ ...firstExecution, quantity: "0.5" }),
  );
  const executionsAfterFirst = await ctx.claimQueries.getClaimExecutions(claim.id);
  const reservationsAfterFirst = (
    await store.claims.listReservationsByGrant(GrantId.from(grant.id))
  ).map(reservationView);
  const balanceAfterFirst = (
    await ctx.grantQueries.getCoverage({ grantId: grant.id, at: "2026-03-13T10:05:00.000Z" })
  ).balance;

  await ctx.claims.reviseResolution(
    reviseInput(
      claim.id,
      5,
      [
        line("repair", "2", { lineId: "1" }),
        line("reject", "1", { lineId: "2", description: "No cubierto" }),
      ],
      {
        recordedAt: "2026-03-14T10:00:00.000Z",
        idempotencyKey: "revise-parity-2",
      },
    ),
  );
  const reservationsAfterRevise = (
    await store.claims.listReservationsByGrant(GrantId.from(grant.id))
  ).map(reservationView);
  const balanceAfterRevise = (
    await ctx.grantQueries.getCoverage({ grantId: grant.id, at: "2026-03-14T10:05:00.000Z" })
  ).balance;

  const second = await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "1", {
      expectedVersion: 6,
      executionId: "exec-parity-2",
      occurredAt: "2026-03-15T10:00:00.000Z",
      recordedAt: "2026-03-15T10:05:00.000Z",
      idempotencyKey: "exec-parity-2",
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "wo-parity-second",
      },
    }),
  );
  const executionsAfterSecond = await ctx.claimQueries.getClaimExecutions(claim.id);
  const reservationsAfterSecond = (
    await store.claims.listReservationsByGrant(GrantId.from(grant.id))
  ).map(reservationView);
  const balanceAfterSecond = (
    await ctx.grantQueries.getCoverage({ grantId: grant.id, at: "2026-03-15T10:05:00.000Z" })
  ).balance;

  const terminatedGrant = await seedGrant(ctx, {
    policyId: "policy-terminated",
    grantId: "grant-terminated",
    quantity: "2",
  });
  const terminatedClaim = await openReviewed(ctx, terminatedGrant.id, "2", "claim-terminated");
  await ctx.claims.reviseResolution(
    reviseInput(terminatedClaim.id, 2, [line("refund", "2", { effect: "terminate" })], {
      idempotencyKey: "res-terminated",
    }),
  );
  await ctx.claims.approveClaim({
    claimId: terminatedClaim.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-terminated",
  });
  const terminated = await ctx.claims.confirmExecution(
    executionInput(terminatedClaim.id, "1", "2", {
      expectedVersion: 4,
      occurredAt: "2026-03-16T10:00:00.000Z",
      recordedAt: "2026-03-16T10:05:00.000Z",
      idempotencyKey: "exec-terminated",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-terminated",
      },
    }),
  );
  const terminatedCoverage = await ctx.grantQueries.getCoverage({
    grantId: terminatedGrant.id,
    at: "2026-03-16T10:05:00.000Z",
  });
  const terminatedReservations = (
    await store.claims.listReservationsByGrant(GrantId.from(terminatedGrant.id))
  ).map(reservationView);
  const cancelBlocked = await rejection(
    ctx.grants.cancelGrant({
      grantId: terminatedGrant.id,
      actorId: "actor-cancel",
      reason: "Anular",
      recordedAt: "2026-03-17T10:00:00.000Z",
      idempotencyKey: "cancel-terminated-grant",
    }),
  );

  return {
    first,
    replay,
    conflict,
    executionsAfterFirst,
    reservationsAfterFirst,
    balanceAfterFirst,
    reservationsAfterRevise,
    balanceAfterRevise,
    second,
    executionsAfterSecond,
    reservationsAfterSecond,
    balanceAfterSecond,
    terminated,
    terminatedCoverage: {
      status: terminatedCoverage.status,
      balance: terminatedCoverage.balance,
    },
    terminatedReservations,
    cancelBlocked,
    missingExecutions: await ctx.claimQueries.getClaimExecutions("missing"),
  };
}

test("executions repository: Postgres matches memory for partial executions, revisions and balances", async () => {
  const memory = await parityScenario(
    new InMemoryWarrantyPolicyStore(new CompanyScope("company-a", "actor-1")),
  );
  await withDatabase(async (admin, app) => {
    const postgres = await parityScenario(
      new PostgresWarrantyPolicyStore(app, new CompanyScope("company-a", "actor-1")),
    );
    assert.deepEqual(postgres, memory);
    assert.equal(postgres.conflict.name, "IdempotencyKeyConflictError");
    assert.equal(postgres.terminated.status, "resolved");
    assert.equal(postgres.terminatedCoverage.status, "terminated");
    assert.equal(postgres.cancelBlocked.name, "GrantCancellationBlockedByExecutionsError");
    assert.deepEqual(
      postgres.executionsAfterSecond.map((item) => item.id),
      ["exec-parity-1", "exec-parity-2"],
    );
    assert.deepEqual(
      postgres.terminatedReservations.map((item) => item.status),
      ["consumed"],
    );
    const outbox = await admin.query(
      `select distinct topic from warranty.outbox_message
        where company_id = 'company-a'
          and (topic like 'warranty.claim%' or topic like 'warranty.execution%'
               or topic like 'warranty.resolution%' or topic like 'warranty.coverage%')
        order by topic`,
    );
    assert.deepEqual(
      outbox.rows.map((row) => row.topic),
      [
        "warranty.claim-approved",
        "warranty.claim-opened",
        "warranty.claim-resolved",
        "warranty.coverage-terminated",
        "warranty.execution-confirmed",
        "warranty.resolution-revised",
      ],
    );
  });
});

test("executions repository: concurrent confirmations on one claim let one version win", async () => {
  await withDatabase(async (_admin, app) => {
    const store = new PostgresWarrantyPolicyStore(app, new CompanyScope("company-a", "actor-1"));
    const ctx = commandsFor(store);
    const grant = await seedGrant(ctx, { grantId: "grant-race-version" });
    const claim = await openReviewed(ctx, grant.id, "2", "claim-race-version");
    await ctx.claims.reviseResolution(
      reviseInput(claim.id, 2, [line("repair", "2")], { idempotencyKey: "res-race-version" }),
    );
    await ctx.claims.approveClaim({
      claimId: claim.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-12T10:00:00.000Z",
      idempotencyKey: "approve-race-version",
    });
    const results = await Promise.allSettled([
      ctx.claims.confirmExecution(
        executionInput(claim.id, "1", "1", {
          expectedVersion: 4,
          idempotencyKey: "race-version-a",
          reference: { source: "workorder", resourceType: "work-order", resourceId: "wo-a" },
          recordedAt: "2026-03-13T10:05:00.000Z",
        }),
      ),
      ctx.claims.confirmExecution(
        executionInput(claim.id, "1", "1", {
          expectedVersion: 4,
          idempotencyKey: "race-version-b",
          reference: { source: "workorder", resourceType: "work-order", resourceId: "wo-b" },
          recordedAt: "2026-03-13T10:06:00.000Z",
        }),
      ),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason instanceof ClaimApplicationError, true);
    assert.equal(rejected[0].reason.name, "ClaimVersionConflictError");
    const stored = await ctx.claimQueries.getClaim(claim.id);
    assert.equal(stored.status, "inExecution");
    assert.equal(stored.version, 5);
    assert.equal((await ctx.claimQueries.getClaimExecutions(claim.id)).length, 1);
    const active = await store.claims.listActiveReservationsByClaim(ClaimId.from(claim.id));
    assert.equal(active.length, 1);
    assert.equal(active[0].status, "active");
    const balance = await ctx.grantQueries.getCoverage({
      grantId: grant.id,
      at: "2026-03-13T10:10:00.000Z",
    });
    assert.equal(balance.balance.reserved, "1");
    const loserKey = rejected[0].reason.message.includes("race-version-a")
      ? "race-version-a"
      : "race-version-b";
    const retry = await ctx.claims.confirmExecution(
      executionInput(claim.id, "1", "1", {
        expectedVersion: 5,
        idempotencyKey: loserKey,
        reference: {
          source: "workorder",
          resourceType: "work-order",
          resourceId: `wo-retry-${loserKey}`,
        },
        recordedAt: "2026-03-13T10:07:00.000Z",
      }),
    );
    assert.equal(retry.status, "resolved");
    assert.equal(retry.version, 6);
  });
});

test("executions repository: same business reference across claims is allowed with distinct execution ids", async () => {
  await withDatabase(async (_admin, app) => {
    const store = new PostgresWarrantyPolicyStore(app, new CompanyScope("company-a", "actor-1"));
    const ctx = commandsFor(store);
    const grant = await seedGrant(ctx, { grantId: "grant-race-reference" });
    const claimA = await openReviewed(ctx, grant.id, "1", "claim-race-ref-a");
    const claimB = await openReviewed(ctx, grant.id, "1", "claim-race-ref-b");
    for (const claim of [claimA, claimB]) {
      await ctx.claims.reviseResolution(
        reviseInput(claim.id, 2, [line("repair", "1")], {
          idempotencyKey: `res-${claim.id}`,
        }),
      );
      await ctx.claims.approveClaim({
        claimId: claim.id,
        expectedVersion: 3,
        actorId: "actor-approve",
        at: "2026-03-12T10:00:00.000Z",
        idempotencyKey: `approve-${claim.id}`,
      });
    }
    const sharedReference = {
      source: "workorder",
      resourceType: "work-order",
      resourceId: "wo-shared-race",
    };
    const results = await Promise.allSettled([
      ctx.claims.confirmExecution(
        executionInput(claimA.id, "1", "1", {
          expectedVersion: 4,
          executionId: "race-ref-exec-a",
          idempotencyKey: "race-ref-a",
          reference: sharedReference,
          recordedAt: "2026-03-13T10:05:00.000Z",
        }),
      ),
      ctx.claims.confirmExecution(
        executionInput(claimB.id, "1", "1", {
          expectedVersion: 4,
          executionId: "race-ref-exec-b",
          idempotencyKey: "race-ref-b",
          reference: sharedReference,
          recordedAt: "2026-03-13T10:05:00.000Z",
        }),
      ),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 2);
    assert.equal(results.filter((result) => result.status === "rejected").length, 0);
    const claims = [
      await ctx.claimQueries.getClaim(claimA.id),
      await ctx.claimQueries.getClaim(claimB.id),
    ];
    assert.deepEqual(
      claims.map((claim) => [claim.status, claim.version]),
      [
        ["resolved", 5],
        ["resolved", 5],
      ],
    );
    const executions = await store.claims.listExecutionsByGrant(GrantId.from(grant.id));
    assert.deepEqual(executions.map((execution) => execution.id).toSorted(), [
      "race-ref-exec-a",
      "race-ref-exec-b",
    ]);
    const reservations = await store.claims.listReservationsByGrant(GrantId.from(grant.id));
    assert.deepEqual(
      reservations.map((reservation) => reservation.status),
      ["released", "released"],
    );
  });
});

test("executions repository: work order partials are identified by executionId for replay and conflict", async () => {
  await withDatabase(async (admin, app) => {
    const store = new PostgresWarrantyPolicyStore(app, new CompanyScope("company-a", "actor-1"));
    const ctx = commandsFor(store);
    const grant = await seedGrant(ctx, { grantId: "grant-exec-identity", quantity: "4" });
    const claim = await openReviewed(ctx, grant.id, "4", "claim-exec-identity");
    await ctx.claims.reviseResolution(
      reviseInput(claim.id, 2, [line("repair", "4", { lineId: "1" })], {
        idempotencyKey: "res-exec-identity",
      }),
    );
    await ctx.claims.approveClaim({
      claimId: claim.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-12T10:00:00.000Z",
      idempotencyKey: "approve-exec-identity",
    });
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
    assert.deepEqual([first.status, first.version], ["inExecution", 5]);
    const second = await ctx.claims.confirmExecution(
      executionInput(claim.id, "1", "2", {
        expectedVersion: 5,
        executionId: "wo-exec-2",
        reference: sharedReference,
        idempotencyKey: "wo-key-2",
      }),
    );
    assert.deepEqual([second.status, second.version], ["resolved", 6]);
    const executions = await ctx.claimQueries.getClaimExecutions(claim.id);
    assert.deepEqual(
      executions.map((execution) => [
        execution.id,
        execution.quantity,
        execution.reference.resourceId,
      ]),
      [
        ["wo-exec-1", "2", "wo-shared-partial"],
        ["wo-exec-2", "2", "wo-shared-partial"],
      ],
    );
    const beforeReplay = await admin.query(
      `select count(*)::int as count from warranty.outbox_message
        where company_id = 'company-a' and topic = 'warranty.execution-confirmed'`,
    );
    assert.equal(beforeReplay.rows[0].count, 2);
    const replay = await ctx.claims.confirmExecution(
      executionInput(claim.id, "1", "2", {
        expectedVersion: 4,
        executionId: "wo-exec-1",
        reference: sharedReference,
        idempotencyKey: "wo-key-1-replay",
      }),
    );
    assert.deepEqual([replay.status, replay.version], ["resolved", 6]);
    assert.equal((await ctx.claimQueries.getClaimExecutions(claim.id)).length, 2);
    const afterReplay = await admin.query(
      `select count(*)::int as count from warranty.outbox_message
        where company_id = 'company-a' and topic = 'warranty.execution-confirmed'`,
    );
    assert.equal(afterReplay.rows[0].count, 2);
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
    assert.equal((await ctx.claimQueries.getClaimExecutions(claim.id)).length, 2);
    const afterConflict = await admin.query(
      `select count(*)::int as count from warranty.outbox_message
        where company_id = 'company-a' and topic = 'warranty.execution-confirmed'`,
    );
    assert.equal(afterConflict.rows[0].count, 2);
  });
});

test("executions constraints: immutability, checks, composite FKs, RLS and cross-company isolation", async () => {
  await withDatabase(
    async (admin, app) => {
      const storeA = new PostgresWarrantyPolicyStore(app, new CompanyScope("company-a", "actor-1"));
      const storeB = new PostgresWarrantyPolicyStore(app, new CompanyScope("company-b", "actor-1"));
      const ctxA = commandsFor(storeA);
      const ctxB = commandsFor(storeB);
      const grantA = await seedGrant(ctxA, {
        policyId: "policy-exec-ca",
        grantId: "grant-exec-ca",
      });
      const grantA2 = await seedGrant(ctxA, {
        policyId: "policy-exec-ca2",
        grantId: "grant-exec-ca2",
      });
      const grantB = await seedGrant(ctxB, {
        policyId: "policy-exec-cb",
        grantId: "grant-exec-cb",
      });
      const claimA = await openReviewed(ctxA, grantA.id, "1", "claim-exec-ca");
      await ctxA.claims.reviseResolution(
        reviseInput(claimA.id, 2, [line("repair", "1")], { idempotencyKey: "res-ca-exec" }),
      );
      await ctxA.claims.approveClaim({
        claimId: claimA.id,
        expectedVersion: 3,
        actorId: "actor-approve",
        at: "2026-03-12T10:00:00.000Z",
        idempotencyKey: "approve-ca-exec",
      });
      const claimB = await openReviewed(ctxB, grantB.id, "1", "claim-exec-cb");
      await ctxB.claims.reviseResolution(
        reviseInput(claimB.id, 2, [line("repair", "1")], { idempotencyKey: "res-cb-exec" }),
      );
      await ctxB.claims.approveClaim({
        claimId: claimB.id,
        expectedVersion: 3,
        actorId: "actor-approve",
        at: "2026-03-12T10:00:00.000Z",
        idempotencyKey: "approve-cb-exec",
      });
      const claimC = await openReviewed(ctxA, grantA.id, "1", "claim-exec-cc");
      await ctxA.claims.reviseResolution(
        reviseInput(claimC.id, 2, [line("repair", "1")], { idempotencyKey: "res-cc-exec" }),
      );
      await ctxA.claims.approveClaim({
        claimId: claimC.id,
        expectedVersion: 3,
        actorId: "actor-approve",
        at: "2026-03-12T10:00:00.000Z",
        idempotencyKey: "approve-cc-exec",
      });
      const claimReject = await openReviewed(ctxA, grantA.id, "1", "claim-exec-reject");
      await ctxA.claims.reviseResolution(
        reviseInput(claimReject.id, 2, [line("reject", "1", { description: "No cubierto" })], {
          idempotencyKey: "res-reject-exec",
        }),
      );
      const claimReplacement = await openReviewed(ctxA, grantA.id, "1", "claim-exec-replacement");
      await ctxA.claims.reviseResolution(
        reviseInput(claimReplacement.id, 2, [line("replacement", "1")], {
          idempotencyKey: "res-replacement-exec",
        }),
      );
      const claimRefundTerm = await openReviewed(ctxA, grantA.id, "1", "claim-exec-refund-term");
      await ctxA.claims.reviseResolution(
        reviseInput(claimRefundTerm.id, 2, [line("refund", "1", { effect: "terminate" })], {
          idempotencyKey: "res-refund-term-exec",
        }),
      );
      const claimRefundPreserve = await openReviewed(
        ctxA,
        grantA.id,
        "1",
        "claim-exec-refund-preserve",
      );
      await ctxA.claims.reviseResolution(
        reviseInput(claimRefundPreserve.id, 2, [line("refund", "1", { effect: "preserve" })], {
          idempotencyKey: "res-refund-preserve-exec",
        }),
      );
      const execution = await ctxA.claims.confirmExecution(
        executionInput(claimA.id, "1", "1", {
          expectedVersion: 4,
          idempotencyKey: "exec-ca-row",
          recordedAt: "2026-03-13T10:05:00.000Z",
        }),
      );
      assert.equal(execution.status, "resolved");
      const ref = { source: "billing", resourceType: "refund-confirmation", resourceId: "r" };
      const refundBase = {
        grantId: GrantId.from(grantA.id),
        revision: 1,
        lineId: "1",
        kind: "refund",
        quantity: "1",
        reference: ref,
        occurredAt: "2026-03-13T10:00:00.000Z",
        recordedAt: "2026-03-13T10:05:00.000Z",
      };
      const buildRefund = (id, claimId, effect) =>
        WarrantyExecution.create({ ...refundBase, id, claimId: ClaimId.from(claimId), effect });
      await storeA.claims.insertExecution(buildRefund("ref-a", claimRefundTerm.id, "terminate"));
      const duplicateRefund = await rejection(
        storeA.claims.insertExecution(buildRefund("ref-b", claimRefundPreserve.id, "preserve")),
      );
      assert.equal(duplicateRefund.name, "ExecutionReferenceConflictError");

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
        const insertSql = `insert into warranty.claim_executions
          (company_id, id, grant_id, claim_id, revision, line_id, kind, effect, quantity,
           reference_source, reference_resource_type, reference_resource_id, occurred_at,
           recorded_at, actor_id, process)
          values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`;
        const valid = [
          "company-a",
          "exec-insert-1",
          grantA.id,
          claimC.id,
          1,
          "1",
          "repair",
          "preserve",
          "1",
          "workorder",
          "work-order",
          "wo-insert-1",
          "2026-03-13T10:00:00.000Z",
          "2026-03-13T10:05:00.000Z",
          "actor",
          null,
        ];
        await expectSqlError(
          `update warranty.claim_executions set quantity = '0.5'
            where company_id = 'company-a' and claim_id = $1`,
          [claimA.id],
          (error) => error.code === "55000",
        );
        await expectSqlError(
          `delete from warranty.claim_executions
            where company_id = 'company-a' and claim_id = $1`,
          [claimA.id],
          (error) => error.code === "55000",
        );
        await client.query("savepoint same_reference");
        const sameReference = await client.query(insertSql, [
          ...valid.slice(0, 11),
          "wo-claim-exec-ca-1-1",
          ...valid.slice(12),
        ]);
        assert.equal(sameReference.rowCount, 1);
        await expectSqlError(
          insertSql,
          [...valid.slice(0, 11), "wo-same-id-other-ref", ...valid.slice(12)],
          (error) => error.code === "23505" && error.constraint === "claim_executions_pkey",
        );
        await client.query("rollback to savepoint same_reference");
        await expectSqlError(
          insertSql,
          [...valid.slice(0, 6), "unknown", "preserve", ...valid.slice(8)],
          (error) => error.code === "23514",
        );
        await expectSqlError(
          insertSql,
          [...valid.slice(0, 7), "transfer", ...valid.slice(8)],
          (error) => error.code === "23514",
        );
        await expectSqlError(
          insertSql,
          [...valid.slice(0, 8), "0", ...valid.slice(9)],
          (error) => error.code === "23514",
        );
        await expectSqlError(
          insertSql,
          [...valid.slice(0, 9), " ", ...valid.slice(10)],
          (error) => error.code === "23514",
        );
        await expectSqlError(
          insertSql,
          [
            ...valid.slice(0, 3),
            claimReject.id,
            ...valid.slice(4, 6),
            "reject",
            "preserve",
            ...valid.slice(8),
          ],
          (error) => error.code === "23514",
        );
        await expectSqlError(
          insertSql,
          [
            ...valid.slice(0, 3),
            claimReplacement.id,
            ...valid.slice(4, 6),
            "replacement",
            "transfer",
            ...valid.slice(8),
          ],
          (error) => error.code === "23514",
        );
        await expectSqlError(
          insertSql,
          [
            ...valid.slice(0, 3),
            claimRefundTerm.id,
            ...valid.slice(4, 6),
            "refund",
            "preserve",
            ...valid.slice(8),
          ],
          (error) => error.code === "55000",
        );
        await expectSqlError(
          insertSql,
          [
            ...valid.slice(0, 3),
            claimRefundPreserve.id,
            ...valid.slice(4, 6),
            "repair",
            "preserve",
            ...valid.slice(8),
          ],
          (error) => error.code === "55000",
        );
        await expectSqlError(
          insertSql,
          [...valid.slice(0, 9), "billing", "refund-confirmation", ...valid.slice(11)],
          (error) => error.code === "23514",
        );
        await expectSqlError(
          insertSql,
          [...valid.slice(0, 3), "missing-claim", ...valid.slice(4)],
          (error) => error.code === "23503",
        );
        await expectSqlError(
          insertSql,
          [...valid.slice(0, 2), "missing-grant", ...valid.slice(3)],
          (error) => error.code === "23503",
        );
        await expectSqlError(
          insertSql,
          [...valid.slice(0, 5), "missing-line", ...valid.slice(6)],
          (error) => error.code === "23503",
        );
        await expectSqlError(
          insertSql,
          [...valid.slice(0, 2), grantA2.id, ...valid.slice(3)],
          (error) => error.code === "23503" && error.constraint === "claim_executions_claim_fk",
        );
        await expectSqlError(
          insertSql,
          [...valid.slice(0, 3), claimB.id, ...valid.slice(4)],
          (error) => error.code === "23503" || error.code === "42501",
        );
        await client.query(insertSql, [...valid.slice(0, 1), "exec-insert-ok", ...valid.slice(2)]);
        await client.query("rollback");
      } finally {
        client.release();
      }

      const probe = await app.connect();
      try {
        const counted = await probe.query(
          "select count(*)::int as count from warranty.claim_executions",
        );
        assert.equal(counted.rows[0].count, 0, "claim_executions without context");
        await assert.rejects(
          probe.query(
            `insert into warranty.claim_executions
               (company_id, id, grant_id, claim_id, revision, line_id, kind, effect, quantity,
                reference_source, reference_resource_type, reference_resource_id, occurred_at,
                recorded_at)
             values ('company-a', 'exec-no-context', $1, $2, 1, '1', 'repair', 'preserve', '1',
                     'workorder', 'work-order', 'wo-no-context', now(), now())`,
            [grantA.id, claimA.id],
          ),
          (error) => error.code === "42501",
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
            `insert into warranty.claim_executions
               (company_id, id, grant_id, claim_id, revision, line_id, kind, effect, quantity,
                reference_source, reference_resource_type, reference_resource_id, occurred_at,
                recorded_at)
             values ('company-b', 'exec-cross', $1, $2, 1, '1', 'repair', 'preserve', '1',
                     'workorder', 'work-order', 'wo-cross', now(), now())`,
            [grantB.id, claimB.id],
          ),
          (error) => error.code === "42501",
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
      const owner = await admin.query(
        `select tableowner from pg_tables
          where schemaname = 'warranty' and tablename = 'claim_executions'`,
      );
      assert.notEqual(owner.rows[0].tableowner, appRole);
      const trigger = await admin.query(
        `select pg_get_functiondef('warranty.reject_claim_execution_mutation()'::regprocedure)
           as definition`,
      );
      assert.match(trigger.rows[0].definition, /immutable/);
    },
    { max: 1 },
  );
});

async function settlementParityScenario(store) {
  const ctx = commandsFor(store);
  const grant = await seedGrant(ctx, {
    policyId: "policy-settle-preserve",
    grantId: "grant-settle-preserve",
  });
  const second = await openReviewed(ctx, grant.id, "3", "claim-settle-preserve-second");
  await ctx.claims.reviseResolution(
    reviseInput(second.id, 2, [line("repair", "3")], {
      idempotencyKey: "res-settle-preserve-second",
    }),
  );
  const claim = await openReviewed(ctx, grant.id, "3", "claim-settle-preserve");
  await ctx.claims.reviseResolution(
    reviseInput(claim.id, 2, [line("repair", "3")], {
      idempotencyKey: "res-settle-preserve",
    }),
  );
  await ctx.claims.approveClaim({
    claimId: claim.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-settle-preserve",
  });
  const confirmed = await ctx.claims.confirmExecution(
    executionInput(claim.id, "1", "3", {
      expectedVersion: 4,
      occurredAt: "2026-03-15T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-settle-preserve",
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "wo-settle-preserve",
      },
    }),
  );
  const gapBalance = (
    await ctx.grantQueries.getCoverage({ grantId: grant.id, at: "2026-03-14T10:00:00.000Z" })
  ).balance;
  const openOver = await rejection(
    ctx.claims.openClaim({
      id: "claim-settle-preserve-over",
      grantId: grant.id,
      counterpartyId: "counterparty-exec",
      quantity: "3",
      description: "Falla de motor",
      actorId: "actor-open",
      openedAt: "2026-03-14T11:00:00.000Z",
      idempotencyKey: "open-settle-preserve-over",
    }),
  );
  const approveOver = await rejection(
    ctx.claims.approveClaim({
      claimId: second.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-14T12:00:00.000Z",
      idempotencyKey: "approve-settle-preserve-second-over",
    }),
  );
  const secondAfterGap = await ctx.claimQueries.getClaim(second.id);
  const settledBalance = (
    await ctx.grantQueries.getCoverage({ grantId: grant.id, at: "2026-03-15T10:00:00.000Z" })
  ).balance;
  const preserveReservations = (await store.claims.listReservationsByGrant(GrantId.from(grant.id)))
    .filter((item) => item.claimId.value === claim.id)
    .map(reservationView);
  const approvedSecond = await ctx.claims.approveClaim({
    claimId: second.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-15T10:01:00.000Z",
    idempotencyKey: "approve-settle-preserve-second-ok",
  });

  const terminateGrant = await seedGrant(ctx, {
    policyId: "policy-settle-terminate",
    grantId: "grant-settle-terminate",
  });
  const terminateSecond = await openReviewed(
    ctx,
    terminateGrant.id,
    "3",
    "claim-settle-terminate-second",
  );
  await ctx.claims.reviseResolution(
    reviseInput(terminateSecond.id, 2, [line("repair", "3")], {
      idempotencyKey: "res-settle-terminate-second",
    }),
  );
  const terminateClaim = await openReviewed(ctx, terminateGrant.id, "3", "claim-settle-terminate");
  await ctx.claims.reviseResolution(
    reviseInput(terminateClaim.id, 2, [line("refund", "3", { effect: "terminate" })], {
      idempotencyKey: "res-settle-terminate",
    }),
  );
  await ctx.claims.approveClaim({
    claimId: terminateClaim.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-settle-terminate",
  });
  const terminateConfirmed = await ctx.claims.confirmExecution(
    executionInput(terminateClaim.id, "1", "3", {
      expectedVersion: 4,
      occurredAt: "2026-03-15T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-settle-terminate",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-settle-terminate",
      },
    }),
  );
  const terminateGap = (
    await ctx.grantQueries.getCoverage({
      grantId: terminateGrant.id,
      at: "2026-03-14T10:00:00.000Z",
    })
  ).balance;
  const terminateOpenOver = await rejection(
    ctx.claims.openClaim({
      id: "claim-settle-terminate-over",
      grantId: terminateGrant.id,
      counterpartyId: "counterparty-exec",
      quantity: "3",
      description: "Falla de motor",
      actorId: "actor-open",
      openedAt: "2026-03-14T11:00:00.000Z",
      idempotencyKey: "open-settle-terminate-over",
    }),
  );
  const terminateApproveOver = await rejection(
    ctx.claims.approveClaim({
      claimId: terminateSecond.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-14T12:00:00.000Z",
      idempotencyKey: "approve-settle-terminate-second-over",
    }),
  );
  const terminateSecondAfterGap = await ctx.claimQueries.getClaim(terminateSecond.id);
  const terminateSettled = (
    await ctx.grantQueries.getCoverage({
      grantId: terminateGrant.id,
      at: "2026-03-15T10:00:00.000Z",
    })
  ).balance;
  const terminateReservations = (
    await store.claims.listReservationsByGrant(GrantId.from(terminateGrant.id))
  )
    .filter((item) => item.claimId.value === terminateClaim.id)
    .map(reservationView);

  return {
    confirmed,
    gapBalance,
    openOver,
    approveOver,
    secondAfterGap,
    settledBalance,
    preserveReservations,
    approvedSecond,
    terminateConfirmed,
    terminateGap,
    terminateOpenOver,
    terminateApproveOver,
    terminateSecondAfterGap,
    terminateSettled,
    terminateReservations,
  };
}

test("executions repository: future settlement timestamps match memory and preserve reservation capacity", async () => {
  const memory = await settlementParityScenario(
    new InMemoryWarrantyPolicyStore(new CompanyScope("company-a", "actor-1")),
  );
  await withDatabase(async (admin, app) => {
    const postgres = await settlementParityScenario(
      new PostgresWarrantyPolicyStore(app, new CompanyScope("company-a", "actor-1")),
    );
    assert.deepEqual(postgres, memory);
    assert.equal(postgres.confirmed.status, "resolved");
    assert.equal(postgres.confirmed.closedAt, "2026-03-13T10:05:00.000Z");
    assert.deepEqual(postgres.gapBalance, {
      granted: "5",
      pending: "0",
      reserved: "3",
      transferred: "0",
      terminated: "0",
      available: "2",
    });
    assert.equal(postgres.openOver.name, "ClaimInsufficientCoverageError");
    assert.equal(
      postgres.openOver.message,
      "claim quantity 3 exceeds available coverage 2 for grant grant-settle-preserve",
    );
    assert.equal(postgres.approveOver.name, "ClaimInsufficientCoverageError");
    assert.equal(postgres.secondAfterGap.status, "inReview");
    assert.equal(postgres.settledBalance.reserved, "0");
    assert.equal(postgres.settledBalance.available, "5");
    assert.equal(postgres.preserveReservations.length, 1);
    assert.equal(postgres.preserveReservations[0].status, "released");
    assert.equal(postgres.preserveReservations[0].releasedAt, "2026-03-15T10:00:00.000Z");
    assert.ok(
      postgres.preserveReservations[0].releasedAt >= postgres.preserveReservations[0].createdAt,
    );
    assert.equal(postgres.approvedSecond.status, "approved");

    assert.equal(postgres.terminateConfirmed.status, "resolved");
    assert.equal(postgres.terminateConfirmed.closedAt, "2026-03-13T10:05:00.000Z");
    assert.deepEqual(postgres.terminateGap, {
      granted: "5",
      pending: "0",
      reserved: "3",
      transferred: "0",
      terminated: "0",
      available: "2",
    });
    assert.equal(postgres.terminateOpenOver.name, "ClaimInsufficientCoverageError");
    assert.equal(postgres.terminateApproveOver.name, "ClaimInsufficientCoverageError");
    assert.equal(postgres.terminateSecondAfterGap.status, "inReview");
    assert.deepEqual(postgres.terminateSettled, {
      granted: "5",
      pending: "0",
      reserved: "0",
      transferred: "0",
      terminated: "3",
      available: "2",
    });
    assert.equal(postgres.terminateReservations.length, 1);
    assert.equal(postgres.terminateReservations[0].status, "consumed");
    assert.equal(postgres.terminateReservations[0].releasedAt, "2026-03-15T10:00:00.000Z");
    assert.ok(
      postgres.terminateReservations[0].releasedAt >= postgres.terminateReservations[0].createdAt,
    );
    const violated = await admin.query(
      `select count(*)::int as count from warranty.grant_coverage_reservations
        where released_at is not null and released_at < created_at`,
    );
    assert.equal(violated.rows[0].count, 0);
  });
});

async function revisionCompletionParityScenario(store) {
  const ctx = commandsFor(store);
  const grant = await seedGrant(ctx, {
    policyId: "policy-revise-complete",
    grantId: "grant-revise-complete",
  });
  const claim = await openReviewed(ctx, grant.id, "3", "claim-revise-complete");
  await ctx.claims.reviseResolution(
    reviseInput(
      claim.id,
      2,
      [
        line("refund", "2", { lineId: "1", effect: "terminate" }),
        line("repair", "1", { lineId: "2" }),
      ],
      { idempotencyKey: "res-revise-complete-v1" },
    ),
  );
  await ctx.claims.approveClaim({
    claimId: claim.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-revise-complete",
  });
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
  const before = (
    await ctx.grantQueries.getCoverage({ grantId: grant.id, at: "2026-03-14T09:00:00.000Z" })
  ).balance;
  const revised = await ctx.claims.reviseResolution(
    reviseInput(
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
    ),
  );
  const after = await ctx.claimQueries.getClaim(claim.id);
  const reservations = (await store.claims.listReservationsByGrant(GrantId.from(grant.id)))
    .filter((item) => item.claimId.value === claim.id)
    .map(reservationView);
  const active = (await store.claims.listActiveReservationsByClaim(ClaimId.from(claim.id))).map(
    reservationView,
  );
  const balanceAfter = (
    await ctx.grantQueries.getCoverage({ grantId: grant.id, at: "2026-03-14T10:05:00.000Z" })
  ).balance;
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

  const pendingGrant = await seedGrant(ctx, {
    policyId: "policy-revise-pending",
    grantId: "grant-revise-pending",
  });
  const pendingClaim = await openReviewed(ctx, pendingGrant.id, "4", "claim-revise-pending");
  await ctx.claims.reviseResolution(
    reviseInput(
      pendingClaim.id,
      2,
      [
        line("refund", "2", { lineId: "1", effect: "terminate" }),
        line("repair", "2", { lineId: "2" }),
      ],
      { idempotencyKey: "res-revise-pending-v1" },
    ),
  );
  await ctx.claims.approveClaim({
    claimId: pendingClaim.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-revise-pending",
  });
  await ctx.claims.confirmExecution(
    executionInput(pendingClaim.id, "1", "2", {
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
  const pendingRevised = await ctx.claims.reviseResolution(
    reviseInput(
      pendingClaim.id,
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
    ),
  );
  const pendingAfter = await ctx.claimQueries.getClaim(pendingClaim.id);
  const pendingReservations = (
    await store.claims.listReservationsByGrant(GrantId.from(pendingGrant.id))
  )
    .filter((item) => item.claimId.value === pendingClaim.id)
    .map(reservationView);
  const pendingActive = (
    await store.claims.listActiveReservationsByClaim(ClaimId.from(pendingClaim.id))
  ).map(reservationView);
  const pendingBalance = (
    await ctx.grantQueries.getCoverage({
      grantId: pendingGrant.id,
      at: "2026-03-15T10:05:00.000Z",
    })
  ).balance;
  const pendingCompleted = await ctx.claims.confirmExecution(
    executionInput(pendingClaim.id, "2", "1", {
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
  const pendingFinalBalance = (
    await ctx.grantQueries.getCoverage({
      grantId: pendingGrant.id,
      at: "2026-03-16T10:05:00.000Z",
    })
  ).balance;

  return {
    partial,
    before,
    revised,
    after,
    reservations,
    active,
    balanceAfter,
    notStuck,
    pendingRevised,
    pendingAfter,
    pendingReservations,
    pendingActive,
    pendingBalance,
    pendingCompleted,
    pendingFinalBalance,
  };
}

test("executions repository: revision completion and pending reservations match memory", async () => {
  const memory = await revisionCompletionParityScenario(
    new InMemoryWarrantyPolicyStore(new CompanyScope("company-a", "actor-1")),
  );
  await withDatabase(async (_admin, app) => {
    const postgres = await revisionCompletionParityScenario(
      new PostgresWarrantyPolicyStore(app, new CompanyScope("company-a", "actor-1")),
    );
    assert.deepEqual(postgres, memory);
    assert.equal(postgres.partial.status, "inExecution");
    assert.equal(postgres.revised.revision, 2);
    assert.equal(postgres.after.status, "resolved");
    assert.equal(postgres.after.version, 6);
    assert.equal(postgres.after.closedAt, "2026-03-14T10:00:00.000Z");
    assert.equal(postgres.after.currentResolutionRevision, 2);
    assert.equal(postgres.after.history.length, 4);
    assert.deepEqual(postgres.after.history.at(-1), {
      previousStatus: "inExecution",
      newStatus: "resolved",
      at: "2026-03-14T10:00:00.000Z",
      actorId: "actor-resolution",
      reason: "Rechazar pendiente",
    });
    assert.deepEqual(
      postgres.reservations.map((item) => [item.revision, item.lineId, item.quantity, item.status]),
      [
        [1, "1", "2", "consumed"],
        [1, "2", "1", "released"],
      ],
    );
    assert.deepEqual(postgres.active, []);
    assert.equal(postgres.balanceAfter.terminated, "2");
    assert.equal(postgres.balanceAfter.reserved, "0");
    assert.equal(postgres.balanceAfter.available, "3");
    assert.equal(postgres.notStuck.name, "ClaimExecutionNotAllowedError");

    assert.equal(postgres.pendingRevised.revision, 2);
    assert.equal(postgres.pendingAfter.status, "inExecution");
    assert.equal(postgres.pendingAfter.version, 6);
    assert.equal(postgres.pendingAfter.closedAt, undefined);
    assert.equal(postgres.pendingAfter.history.length, 3);
    assert.equal(postgres.pendingAfter.currentResolutionRevision, 2);
    assert.deepEqual(
      postgres.pendingReservations.map((item) => [
        item.revision,
        item.lineId,
        item.quantity,
        item.status,
      ]),
      [
        [1, "1", "2", "consumed"],
        [1, "2", "2", "released"],
        [2, "2", "1", "active"],
      ],
    );
    assert.equal(postgres.pendingActive.length, 1);
    assert.equal(postgres.pendingActive[0].revision, 2);
    assert.equal(postgres.pendingActive[0].lineId, "2");
    assert.equal(postgres.pendingActive[0].quantity, "1");
    assert.equal(postgres.pendingBalance.terminated, "2");
    assert.equal(postgres.pendingBalance.reserved, "1");
    assert.equal(postgres.pendingBalance.available, "2");
    assert.equal(postgres.pendingCompleted.status, "resolved");
    assert.equal(postgres.pendingCompleted.version, 7);
    assert.equal(postgres.pendingFinalBalance.terminated, "2");
    assert.equal(postgres.pendingFinalBalance.reserved, "0");
    assert.equal(postgres.pendingFinalBalance.available, "3");
  });
});

test("executions repository: concurrent revision completion on inExecution resolves once", async () => {
  await withDatabase(async (_admin, app) => {
    const store = new PostgresWarrantyPolicyStore(app, new CompanyScope("company-a", "actor-1"));
    const ctx = commandsFor(store);
    const grant = await seedGrant(ctx, {
      policyId: "policy-revise-race",
      grantId: "grant-revise-race",
    });
    const claim = await openReviewed(ctx, grant.id, "3", "claim-revise-race");
    await ctx.claims.reviseResolution(
      reviseInput(
        claim.id,
        2,
        [
          line("refund", "2", { lineId: "1", effect: "terminate" }),
          line("repair", "1", { lineId: "2" }),
        ],
        { idempotencyKey: "res-revise-race-v1" },
      ),
    );
    await ctx.claims.approveClaim({
      claimId: claim.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-12T10:00:00.000Z",
      idempotencyKey: "approve-revise-race",
    });
    await ctx.claims.confirmExecution(
      executionInput(claim.id, "1", "2", {
        expectedVersion: 4,
        occurredAt: "2026-03-13T10:00:00.000Z",
        recordedAt: "2026-03-13T10:05:00.000Z",
        idempotencyKey: "exec-revise-race-line1",
        reference: {
          source: "billing",
          resourceType: "refund-confirmation",
          resourceId: "refund-revise-race",
        },
      }),
    );
    const lines = [
      line("refund", "2", { lineId: "1", effect: "terminate" }),
      line("reject", "1", { lineId: "2", description: "Pendiente rechazado" }),
    ];
    const results = await Promise.allSettled([
      ctx.claims.reviseResolution(
        reviseInput(claim.id, 5, lines, {
          recordedAt: "2026-03-14T10:00:00.000Z",
          reason: "Cerrar A",
          idempotencyKey: "res-revise-race-a",
        }),
      ),
      ctx.claims.reviseResolution(
        reviseInput(claim.id, 5, lines, {
          recordedAt: "2026-03-14T10:00:00.000Z",
          reason: "Cerrar B",
          idempotencyKey: "res-revise-race-b",
        }),
      ),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason instanceof ClaimApplicationError, true);
    assert.equal(rejected[0].reason.name, "ClaimVersionConflictError");
    const stored = await ctx.claimQueries.getClaim(claim.id);
    assert.equal(stored.status, "resolved");
    assert.equal(stored.version, 6);
    assert.equal(stored.closedAt, "2026-03-14T10:00:00.000Z");
    assert.equal(stored.currentResolutionRevision, 2);
    assert.equal(stored.history.length, 4);
    assert.equal(stored.history.at(-1).newStatus, "resolved");
    assert.equal((await ctx.claimQueries.listResolutionRevisions(claim.id)).length, 2);
    assert.deepEqual(await store.claims.listActiveReservationsByClaim(ClaimId.from(claim.id)), []);
    const reservations = await store.claims.listReservationsByGrant(GrantId.from(grant.id));
    assert.deepEqual(
      reservations.map((item) => [item.revision, item.lineId, item.status]),
      [
        [1, "1", "consumed"],
        [1, "2", "released"],
      ],
    );
    const balance = (
      await ctx.grantQueries.getCoverage({ grantId: grant.id, at: "2026-03-14T10:05:00.000Z" })
    ).balance;
    assert.equal(balance.terminated, "2");
    assert.equal(balance.reserved, "0");
    assert.equal(balance.available, "3");
  });
});

async function capacitySequentialParityScenario(store) {
  const ctx = commandsFor(store);

  const terminatedGrant = await seedGrant(ctx, {
    policyId: "policy-cap-open",
    grantId: "grant-cap-open",
  });
  const terminatedA = await openReviewed(ctx, terminatedGrant.id, "3", "claim-cap-open-a");
  await ctx.claims.reviseResolution(
    reviseInput(terminatedA.id, 2, [line("refund", "3", { effect: "terminate" })], {
      idempotencyKey: "res-cap-open-a",
    }),
  );
  const terminatedB = await openReviewed(ctx, terminatedGrant.id, "3", "claim-cap-open-b");
  await ctx.claims.reviseResolution(
    reviseInput(terminatedB.id, 2, [line("repair", "3")], {
      idempotencyKey: "res-cap-open-b",
    }),
  );
  await ctx.claims.approveClaim({
    claimId: terminatedA.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-cap-open-a",
  });
  const blockedBefore = await rejection(
    ctx.claims.approveClaim({
      claimId: terminatedB.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-12T11:00:00.000Z",
      idempotencyKey: "approve-cap-open-b-before",
    }),
  );
  await ctx.claims.confirmExecution(
    executionInput(terminatedA.id, "1", "3", {
      expectedVersion: 4,
      idempotencyKey: "exec-cap-open-a",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-cap-open-a",
      },
    }),
  );
  const blockedAfter = await rejection(
    ctx.claims.approveClaim({
      claimId: terminatedB.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-14T10:00:00.000Z",
      idempotencyKey: "approve-cap-open-b-after",
    }),
  );
  const openAfter = await rejection(
    ctx.claims.openClaim({
      id: "claim-cap-open-after",
      grantId: terminatedGrant.id,
      counterpartyId: "counterparty-exec",
      quantity: "3",
      description: "Falla tardia",
      actorId: "actor-open",
      openedAt: "2026-03-14T10:01:00.000Z",
      idempotencyKey: "open-cap-open-after",
    }),
  );
  const terminatedBalance = (
    await ctx.grantQueries.getCoverage({
      grantId: terminatedGrant.id,
      at: "2026-03-14T10:05:00.000Z",
    })
  ).balance;

  const preserveGrant = await seedGrant(ctx, {
    policyId: "policy-cap-preserve",
    grantId: "grant-cap-preserve",
  });
  const preserveA = await openReviewed(ctx, preserveGrant.id, "3", "claim-cap-preserve-a");
  await ctx.claims.reviseResolution(
    reviseInput(preserveA.id, 2, [line("repair", "3")], {
      idempotencyKey: "res-cap-preserve-a",
    }),
  );
  const preserveB = await openReviewed(ctx, preserveGrant.id, "3", "claim-cap-preserve-b");
  await ctx.claims.reviseResolution(
    reviseInput(preserveB.id, 2, [line("repair", "3")], {
      idempotencyKey: "res-cap-preserve-b",
    }),
  );
  await ctx.claims.approveClaim({
    claimId: preserveA.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-cap-preserve-a",
  });
  const preserveBlocked = await rejection(
    ctx.claims.approveClaim({
      claimId: preserveB.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-12T11:00:00.000Z",
      idempotencyKey: "approve-cap-preserve-b-over",
    }),
  );
  await ctx.claims.confirmExecution(
    executionInput(preserveA.id, "1", "1", {
      expectedVersion: 4,
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-cap-preserve-1",
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "wo-cap-preserve-1",
      },
    }),
  );
  const preserveApprovedB = await ctx.claims.approveClaim({
    claimId: preserveB.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-13T11:00:00.000Z",
    idempotencyKey: "approve-cap-preserve-b-ok",
  });
  const preservePartialBalance = (
    await ctx.grantQueries.getCoverage({
      grantId: preserveGrant.id,
      at: "2026-03-13T11:05:00.000Z",
    })
  ).balance;
  await ctx.claims.confirmExecution(
    executionInput(preserveA.id, "1", "2", {
      expectedVersion: 5,
      occurredAt: "2026-03-13T12:00:00.000Z",
      recordedAt: "2026-03-13T12:05:00.000Z",
      idempotencyKey: "exec-cap-preserve-2",
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "wo-cap-preserve-2",
      },
    }),
  );
  const preserveFullBalance = (
    await ctx.grantQueries.getCoverage({
      grantId: preserveGrant.id,
      at: "2026-03-13T12:05:00.000Z",
    })
  ).balance;

  const lateGrant = await seedGrant(ctx, {
    policyId: "policy-cap-late",
    grantId: "grant-cap-late",
  });
  const firstLate = await openReviewed(ctx, lateGrant.id, "2", "claim-cap-late-first");
  await ctx.claims.reviseResolution(
    reviseInput(firstLate.id, 2, [line("refund", "2", { effect: "terminate" })], {
      idempotencyKey: "res-cap-late-first",
    }),
  );
  await ctx.claims.approveClaim({
    claimId: firstLate.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-cap-late-first",
  });
  await ctx.claims.confirmExecution(
    executionInput(firstLate.id, "1", "2", {
      expectedVersion: 4,
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-cap-late-first",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-cap-late-first",
      },
    }),
  );
  const lateClaim = await ctx.claims.openClaim({
    id: "claim-cap-late-second",
    grantId: lateGrant.id,
    counterpartyId: "counterparty-exec",
    quantity: "3",
    description: "Tardia autorizada",
    actorId: "actor-open",
    openedAt: "2026-04-10T10:00:00.000Z",
    evidence: [
      {
        documentId: "doc-cap-late",
        kind: "purchase-proof",
        addedAt: "2026-04-10T09:00:00.000Z",
        actorId: "actor-open",
      },
    ],
    externalAuthorization: {
      reference: "auth-cap-late",
      reason: "Apertura tardia",
      evidenceDocumentId: "doc-cap-late",
    },
    idempotencyKey: "open-cap-late-second",
  });
  await ctx.claims.startClaimReview({
    claimId: lateClaim.id,
    expectedVersion: 1,
    actorId: "actor-review",
    at: "2026-04-10T11:00:00.000Z",
    idempotencyKey: "review-cap-late-second",
  });
  await ctx.claims.reviseResolution(
    reviseInput(lateClaim.id, 2, [line("refund", "3", { effect: "terminate" })], {
      recordedAt: "2026-04-11T10:00:00.000Z",
      idempotencyKey: "res-cap-late-second",
    }),
  );
  const lateExtra = await openReviewed(ctx, lateGrant.id, "1", "claim-cap-late-extra");
  await ctx.claims.reviseResolution(
    reviseInput(lateExtra.id, 2, [line("refund", "1", { effect: "terminate" })], {
      idempotencyKey: "res-cap-late-extra",
    }),
  );
  await ctx.claims.approveClaim({
    claimId: lateExtra.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-04-10T12:00:00.000Z",
    idempotencyKey: "approve-cap-late-extra",
  });
  await ctx.claims.confirmExecution(
    executionInput(lateExtra.id, "1", "1", {
      expectedVersion: 4,
      occurredAt: "2026-04-11T09:00:00.000Z",
      recordedAt: "2026-04-11T09:05:00.000Z",
      idempotencyKey: "exec-cap-late-extra",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-cap-late-extra",
      },
    }),
  );
  const lateRejected = await rejection(
    ctx.claims.approveClaim({
      claimId: lateClaim.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-04-12T10:00:00.000Z",
      idempotencyKey: "approve-cap-late-second",
    }),
  );

  return {
    blockedBefore,
    blockedAfter,
    openAfter,
    terminatedBalance,
    preserveBlocked,
    preserveApprovedB: preserveApprovedB.status,
    preservePartialBalance,
    preserveFullBalance,
    lateRejected,
  };
}

test("executions repository: capacity after terminations and preserve executions matches memory", async () => {
  const memory = await capacitySequentialParityScenario(
    new InMemoryWarrantyPolicyStore(new CompanyScope("company-a", "actor-1")),
  );
  await withDatabase(async (_admin, app) => {
    const postgres = await capacitySequentialParityScenario(
      new PostgresWarrantyPolicyStore(app, new CompanyScope("company-a", "actor-1")),
    );
    assert.deepEqual(postgres, memory);
    assert.equal(postgres.blockedBefore.name, "ClaimInsufficientCoverageError");
    assert.match(postgres.blockedBefore.message, /available coverage 2/);
    assert.equal(postgres.blockedAfter.name, "ClaimInsufficientCoverageError");
    assert.match(postgres.blockedAfter.message, /available coverage 2/);
    assert.equal(postgres.openAfter.name, "ClaimInsufficientCoverageError");
    assert.deepEqual(postgres.terminatedBalance, {
      granted: "5",
      pending: "0",
      reserved: "0",
      transferred: "0",
      terminated: "3",
      available: "2",
    });
    assert.equal(postgres.preserveBlocked.name, "ClaimInsufficientCoverageError");
    assert.equal(postgres.preserveApprovedB, "approved");
    assert.equal(postgres.preservePartialBalance.reserved, "5");
    assert.equal(postgres.preservePartialBalance.available, "0");
    assert.equal(postgres.preserveFullBalance.reserved, "3");
    assert.equal(postgres.preserveFullBalance.available, "2");
    assert.equal(postgres.lateRejected.name, "ClaimInsufficientCoverageError");
    assert.match(postgres.lateRejected.message, /available coverage 2/);
  });
});

async function settlementRevisionParityScenario(store) {
  const ctx = commandsFor(store);
  const oooGrant = await seedGrant(ctx, {
    policyId: "policy-ooo",
    grantId: "grant-ooo",
  });
  const oooClaim = await openReviewed(ctx, oooGrant.id, "3", "claim-ooo");
  await ctx.claims.reviseResolution(
    reviseInput(oooClaim.id, 2, [line("repair", "3")], { idempotencyKey: "res-ooo" }),
  );
  const oooOther = await openReviewed(ctx, oooGrant.id, "5", "claim-ooo-other");
  await ctx.claims.reviseResolution(
    reviseInput(oooOther.id, 2, [line("repair", "5")], {
      idempotencyKey: "res-ooo-other",
    }),
  );
  await ctx.claims.approveClaim({
    claimId: oooClaim.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-ooo",
  });
  await ctx.claims.confirmExecution(
    executionInput(oooClaim.id, "1", "1", {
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
  const oooCompleted = await ctx.claims.confirmExecution(
    executionInput(oooClaim.id, "1", "2", {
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
  const oooReservation = (await store.claims.listReservationsByGrant(GrantId.from(oooGrant.id)))
    .filter((item) => item.claimId.value === oooClaim.id)
    .map(reservationView);
  const oooBetween = (
    await ctx.grantQueries.getCoverage({ grantId: oooGrant.id, at: "2026-03-16T10:00:00.000Z" })
  ).balance;
  const oooBlocked = await rejection(
    ctx.claims.approveClaim({
      claimId: oooOther.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-16T11:00:00.000Z",
      idempotencyKey: "approve-ooo-other-over",
    }),
  );
  const oooLater = (
    await ctx.grantQueries.getCoverage({ grantId: oooGrant.id, at: "2026-03-20T10:00:00.000Z" })
  ).balance;
  const oooApproved = await ctx.claims.approveClaim({
    claimId: oooOther.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-20T10:01:00.000Z",
    idempotencyKey: "approve-ooo-other-ok",
  });

  const revGrant = await seedGrant(ctx, {
    policyId: "policy-rev-future",
    grantId: "grant-rev-future",
  });
  const revClaim = await openReviewed(ctx, revGrant.id, "3", "claim-rev-future");
  await ctx.claims.reviseResolution(
    reviseInput(revClaim.id, 2, [line("repair", "3")], {
      idempotencyKey: "res-rev-future-v1",
    }),
  );
  const revOther = await openReviewed(ctx, revGrant.id, "5", "claim-rev-future-other");
  await ctx.claims.reviseResolution(
    reviseInput(revOther.id, 2, [line("repair", "5")], {
      idempotencyKey: "res-rev-future-other",
    }),
  );
  await ctx.claims.approveClaim({
    claimId: revClaim.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-rev-future",
  });
  await ctx.claims.confirmExecution(
    executionInput(revClaim.id, "1", "1", {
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
  await ctx.claims.reviseResolution(
    reviseInput(
      revClaim.id,
      5,
      [
        line("repair", "1", { lineId: "1" }),
        line("reject", "2", { lineId: "2", description: "Rechazo" }),
      ],
      {
        recordedAt: "2026-03-14T10:00:00.000Z",
        idempotencyKey: "res-rev-future-v2",
      },
    ),
  );
  const revAfter = await ctx.claimQueries.getClaim(revClaim.id);
  const revReservations = (await store.claims.listReservationsByGrant(GrantId.from(revGrant.id)))
    .filter((item) => item.claimId.value === revClaim.id)
    .map(reservationView);
  const revBetween = (
    await ctx.grantQueries.getCoverage({ grantId: revGrant.id, at: "2026-03-15T10:00:00.000Z" })
  ).balance;
  const revBlocked = await rejection(
    ctx.claims.approveClaim({
      claimId: revOther.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-15T11:00:00.000Z",
      idempotencyKey: "approve-rev-future-other-over",
    }),
  );
  const revLater = (
    await ctx.grantQueries.getCoverage({ grantId: revGrant.id, at: "2026-03-20T10:00:00.000Z" })
  ).balance;
  const revApproved = await ctx.claims.approveClaim({
    claimId: revOther.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-20T10:01:00.000Z",
    idempotencyKey: "approve-rev-future-other-ok",
  });

  return {
    oooCompleted: oooCompleted.status,
    oooReservation,
    oooBetween,
    oooBlocked,
    oooLater,
    oooApproved: oooApproved.status,
    revAfter,
    revReservations,
    revBetween,
    revBlocked,
    revLater,
    revApproved: revApproved.status,
  };
}

test("executions repository: out-of-order settlement and future revisions match memory", async () => {
  const memory = await settlementRevisionParityScenario(
    new InMemoryWarrantyPolicyStore(new CompanyScope("company-a", "actor-1")),
  );
  await withDatabase(async (_admin, app) => {
    const postgres = await settlementRevisionParityScenario(
      new PostgresWarrantyPolicyStore(app, new CompanyScope("company-a", "actor-1")),
    );
    assert.deepEqual(postgres, memory);
    assert.equal(postgres.oooCompleted, "resolved");
    assert.equal(postgres.oooReservation.length, 1);
    assert.equal(postgres.oooReservation[0].status, "released");
    assert.equal(postgres.oooReservation[0].releasedAt, "2026-03-20T10:00:00.000Z");
    assert.equal(postgres.oooBetween.reserved, "1");
    assert.equal(postgres.oooBetween.available, "4");
    assert.equal(postgres.oooBlocked.name, "ClaimInsufficientCoverageError");
    assert.match(postgres.oooBlocked.message, /available coverage 4/);
    assert.equal(postgres.oooLater.reserved, "0");
    assert.equal(postgres.oooLater.available, "5");
    assert.equal(postgres.oooApproved, "approved");

    assert.equal(postgres.revAfter.status, "resolved");
    assert.equal(postgres.revAfter.closedAt, "2026-03-14T10:00:00.000Z");
    assert.deepEqual(
      postgres.revReservations.map((item) => [
        item.revision,
        item.lineId,
        item.quantity,
        item.status,
      ]),
      [
        [1, "1", "3", "released"],
        [2, "1", "1", "released"],
      ],
    );
    assert.equal(postgres.revBetween.reserved, "1");
    assert.equal(postgres.revBetween.available, "4");
    assert.equal(postgres.revBlocked.name, "ClaimInsufficientCoverageError");
    assert.match(postgres.revBlocked.message, /available coverage 4/);
    assert.equal(postgres.revLater.reserved, "0");
    assert.equal(postgres.revLater.available, "5");
    assert.equal(postgres.revApproved, "approved");
  });
});

test("executions repository: concurrent approvals serialize committed capacity on one grant", async () => {
  await withDatabase(async (_admin, app) => {
    const store = new PostgresWarrantyPolicyStore(app, new CompanyScope("company-a", "actor-1"));
    const ctx = commandsFor(store);
    const grant = await seedGrant(ctx, {
      policyId: "policy-cap-race",
      grantId: "grant-cap-race",
    });
    const claimA = await openReviewed(ctx, grant.id, "3", "claim-cap-race-a");
    const claimB = await openReviewed(ctx, grant.id, "3", "claim-cap-race-b");
    for (const claim of [claimA, claimB]) {
      await ctx.claims.reviseResolution(
        reviseInput(claim.id, 2, [line("repair", "3")], {
          idempotencyKey: `res-${claim.id}`,
        }),
      );
    }
    const results = await Promise.allSettled([
      ctx.claims.approveClaim({
        claimId: claimA.id,
        expectedVersion: 3,
        actorId: "actor-approve",
        at: "2026-03-12T10:00:00.000Z",
        idempotencyKey: "approve-cap-race-a",
      }),
      ctx.claims.approveClaim({
        claimId: claimB.id,
        expectedVersion: 3,
        actorId: "actor-approve",
        at: "2026-03-12T10:00:00.000Z",
        idempotencyKey: "approve-cap-race-b",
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
    const balance = (
      await ctx.grantQueries.getCoverage({ grantId: grant.id, at: "2026-03-12T10:05:00.000Z" })
    ).balance;
    assert.equal(balance.reserved, "3");
    assert.equal(balance.available, "2");
  });
});

test("executions repository: typed reference contracts are enforced before persistence", async () => {
  await withDatabase(async (_admin, app) => {
    const store = new PostgresWarrantyPolicyStore(app, new CompanyScope("company-a", "actor-1"));
    const ctx = commandsFor(store);
    const grant = await seedGrant(ctx, {
      policyId: "policy-ref-contract",
      grantId: "grant-ref-contract",
    });
    const claim = await openReviewed(ctx, grant.id, "3", "claim-ref-contract");
    await ctx.claims.reviseResolution(
      reviseInput(claim.id, 2, [
        line("repair", "1"),
        line("refund", "1", { effect: "terminate" }),
        line("other", "1", { effect: "preserve", description: "Evidencia" }),
      ]),
    );
    await ctx.claims.approveClaim({
      claimId: claim.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-12T10:00:00.000Z",
      idempotencyKey: "approve-ref-contract",
    });
    const failures = await Promise.all([
      rejection(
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
      rejection(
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
      rejection(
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
    ]);
    for (const failure of failures) {
      assert.equal(failure.name, "ExecutionReferenceContractError");
    }
    assert.equal(ExecutionError.invalidReference() instanceof ExecutionError, true);
    const stored = await ctx.claimQueries.getClaim(claim.id);
    assert.equal(stored.version, 4);
    assert.equal(stored.status, "approved");
    assert.deepEqual(await ctx.claimQueries.getClaimExecutions(claim.id), []);
    assert.equal(
      (await store.claims.listActiveReservationsByClaim(ClaimId.from(claim.id))).length,
      3,
    );
  });
});

async function findingRegressionsScenario(store) {
  const ctx = commandsFor(store);

  const r301Grant = await seedGrant(ctx, {
    policyId: "policy-r3-001-pg",
    grantId: "grant-r3-001-pg",
  });
  const r301Claim = await openReviewed(ctx, r301Grant.id, "4", "claim-r3-001-pg");
  await ctx.claims.reviseResolution(
    reviseInput(
      r301Claim.id,
      2,
      [
        line("refund", "3", { lineId: "1", effect: "terminate" }),
        line("repair", "1", { lineId: "2" }),
      ],
      { idempotencyKey: "res-r3-001-pg-v1" },
    ),
  );
  const r301Other = await openReviewed(ctx, r301Grant.id, "2", "claim-r3-001-other-pg");
  await ctx.claims.reviseResolution(
    reviseInput(r301Other.id, 2, [line("repair", "2")], {
      idempotencyKey: "res-r3-001-other-pg",
    }),
  );
  await ctx.claims.approveClaim({
    claimId: r301Claim.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-r3-001-pg",
  });
  const r301Executions = [
    {
      expectedVersion: 4,
      occurredAt: "2026-03-13T09:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-r3-001-pg-0",
      resourceId: "refund-r3-001-pg-past",
    },
    {
      expectedVersion: 5,
      occurredAt: "2026-03-20T10:00:00.000Z",
      recordedAt: "2026-03-13T10:06:00.000Z",
      idempotencyKey: "exec-r3-001-pg-1",
      resourceId: "refund-r3-001-pg-future-a",
    },
    {
      expectedVersion: 6,
      occurredAt: "2026-03-25T10:00:00.000Z",
      recordedAt: "2026-03-13T10:07:00.000Z",
      idempotencyKey: "exec-r3-001-pg-2",
      resourceId: "refund-r3-001-pg-future-b",
    },
  ];
  for (const spec of r301Executions) {
    await ctx.claims.confirmExecution(
      executionInput(r301Claim.id, "1", "1", {
        expectedVersion: spec.expectedVersion,
        occurredAt: spec.occurredAt,
        recordedAt: spec.recordedAt,
        idempotencyKey: spec.idempotencyKey,
        reference: {
          source: "billing",
          resourceType: "refund-confirmation",
          resourceId: spec.resourceId,
        },
      }),
    );
  }
  const r301Revision = await ctx.claims.reviseResolution(
    reviseInput(r301Claim.id, 7, [line("refund", "4", { lineId: "1", effect: "terminate" })], {
      recordedAt: "2026-03-14T10:00:00.000Z",
      idempotencyKey: "res-r3-001-pg-v2",
    }),
  );
  const r301Reservations = (await store.claims.listReservationsByGrant(GrantId.from(r301Grant.id)))
    .filter((item) => item.claimId.value === r301Claim.id)
    .map((item) => ({
      ...reservationView(item),
      executedBaseline: item.executedBaseline,
    }));
  const r301Before = (
    await ctx.grantQueries.getCoverage({
      grantId: r301Grant.id,
      at: "2026-03-14T11:00:00.000Z",
    })
  ).balance;
  const r301AtSecond = (
    await ctx.grantQueries.getCoverage({
      grantId: r301Grant.id,
      at: "2026-03-20T10:00:00.000Z",
    })
  ).balance;
  const r301AtThird = (
    await ctx.grantQueries.getCoverage({
      grantId: r301Grant.id,
      at: "2026-03-25T10:00:00.000Z",
    })
  ).balance;
  const r301BlockedSecond = await rejection(
    ctx.claims.approveClaim({
      claimId: r301Other.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-20T11:00:00.000Z",
      idempotencyKey: "approve-r3-001-other-pg-second",
    }),
  );
  const r301BlockedThird = await rejection(
    ctx.claims.approveClaim({
      claimId: r301Other.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-25T11:00:00.000Z",
      idempotencyKey: "approve-r3-001-other-pg-third",
    }),
  );

  const r302PreserveGrant = await seedGrant(ctx, {
    policyId: "policy-r3-002-preserve-pg",
    grantId: "grant-r3-002-preserve-pg",
  });
  const r302PreserveClaim = await openReviewed(
    ctx,
    r302PreserveGrant.id,
    "3",
    "claim-r3-002-preserve-pg",
  );
  await ctx.claims.reviseResolution(
    reviseInput(r302PreserveClaim.id, 2, [line("repair", "3")], {
      idempotencyKey: "res-r3-002-preserve-pg-v1",
    }),
  );
  await ctx.claims.approveClaim({
    claimId: r302PreserveClaim.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-r3-002-preserve-pg",
  });
  await ctx.claims.confirmExecution(
    executionInput(r302PreserveClaim.id, "1", "1", {
      expectedVersion: 4,
      occurredAt: "2026-03-20T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-r3-002-preserve-pg",
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "wo-r3-002-preserve-pg",
      },
    }),
  );
  await ctx.claims.reviseResolution({
    claimId: r302PreserveClaim.id,
    expectedVersion: 5,
    actorId: "actor-resolution",
    reason: "Cierre con ejecucion futura",
    lines: [
      line("repair", "1", { lineId: "1" }),
      line("reject", "2", { lineId: "2", description: "Resto rechazado" }),
    ],
    recordedAt: "2026-03-14T10:00:00.000Z",
    idempotencyKey: "res-r3-002-preserve-pg-v2",
  });
  const r302PreserveAfter = await ctx.claimQueries.getClaim(r302PreserveClaim.id);
  const r302PreserveReservations = (
    await store.claims.listReservationsByGrant(GrantId.from(r302PreserveGrant.id))
  )
    .filter((item) => item.claimId.value === r302PreserveClaim.id)
    .map((item) => ({
      ...reservationView(item),
      executedBaseline: item.executedBaseline,
    }));
  const r302PreserveActive = (
    await store.claims.listActiveReservationsByClaim(ClaimId.from(r302PreserveClaim.id))
  ).length;
  const r302PreserveBefore = (
    await ctx.grantQueries.getCoverage({
      grantId: r302PreserveGrant.id,
      at: "2026-03-15T10:00:00.000Z",
    })
  ).balance;
  const r302PreserveBlocked = await rejection(
    ctx.grants.cancelGrant({
      grantId: r302PreserveGrant.id,
      actorId: "actor-cancel",
      reason: "Anular antes de efectividad",
      recordedAt: "2026-03-15T10:00:00.000Z",
      idempotencyKey: "cancel-r3-002-preserve-pg-before",
    }),
  );
  const r302PreserveAt = (
    await ctx.grantQueries.getCoverage({
      grantId: r302PreserveGrant.id,
      at: "2026-03-20T10:00:00.000Z",
    })
  ).balance;
  const r302PreserveCancelled = await ctx.grants.cancelGrant({
    grantId: r302PreserveGrant.id,
    actorId: "actor-cancel",
    reason: "Anular tras efectividad",
    recordedAt: "2026-03-20T10:00:00.000Z",
    idempotencyKey: "cancel-r3-002-preserve-pg-after",
  });

  const r302TerminateGrant = await seedGrant(ctx, {
    policyId: "policy-r3-002-terminate-pg",
    grantId: "grant-r3-002-terminate-pg",
  });
  const r302TerminateClaim = await openReviewed(
    ctx,
    r302TerminateGrant.id,
    "3",
    "claim-r3-002-terminate-pg",
  );
  await ctx.claims.reviseResolution(
    reviseInput(r302TerminateClaim.id, 2, [line("refund", "3", { effect: "terminate" })], {
      idempotencyKey: "res-r3-002-terminate-pg-v1",
    }),
  );
  await ctx.claims.approveClaim({
    claimId: r302TerminateClaim.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: "approve-r3-002-terminate-pg",
  });
  await ctx.claims.confirmExecution(
    executionInput(r302TerminateClaim.id, "1", "1", {
      expectedVersion: 4,
      occurredAt: "2026-03-20T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      idempotencyKey: "exec-r3-002-terminate-pg",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "refund-r3-002-terminate-pg",
      },
    }),
  );
  await ctx.claims.reviseResolution({
    claimId: r302TerminateClaim.id,
    expectedVersion: 5,
    actorId: "actor-resolution",
    reason: "Cierre terminando cobertura",
    lines: [
      line("refund", "1", { lineId: "1", effect: "terminate" }),
      line("reject", "2", { lineId: "2", description: "Resto rechazado" }),
    ],
    recordedAt: "2026-03-14T10:00:00.000Z",
    idempotencyKey: "res-r3-002-terminate-pg-v2",
  });
  const r302TerminateReservations = (
    await store.claims.listReservationsByGrant(GrantId.from(r302TerminateGrant.id))
  )
    .filter((item) => item.claimId.value === r302TerminateClaim.id)
    .map((item) => ({
      ...reservationView(item),
      executedBaseline: item.executedBaseline,
    }));
  const r302TerminateBefore = (
    await ctx.grantQueries.getCoverage({
      grantId: r302TerminateGrant.id,
      at: "2026-03-15T10:00:00.000Z",
    })
  ).balance;
  const r302TerminateAt = (
    await ctx.grantQueries.getCoverage({
      grantId: r302TerminateGrant.id,
      at: "2026-03-20T10:00:00.000Z",
    })
  ).balance;
  const r302TerminateBlocked = await rejection(
    ctx.grants.cancelGrant({
      grantId: r302TerminateGrant.id,
      actorId: "actor-cancel",
      reason: "Anular con terminacion",
      recordedAt: "2026-03-20T10:00:00.000Z",
      idempotencyKey: "cancel-r3-002-terminate-pg-after",
    }),
  );

  return {
    r301Revision: r301Revision.revision,
    r301Reservations,
    r301Before,
    r301AtSecond,
    r301AtThird,
    r301BlockedSecond,
    r301BlockedThird,
    r302PreserveAfter: {
      status: r302PreserveAfter.status,
      closedAt: r302PreserveAfter.closedAt ?? null,
    },
    r302PreserveReservations,
    r302PreserveActive,
    r302PreserveBefore,
    r302PreserveBlocked,
    r302PreserveAt,
    r302PreserveCancelled: r302PreserveCancelled.status,
    r302TerminateReservations,
    r302TerminateBefore,
    r302TerminateAt,
    r302TerminateBlocked,
  };
}

test("executions repository: R3-001 baseline attribution and R3-002 pre-finalized resolutions match memory and PG constraints", async () => {
  const memory = await findingRegressionsScenario(
    new InMemoryWarrantyPolicyStore(new CompanyScope("company-a", "actor-1")),
  );
  await withDatabase(
    async (admin, app) => {
      const postgres = await findingRegressionsScenario(
        new PostgresWarrantyPolicyStore(app, new CompanyScope("company-a", "actor-1")),
      );
      assert.deepEqual(postgres, memory);
      assert.equal(postgres.r301Revision, 2);
      assert.deepEqual(
        postgres.r301Reservations.map((item) => [
          item.revision,
          item.lineId,
          item.quantity,
          item.executedBaseline,
          item.status,
        ]),
        [
          [1, "1", "3", "0", "consumed"],
          [1, "2", "1", "0", "released"],
          [2, "1", "1", "3", "active"],
        ],
      );
      assert.deepEqual(postgres.r301Before, {
        granted: "5",
        pending: "0",
        reserved: "3",
        transferred: "0",
        terminated: "1",
        available: "1",
      });
      assert.deepEqual(postgres.r301AtSecond, {
        granted: "5",
        pending: "0",
        reserved: "2",
        transferred: "0",
        terminated: "2",
        available: "1",
      });
      assert.deepEqual(postgres.r301AtThird, {
        granted: "5",
        pending: "0",
        reserved: "1",
        transferred: "0",
        terminated: "3",
        available: "1",
      });
      assert.equal(postgres.r301BlockedSecond.name, "ClaimInsufficientCoverageError");
      assert.match(postgres.r301BlockedSecond.message, /available coverage 1/);
      assert.equal(postgres.r301BlockedThird.name, "ClaimInsufficientCoverageError");
      assert.match(postgres.r301BlockedThird.message, /available coverage 1/);

      assert.deepEqual(postgres.r302PreserveAfter, {
        status: "resolved",
        closedAt: "2026-03-14T10:00:00.000Z",
      });
      assert.deepEqual(
        postgres.r302PreserveReservations.map((item) => [
          item.revision,
          item.lineId,
          item.quantity,
          item.executedBaseline,
          item.status,
          item.releasedAt,
          item.releasedActorId,
          item.releaseReason,
        ]),
        [
          [
            1,
            "1",
            "3",
            "0",
            "released",
            "2026-03-14T10:00:00.000Z",
            "actor-resolution",
            "Cierre con ejecucion futura",
          ],
          [
            2,
            "1",
            "1",
            "0",
            "released",
            "2026-03-20T10:00:00.000Z",
            "actor-resolution",
            "Cierre con ejecucion futura",
          ],
        ],
      );
      assert.equal(postgres.r302PreserveActive, 0);
      assert.deepEqual(postgres.r302PreserveBefore, {
        granted: "5",
        pending: "0",
        reserved: "1",
        transferred: "0",
        terminated: "0",
        available: "4",
      });
      assert.equal(
        postgres.r302PreserveBlocked.name,
        "GrantCancellationBlockedByReservationsError",
      );
      assert.deepEqual(postgres.r302PreserveAt, {
        granted: "5",
        pending: "0",
        reserved: "0",
        transferred: "0",
        terminated: "0",
        available: "5",
      });
      assert.equal(postgres.r302PreserveCancelled, "cancelled");

      assert.deepEqual(
        postgres.r302TerminateReservations.map((item) => [
          item.revision,
          item.lineId,
          item.status,
          item.releasedAt,
          item.releasedActorId,
          item.releaseReason,
        ]),
        [
          [
            1,
            "1",
            "released",
            "2026-03-14T10:00:00.000Z",
            "actor-resolution",
            "Cierre terminando cobertura",
          ],
          [
            2,
            "1",
            "consumed",
            "2026-03-20T10:00:00.000Z",
            "actor-resolution",
            "Cierre terminando cobertura",
          ],
        ],
      );
      assert.deepEqual(postgres.r302TerminateBefore, {
        granted: "5",
        pending: "0",
        reserved: "1",
        transferred: "0",
        terminated: "0",
        available: "4",
      });
      assert.deepEqual(postgres.r302TerminateAt, {
        granted: "5",
        pending: "0",
        reserved: "0",
        transferred: "0",
        terminated: "1",
        available: "4",
      });
      assert.equal(postgres.r302TerminateBlocked.name, "GrantCancellationBlockedByExecutionsError");

      const baselines = await admin.query(
        `select revision, line_id, executed_baseline
           from warranty.grant_coverage_reservations
          where company_id = 'company-a' and claim_id = 'claim-r3-001-pg'
          order by revision asc, line_id collate "C" asc`,
      );
      assert.deepEqual(baselines.rows, [
        { revision: 1, line_id: "1", executed_baseline: "0" },
        { revision: 1, line_id: "2", executed_baseline: "0" },
        { revision: 2, line_id: "1", executed_baseline: "3" },
      ]);
      const baselineConstraint = await admin.query(
        `select pg_get_constraintdef(oid) as definition
           from pg_constraint
          where conname = 'grant_coverage_reservations_baseline_check'`,
      );
      assert.match(baselineConstraint.rows[0]?.definition ?? "", /executed_baseline/);
      await admin.query("begin");
      try {
        await assert.rejects(
          admin.query(
            `update warranty.grant_coverage_reservations
                set executed_baseline = '1'
              where company_id = 'company-a' and claim_id = 'claim-r3-001-pg'
                and revision = 2 and line_id = '1'`,
          ),
          (error) => error.code === "55000" && /baseline|immutable/i.test(error.message),
        );
      } finally {
        await admin.query("rollback");
      }
    },
    { max: 1 },
  );
});
