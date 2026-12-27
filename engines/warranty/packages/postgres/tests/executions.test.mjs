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
} from "@pazos-dev/warranty-core";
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
      source: "work-order",
      resourceType: "workOrder",
      resourceId: `wo-${claimId}-${lineId}-${quantity}`,
    },
    actorId: "actor-exec",
    idempotencyKey: `exec-${claimId}-${lineId}-${quantity}`,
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
        source: "work-order",
        resourceType: "workOrder",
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
        resourceType: "refund",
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
      `select count(*)::int as count from warranty.outbox_message
        where topic like 'warranty.claim%' or topic like 'warranty.execution%'
           or topic like 'warranty.resolution%'`,
    );
    assert.equal(outbox.rows[0].count, 0);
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
          reference: { source: "work-order", resourceType: "workOrder", resourceId: "wo-a" },
          recordedAt: "2026-03-13T10:05:00.000Z",
        }),
      ),
      ctx.claims.confirmExecution(
        executionInput(claim.id, "1", "1", {
          expectedVersion: 4,
          idempotencyKey: "race-version-b",
          reference: { source: "work-order", resourceType: "workOrder", resourceId: "wo-b" },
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
          source: "work-order",
          resourceType: "workOrder",
          resourceId: `wo-retry-${loserKey}`,
        },
        recordedAt: "2026-03-13T10:07:00.000Z",
      }),
    );
    assert.equal(retry.status, "resolved");
    assert.equal(retry.version, 6);
  });
});

test("executions repository: concurrent same business reference across claims lets one win", async () => {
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
      source: "work-order",
      resourceType: "workOrder",
      resourceId: "wo-shared-race",
    };
    const results = await Promise.allSettled([
      ctx.claims.confirmExecution(
        executionInput(claimA.id, "1", "1", {
          expectedVersion: 4,
          idempotencyKey: "race-ref-a",
          reference: sharedReference,
          recordedAt: "2026-03-13T10:05:00.000Z",
        }),
      ),
      ctx.claims.confirmExecution(
        executionInput(claimB.id, "1", "1", {
          expectedVersion: 4,
          idempotencyKey: "race-ref-b",
          reference: sharedReference,
          recordedAt: "2026-03-13T10:05:00.000Z",
        }),
      ),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.name, "ExecutionReferenceConflictError");
    const claims = [
      await ctx.claimQueries.getClaim(claimA.id),
      await ctx.claimQueries.getClaim(claimB.id),
    ];
    assert.deepEqual(claims.map((claim) => claim.status).toSorted(), ["approved", "resolved"]);
    const loser = claims.find((claim) => claim.status === "approved");
    assert.equal(loser.version, 4);
    const executions = await store.claims.listExecutionsByGrant(GrantId.from(grant.id));
    assert.equal(executions.length, 1);
    const loserExecutions = await ctx.claimQueries.getClaimExecutions(loser.id);
    assert.deepEqual(loserExecutions, []);
    const winner = claims.find((claim) => claim.status === "resolved");
    const winnerReservations = await store.claims.listReservationsByGrant(GrantId.from(grant.id));
    assert.equal(
      winnerReservations.find((item) => item.claimId.value === loser.id).status,
      "active",
    );
    assert.equal(
      winnerReservations.find((item) => item.claimId.value === winner.id).status,
      "released",
    );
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
      const execution = await ctxA.claims.confirmExecution(
        executionInput(claimA.id, "1", "1", {
          expectedVersion: 4,
          idempotencyKey: "exec-ca-row",
          recordedAt: "2026-03-13T10:05:00.000Z",
        }),
      );
      assert.equal(execution.status, "resolved");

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
          "work-order",
          "workOrder",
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
        await expectSqlError(
          insertSql,
          [...valid.slice(0, 11), "wo-claim-exec-ca-1-1", ...valid.slice(12)],
          (error) =>
            error.code === "23505" && error.constraint === "claim_executions_reference_key",
        );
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
                     'work-order', 'workOrder', 'wo-no-context', now(), now())`,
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
                     'work-order', 'workOrder', 'wo-cross', now(), now())`,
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
        source: "work-order",
        resourceType: "workOrder",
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
        resourceType: "refund",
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
        resourceType: "refund",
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
          source: "work-order",
          resourceType: "workOrder",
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
        resourceType: "refund",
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
        source: "work-order",
        resourceType: "workOrder",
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
          resourceType: "refund",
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
