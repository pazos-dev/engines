import test from "node:test";
import assert from "node:assert/strict";
import {
  ClaimCommands,
  ClaimQueries,
  CompanyScope,
  GrantCommands,
  GrantQueries,
  OutboxError,
  PolicyCommands,
} from "../../core/dist/internal.js";
import { PostgresWarrantyPolicyStore } from "../dist/index.js";
import { withDatabase } from "./support/database.mjs";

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

function line(kind, quantity, overrides = {}) {
  return { kind, quantity, ...overrides };
}

function commandsFor(store, prefix = "ce") {
  return {
    policies: new PolicyCommands(store, { idGenerator: createIds(`${prefix}-pol`) }),
    grants: new GrantCommands(store, {
      idGenerator: createIds(`${prefix}-gr`),
      clock: fixedClock("2026-01-01T00:00:00.000Z"),
    }),
    claims: new ClaimCommands(store, {
      idGenerator: createIds(`${prefix}-claim`),
      clock: fixedClock(),
    }),
    grantQueries: new GrantQueries(store),
    claimQueries: new ClaimQueries(store),
  };
}

async function seedGrant(
  ctx,
  { grantId, policyId, quantity = "5", replacementPolicy = "remaining" },
) {
  await ctx.policies.createPolicy(policyInput({ id: policyId, replacementPolicy }));
  await ctx.policies.createPolicySnapshot({ policyId, tracking: "quantity" });
  return ctx.grants.registerManualGrant({
    id: grantId,
    direction: "issued",
    subject: quantitySubject(quantity),
    counterpartyId: "counterparty-events",
    snapshot: { source: "policy", policyId, policyVersion: 1, tracking: "quantity" },
    actorId: "actor-grant",
    reason: "Alta manual",
    idempotencyKey: `manual-${grantId}`,
    recordedAt: "2026-02-01T00:00:00.000Z",
    startsAt: "2026-03-01T00:00:00.000Z",
  });
}

async function openReviewed(ctx, grantId, quantity, id) {
  const opened = await ctx.claims.openClaim({
    id,
    grantId,
    counterpartyId: "counterparty-events",
    quantity,
    description: "Falla de motor",
    evidence: [
      {
        documentId: `${id}-doc`,
        kind: "purchase-proof",
        addedAt: "2026-03-09T10:00:00.000Z",
        actorId: "actor-open",
      },
    ],
    actorId: "actor-open",
    openedAt: "2026-03-10T10:00:00.000Z",
    idempotencyKey: `open-${id}`,
  });
  return ctx.claims.startClaimReview({
    claimId: opened.id,
    expectedVersion: 1,
    actorId: "actor-review",
    at: "2026-03-11T09:00:00.000Z",
    idempotencyKey: `review-${id}`,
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
      resourceId: `wo-${claimId}-${lineId}`,
    },
    actorId: "actor-exec",
    idempotencyKey: `exec-${claimId}-${lineId}`,
    ...overrides,
  };
}

function parsePayload(row) {
  return typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload;
}

function assertNoCompanyId(payload) {
  assert.equal("companyId" in payload, false);
}

test("claim events: PostgreSQL persists claim, resolution, execution and termination events with producer, version and RLS", async () => {
  await withDatabase(async (admin, app) => {
    const company = "company-claim-events";
    const scope = new CompanyScope(company, "scope-actor");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store);
    const grant = await seedGrant(ctx, {
      grantId: "ce-grant",
      policyId: "ce-policy",
      quantity: "3",
    });
    const claim = await openReviewed(ctx, grant.id, "2", "ce-claim");
    await ctx.claims.reviseResolution({
      claimId: claim.id,
      expectedVersion: 2,
      actorId: "actor-resolution",
      reason: "Decision",
      lines: [
        line("refund", "1", { lineId: "1", effect: "terminate" }),
        line("repair", "1", { lineId: "2" }),
      ],
      recordedAt: "2026-03-11T10:00:00.000Z",
      idempotencyKey: "ce-res-1",
    });
    await ctx.claims.approveClaim({
      claimId: claim.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-12T10:00:00.000Z",
      idempotencyKey: "ce-approve",
    });
    await ctx.claims.confirmExecution(
      executionInput(claim.id, "1", "1", {
        expectedVersion: 4,
        executionId: "ce-exec-refund",
        idempotencyKey: "ce-exec-refund",
        reference: {
          source: "billing",
          resourceType: "refund-confirmation",
          resourceId: "ce-refund",
        },
      }),
    );
    const secondInput = executionInput(claim.id, "2", "1", {
      expectedVersion: 5,
      executionId: "ce-exec-repair",
      occurredAt: "2026-03-13T11:00:00.000Z",
      recordedAt: "2026-03-13T11:05:00.000Z",
      idempotencyKey: "ce-exec-repair",
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "ce-wo",
      },
    });
    const resolved = await ctx.claims.confirmExecution(secondInput);
    assert.equal(resolved.status, "resolved");

    const queryRows = async () => {
      const result = await admin.query(
        `select id, topic, aggregate_id, idempotency_key, producer, company_id, payload
           from warranty.outbox_message
          where company_id = $1
          order by id collate "C"`,
        [company],
      );
      return result.rows;
    };
    const rows = await queryRows();
    assert.deepEqual(
      rows.map((row) => [row.id, row.topic, row.aggregate_id, row.idempotency_key]),
      [
        [
          "claim-approved:ce-claim:4",
          "warranty.claim-approved",
          "ce-claim",
          "claim:ce-claim:approved:4",
        ],
        [
          "claim-execution-confirmed:ce-exec-refund",
          "warranty.execution-confirmed",
          "ce-claim",
          "execution:ce-exec-refund:confirmed",
        ],
        [
          "claim-execution-confirmed:ce-exec-repair",
          "warranty.execution-confirmed",
          "ce-claim",
          "execution:ce-exec-repair:confirmed",
        ],
        ["claim-opened:ce-claim", "warranty.claim-opened", "ce-claim", "claim:ce-claim:opened"],
        [
          "claim-resolution-revised:ce-claim:1",
          "warranty.resolution-revised",
          "ce-claim",
          "claim:ce-claim:resolution:1",
        ],
        [
          "claim-resolved:ce-claim:6",
          "warranty.claim-resolved",
          "ce-claim",
          "claim:ce-claim:resolved:6",
        ],
        [
          "coverage-terminated:ce-exec-refund",
          "warranty.coverage-terminated",
          "ce-grant",
          "execution:ce-exec-refund:coverage-terminated",
        ],
        [
          "grant-registered:ce-grant",
          "warranty.grant-registered",
          "ce-grant",
          "grant:ce-grant:registered",
        ],
      ],
    );
    for (const row of rows) {
      assert.equal(row.producer, "warranty");
      assert.equal(row.company_id, company);
      const payload = parsePayload(row);
      assert.equal(payload.payloadVersion, 1);
      assertNoCompanyId(payload);
    }
    const openedPayload = parsePayload(rows.find((row) => row.id === "claim-opened:ce-claim"));
    assert.equal(openedPayload.status, "open");
    assert.equal(openedPayload.quantity, "2");
    const resolvedPayload = parsePayload(
      rows.find((row) => row.id === "claim-resolved:ce-claim:6"),
    );
    assert.equal(resolvedPayload.cause, "execution");
    assert.equal(resolvedPayload.executionId, "ce-exec-repair");
    const terminatedPayload = parsePayload(
      rows.find((row) => row.id === "coverage-terminated:ce-exec-refund"),
    );
    assert.equal(terminatedPayload.effect, "terminate");
    assert.equal(terminatedPayload.kind, "refund");

    await ctx.claims.confirmExecution(secondInput);
    assert.equal((await queryRows()).length, 8);

    const otherScope = new CompanyScope("company-claim-events-b", "scope-b");
    const otherStore = new PostgresWarrantyPolicyStore(app, otherScope);
    const otherCtx = commandsFor(otherStore, "cb");
    const otherGrant = await seedGrant(otherCtx, {
      grantId: "cb-grant",
      policyId: "cb-policy",
      quantity: "1",
    });
    await otherCtx.claims.openClaim({
      id: "cb-claim",
      grantId: otherGrant.id,
      counterpartyId: "counterparty-events",
      quantity: "1",
      description: "Otra empresa",
      actorId: "actor-open-b",
      openedAt: "2026-03-10T10:00:00.000Z",
      idempotencyKey: "cb-open",
    });
    const otherRows = await admin.query(
      "select count(*)::int as count from warranty.outbox_message where company_id = $1",
      ["company-claim-events-b"],
    );
    assert.equal(otherRows.rows[0].count, 2);

    const noContext = await app.connect();
    try {
      const counted = await noContext.query(
        "select count(*)::int as count from warranty.outbox_message",
      );
      assert.equal(counted.rows[0].count, 0);
    } finally {
      noContext.release();
    }
    const scoped = await app.connect();
    try {
      await scoped.query("begin");
      await scoped.query("select set_config('app.company_id', $1, true)", [company]);
      const visible = await scoped.query(
        'select id from warranty.outbox_message order by id collate "C"',
      );
      assert.equal(visible.rows.length, 8);
      assert.equal(
        visible.rows.some((row) => row.id === "claim-opened:cb-claim"),
        false,
      );
      await scoped.query("rollback");
    } finally {
      scoped.release();
    }

    const coordinator = await admin.connect();
    try {
      await coordinator.query("begin");
      await coordinator.query("set local role erp_outbox_coordinator");
      const seen = await coordinator.query(
        `select company_id, producer, id, payload
           from warranty.outbox_message
          where id in ('claim-opened:ce-claim', 'claim-opened:cb-claim')
          order by company_id`,
      );
      assert.deepEqual(
        seen.rows.map((row) => [row.company_id, row.producer, row.id]),
        [
          ["company-claim-events", "warranty", "claim-opened:ce-claim"],
          ["company-claim-events-b", "warranty", "claim-opened:cb-claim"],
        ],
      );
      for (const row of seen.rows) {
        assert.equal(parsePayload(row).payloadVersion, 1);
      }
      await coordinator.query("rollback");
    } finally {
      coordinator.release();
    }
  });
});

test("claim events: PostgreSQL rolls back claim and outbox atomically and invalid commands emit nothing", async () => {
  await withDatabase(async (admin, app) => {
    const company = "company-claim-rollback";
    const scope = new CompanyScope(company, "scope-actor");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store);
    await seedGrant(ctx, { grantId: "cr-grant", policyId: "cr-policy", quantity: "2" });
    await store.run(scope, () =>
      store.outbox.enqueue({
        id: "claim-opened:cr-atomic",
        topic: "warranty.claim-opened",
        aggregateId: "cr-atomic",
        idempotencyKey: "claim:cr-atomic:opened",
        payload: { payloadVersion: 1 },
      }),
    );
    await assert.rejects(
      () =>
        ctx.claims.openClaim({
          id: "cr-atomic",
          grantId: "cr-grant",
          counterpartyId: "counterparty-events",
          quantity: "1",
          description: "Falla",
          actorId: "actor-open",
          openedAt: "2026-03-10T10:00:00.000Z",
          idempotencyKey: "cr-open-atomic",
        }),
      (error) => error instanceof OutboxError && error.code === "OUTBOX_DUPLICATE_MESSAGE",
    );
    const afterRollback = await admin.query(
      `select
         (select count(*)::int from warranty.claims where company_id = $1) as claims,
         (select count(*)::int from warranty.idempotency_keys
           where company_id = $1 and key = 'cr-open-atomic') as open_keys,
         (select count(*)::int from warranty.outbox_message where company_id = $1) as messages`,
      [company],
    );
    assert.deepEqual(afterRollback.rows[0], { claims: 0, open_keys: 0, messages: 2 });

    const claim = await openReviewed(ctx, "cr-grant", "1", "cr-claim");
    const beforeInvalid = await admin.query(
      "select count(*)::int as count from warranty.outbox_message where company_id = $1",
      [company],
    );
    await assert.rejects(
      () =>
        ctx.claims.rejectClaim({
          claimId: claim.id,
          expectedVersion: 2,
          actorId: "actor-reject",
          idempotencyKey: "cr-invalid-reject",
        }),
      (error) => error.name === "ClaimResolutionRequiredError",
    );
    await assert.rejects(
      () =>
        ctx.claims.confirmExecution(
          executionInput(claim.id, "missing", "1", {
            expectedVersion: 2,
            executionId: "cr-invalid-exec",
            idempotencyKey: "cr-invalid-exec",
          }),
        ),
      (error) => error.name === "ClaimExecutionNotAllowedError",
    );
    const afterInvalid = await admin.query(
      "select count(*)::int as count from warranty.outbox_message where company_id = $1",
      [company],
    );
    assert.equal(afterInvalid.rows[0].count, beforeInvalid.rows[0].count);
  });
});

test("claim events: PostgreSQL persists replacement events atomically and supports out-of-order retry delivery", async () => {
  await withDatabase(async (admin, app) => {
    const company = "company-replacement-events";
    const scope = new CompanyScope(company, "scope-actor");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store, "re");
    const grant = await seedGrant(ctx, {
      grantId: "re-grant",
      policyId: "re-policy",
      quantity: "2",
      replacementPolicy: "remaining",
    });
    const claim = await openReviewed(ctx, grant.id, "2", "re-claim");
    await ctx.claims.reviseResolution({
      claimId: claim.id,
      expectedVersion: 2,
      actorId: "actor-resolution",
      reason: "Reemplazo",
      lines: [line("replacement", "2")],
      recordedAt: "2026-03-11T10:00:00.000Z",
      idempotencyKey: "re-res-1",
    });
    await ctx.claims.approveClaim({
      claimId: claim.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-12T10:00:00.000Z",
      idempotencyKey: "re-approve",
    });
    const replacementInput = {
      claimId: claim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "2",
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "re-rd-1",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "2",
        physicalReferences: [],
      },
      successorGrantId: "re-successor",
      executionId: "re-exec",
      transferId: "re-transfer",
      actorId: "actor-exec",
      idempotencyKey: "re-replace",
    };
    await ctx.claims.confirmReplacement(replacementInput);

    const outboxQuery = () =>
      admin.query(
        `select id, topic, aggregate_id, idempotency_key, producer, payload
           from warranty.outbox_message
          where company_id = $1
          order by id collate "C"`,
        [company],
      );
    const firstRows = (await outboxQuery()).rows;
    const expectedIds = [
      "claim-approved:re-claim:4",
      "claim-execution-confirmed:re-exec",
      "claim-opened:re-claim",
      "claim-resolution-revised:re-claim:1",
      "claim-resolved:re-claim:5",
      "coverage-transferred:re-transfer",
      "grant-registered:re-grant",
      "grant-registered:re-successor",
    ];
    assert.deepEqual(
      firstRows.map((row) => row.id),
      expectedIds,
    );
    for (const row of firstRows) {
      assert.equal(row.producer, "warranty");
      const payload = parsePayload(row);
      assert.equal(payload.payloadVersion, 1);
      assertNoCompanyId(payload);
    }
    const executionPayload = parsePayload(
      firstRows.find((row) => row.id === "claim-execution-confirmed:re-exec"),
    );
    assert.equal(executionPayload.kind, "replacement");
    assert.equal(executionPayload.effect, "transfer");
    assert.equal(executionPayload.successorGrantId, "re-successor");
    assert.equal(executionPayload.transferId, "re-transfer");
    assert.equal(executionPayload.claimStatus, "resolved");
    assert.equal(executionPayload.claimVersion, 5);
    const resolvedPayload = parsePayload(
      firstRows.find((row) => row.id === "claim-resolved:re-claim:5"),
    );
    assert.equal(resolvedPayload.cause, "replacement");
    assert.equal(resolvedPayload.executionId, "re-exec");

    await ctx.claims.confirmReplacement(replacementInput);
    assert.equal((await outboxQuery()).rows.length, expectedIds.length);

    await store.run(scope, async () => {
      await store.outbox.addDelivery({
        messageId: "claim-execution-confirmed:re-exec",
        consumer: "host-workorder",
      });
      await store.outbox.addDelivery({
        messageId: "claim-opened:re-claim",
        consumer: "host-workorder",
      });
    });
    const firstClaim = await store.run(scope, () =>
      store.outbox.claim({
        consumer: "host-workorder",
        worker: "worker-1",
        limit: 1,
        leaseMs: 60_000,
        maxAttempts: 3,
      }),
    );
    assert.equal(firstClaim.length, 1);
    assert.equal(firstClaim[0].messageId, "claim-execution-confirmed:re-exec");
    assert.equal(firstClaim[0].payload.payloadVersion, 1);
    const failed = await store.run(scope, () =>
      store.outbox.markFailed({
        messageId: firstClaim[0].messageId,
        consumer: "host-workorder",
        claimId: firstClaim[0].claimId,
        error: "host busy",
        maxAttempts: 3,
        baseDelayMs: 0,
        maxDelayMs: 0,
      }),
    );
    assert.equal(failed.status, "pending");
    assert.equal(failed.attempts, 1);
    const secondClaim = await store.run(scope, () =>
      store.outbox.claim({
        consumer: "host-workorder",
        worker: "worker-2",
        limit: 1,
        leaseMs: 60_000,
        maxAttempts: 3,
      }),
    );
    assert.equal(secondClaim.length, 1);
    assert.equal(secondClaim[0].messageId, "claim-opened:re-claim");
    assert.equal(secondClaim[0].attempts, 1);
    assert.equal(
      await store.run(scope, () =>
        store.outbox.markDone({
          messageId: secondClaim[0].messageId,
          consumer: "host-workorder",
          claimId: secondClaim[0].claimId,
        }),
      ),
      true,
    );
    const thirdClaim = await store.run(scope, () =>
      store.outbox.claim({
        consumer: "host-workorder",
        worker: "worker-3",
        limit: 1,
        leaseMs: 60_000,
        maxAttempts: 3,
      }),
    );
    assert.equal(thirdClaim.length, 1);
    assert.equal(thirdClaim[0].messageId, "claim-execution-confirmed:re-exec");
    assert.equal(thirdClaim[0].attempts, 2);
    assert.equal(
      await store.run(scope, () =>
        store.outbox.markDone({
          messageId: thirdClaim[0].messageId,
          consumer: "host-workorder",
          claimId: thirdClaim[0].claimId,
        }),
      ),
      true,
    );
    const statuses = await admin.query(
      `select message_id, status, attempts
         from warranty.outbox_delivery
        where company_id = $1
        order by message_id collate "C"`,
      [company],
    );
    assert.deepEqual(statuses.rows, [
      { message_id: "claim-execution-confirmed:re-exec", status: "done", attempts: 2 },
      { message_id: "claim-opened:re-claim", status: "done", attempts: 1 },
    ]);
  });
});

test("claim events: PostgreSQL persists resolution-revised status/version and per-line executed/pending", async () => {
  await withDatabase(async (admin, app) => {
    const company = "company-resolution-fields";
    const scope = new CompanyScope(company, "scope-actor");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store, "rf");
    const grant = await seedGrant(ctx, {
      grantId: "rf-grant",
      policyId: "rf-policy",
      quantity: "6",
    });
    const claim = await openReviewed(ctx, grant.id, "6", "rf-claim");
    await ctx.claims.reviseResolution({
      claimId: claim.id,
      expectedVersion: 2,
      actorId: "actor-resolution",
      reason: "Inicial",
      lines: [
        line("repair", "5", { lineId: "1" }),
        line("reject", "1", { lineId: "2", description: "Sin cobertura" }),
      ],
      recordedAt: "2026-03-11T10:00:00.000Z",
      idempotencyKey: "rf-res-1",
    });
    await ctx.claims.approveClaim({
      claimId: claim.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-12T10:00:00.000Z",
      idempotencyKey: "rf-approve",
    });
    await ctx.claims.confirmExecution(
      executionInput(claim.id, "1", "2", {
        expectedVersion: 4,
        executionId: "rf-exec-partial",
        idempotencyKey: "rf-exec-partial",
      }),
    );
    await ctx.claims.reviseResolution({
      claimId: claim.id,
      expectedVersion: 5,
      actorId: "actor-resolution",
      reason: "Mantener pendiente",
      lines: [
        line("repair", "5", { lineId: "1" }),
        line("reject", "1", { lineId: "2", description: "Sin cobertura" }),
      ],
      recordedAt: "2026-03-14T10:00:00.000Z",
      idempotencyKey: "rf-res-2",
    });
    const partialRow = (
      await admin.query(
        `select payload from warranty.outbox_message
          where company_id = $1 and id = 'claim-resolution-revised:rf-claim:2'`,
        [company],
      )
    ).rows[0];
    assert.ok(partialRow);
    const partialPayload = parsePayload(partialRow);
    assert.deepEqual(partialPayload, {
      payloadVersion: 1,
      claimId: "rf-claim",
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
    assertNoCompanyId(partialPayload);
    assert.equal("history" in partialPayload, false);

    const secondGrant = await seedGrant(ctx, {
      grantId: "rf2-grant",
      policyId: "rf2-policy",
      quantity: "3",
    });
    const secondClaim = await openReviewed(ctx, secondGrant.id, "3", "rf2-claim");
    await ctx.claims.reviseResolution({
      claimId: secondClaim.id,
      expectedVersion: 2,
      actorId: "actor-resolution",
      reason: "Devolucion y reparacion",
      lines: [
        line("refund", "2", { lineId: "1", effect: "terminate" }),
        line("repair", "1", { lineId: "2" }),
      ],
      recordedAt: "2026-03-11T10:00:00.000Z",
      idempotencyKey: "rf2-res-1",
    });
    await ctx.claims.approveClaim({
      claimId: secondClaim.id,
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-12T10:00:00.000Z",
      idempotencyKey: "rf2-approve",
    });
    await ctx.claims.confirmExecution(
      executionInput(secondClaim.id, "1", "2", {
        expectedVersion: 4,
        executionId: "rf2-exec",
        idempotencyKey: "rf2-exec",
        reference: {
          source: "billing",
          resourceType: "refund-confirmation",
          resourceId: "rf2-refund",
        },
      }),
    );
    await ctx.claims.reviseResolution({
      claimId: secondClaim.id,
      expectedVersion: 5,
      actorId: "actor-resolution",
      reason: "Rechazar pendiente",
      lines: [
        line("refund", "2", { lineId: "1", effect: "terminate" }),
        line("reject", "1", { lineId: "2", description: "Sin cobertura" }),
      ],
      recordedAt: "2026-03-14T10:00:00.000Z",
      idempotencyKey: "rf2-res-2",
    });
    const resolvedRow = (
      await admin.query(
        `select payload from warranty.outbox_message
          where company_id = $1 and id = 'claim-resolution-revised:rf2-claim:2'`,
        [company],
      )
    ).rows[0];
    const resolvedPayload = parsePayload(resolvedRow);
    assert.equal(resolvedPayload.claimStatus, "resolved");
    assert.equal(resolvedPayload.version, 6);
    assert.deepEqual(resolvedPayload.lines, [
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
        description: "Sin cobertura",
        executedQuantity: "0",
        pendingQuantity: "0",
      },
    ]);
  });
});

test("claim events: PostgreSQL isolates coverage-terminated ids for opaque ids with separators", async () => {
  await withDatabase(async (admin, app) => {
    const company = "company-colon-events";
    const scope = new CompanyScope(company, "scope-actor");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store, "cl");
    const pairs = [
      {
        grantId: "grant:a:b",
        execId: "exec-c",
        policyId: "cl-policy-a",
        claimId: "cl-claim-a",
        refundId: "cl-refund-a",
      },
      {
        grantId: "grant:a",
        execId: "b:exec-c",
        policyId: "cl-policy-b",
        claimId: "cl-claim-b",
        refundId: "cl-refund-b",
      },
    ];
    for (const pair of pairs) {
      await seedGrant(ctx, {
        grantId: pair.grantId,
        policyId: pair.policyId,
        quantity: "1",
      });
      const claim = await openReviewed(ctx, pair.grantId, "1", pair.claimId);
      await ctx.claims.reviseResolution({
        claimId: claim.id,
        expectedVersion: 2,
        actorId: "actor-resolution",
        reason: "Terminar",
        lines: [line("refund", "1", { lineId: "1", effect: "terminate" })],
        recordedAt: "2026-03-11T10:00:00.000Z",
        idempotencyKey: `cl-res-${pair.claimId}`,
      });
      await ctx.claims.approveClaim({
        claimId: claim.id,
        expectedVersion: 3,
        actorId: "actor-approve",
        at: "2026-03-12T10:00:00.000Z",
        idempotencyKey: `cl-approve-${pair.claimId}`,
      });
      await ctx.claims.confirmExecution(
        executionInput(claim.id, "1", "1", {
          expectedVersion: 4,
          executionId: pair.execId,
          idempotencyKey: `cl-exec-${pair.claimId}`,
          reference: {
            source: "billing",
            resourceType: "refund-confirmation",
            resourceId: pair.refundId,
          },
        }),
      );
    }
    const rows = (
      await admin.query(
        `select id, idempotency_key, payload from warranty.outbox_message
          where company_id = $1 and topic = 'warranty.coverage-terminated'
          order by id collate "C"`,
        [company],
      )
    ).rows;
    assert.deepEqual(
      rows.map((row) => [row.id, row.idempotency_key]),
      [
        ["coverage-terminated:b:exec-c", "execution:b:exec-c:coverage-terminated"],
        ["coverage-terminated:exec-c", "execution:exec-c:coverage-terminated"],
      ],
    );
    const payloads = rows.map((row) => parsePayload(row));
    assert.deepEqual(
      payloads.map((payload) => [payload.executionId, payload.grantId]),
      [
        ["b:exec-c", "grant:a"],
        ["exec-c", "grant:a:b"],
      ],
    );
  });
});
