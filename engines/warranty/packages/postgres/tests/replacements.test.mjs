import test from "node:test";
import assert from "node:assert/strict";
import {
  ClaimCommands,
  ClaimQueries,
  CompanyScope,
  GrantCommands,
  GrantQueries,
  IdempotencyError,
  InMemoryWarrantyPolicyStore,
  PolicyCommands,
  WarrantyFactCommands,
} from "../../core/dist/internal.js";
import { PostgresWarrantyPolicyStore } from "../dist/index.js";
import { withDatabase } from "./support/database.mjs";
import { quantityDeliveryEnvelope } from "../../core/tests/support/billing-warranty-fixtures.mjs";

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

function commandsFor(store, prefix = "id") {
  return {
    policies: new PolicyCommands(store, { idGenerator: createIds(`${prefix}-policy`) }),
    grants: new GrantCommands(store, {
      idGenerator: createIds(`${prefix}-grant`),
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

async function seedGrant(
  ctx,
  { id = "grant-1", policyId = "policy-1", quantity = "3", replacementPolicy = "remaining" } = {},
) {
  await ctx.policies.createPolicy(policyInput({ id: policyId, replacementPolicy }));
  await ctx.policies.createPolicySnapshot({ policyId, tracking: "quantity" });
  return ctx.grants.registerManualGrant({
    id,
    direction: "issued",
    subject: quantitySubject(quantity),
    counterpartyId: "counterparty-1",
    snapshot: { source: "policy", policyId, policyVersion: 1, tracking: "quantity" },
    actorId: "actor-grant",
    reason: "Alta manual",
    idempotencyKey: `manual-${id}`,
    recordedAt: "2026-02-01T00:00:00.000Z",
    startsAt: "2026-03-01T00:00:00.000Z",
  });
}

async function seedApprovedClaim(ctx, grantId, quantity, claimId, line) {
  const opened = await ctx.claims.openClaim({
    id: claimId,
    grantId,
    counterpartyId: "counterparty-1",
    quantity,
    description: "Falla de motor",
    actorId: "actor-open",
    openedAt: "2026-03-10T10:00:00.000Z",
    idempotencyKey: `open-${claimId}`,
  });
  await ctx.claims.startClaimReview({
    claimId: opened.id,
    expectedVersion: 1,
    actorId: "actor-review",
    at: "2026-03-11T09:00:00.000Z",
    idempotencyKey: `review-${claimId}`,
  });
  await ctx.claims.reviseResolution({
    claimId: opened.id,
    expectedVersion: 2,
    actorId: "actor-resolution",
    reason: "Reemplazo aprobado",
    lines: [line],
    recordedAt: "2026-03-11T10:00:00.000Z",
    idempotencyKey: `res-${claimId}`,
  });
  return ctx.claims.approveClaim({
    claimId: opened.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: "2026-03-12T10:00:00.000Z",
    idempotencyKey: `approve-${claimId}`,
  });
}

async function seedApprovedReplacement(ctx, grantId, quantity, claimId) {
  return seedApprovedClaim(ctx, grantId, quantity, claimId, { kind: "replacement", quantity });
}

async function seedApprovedTerminate(ctx, grantId, quantity, claimId) {
  return seedApprovedClaim(ctx, grantId, quantity, claimId, {
    kind: "refund",
    quantity,
    effect: "terminate",
  });
}

async function seedApprovedClaimAt(
  ctx,
  {
    grantId,
    quantity,
    claimId,
    openedAt,
    reviewAt,
    recordedAt,
    approveAt,
    line = { kind: "replacement", quantity },
    externalAuthorization,
    evidence,
  },
) {
  const opened = await ctx.claims.openClaim({
    id: claimId,
    grantId,
    counterpartyId: "counterparty-1",
    quantity,
    description: "Falla de motor",
    actorId: "actor-open",
    openedAt,
    idempotencyKey: `open-${claimId}`,
    ...(externalAuthorization !== undefined ? { externalAuthorization } : {}),
    ...(evidence !== undefined ? { evidence } : {}),
  });
  await ctx.claims.startClaimReview({
    claimId: opened.id,
    expectedVersion: 1,
    actorId: "actor-review",
    at: reviewAt,
    idempotencyKey: `review-${claimId}`,
  });
  await ctx.claims.reviseResolution({
    claimId: opened.id,
    expectedVersion: 2,
    actorId: "actor-resolution",
    reason: "Reemplazo aprobado",
    lines: [line],
    recordedAt,
    idempotencyKey: `res-${claimId}`,
  });
  return ctx.claims.approveClaim({
    claimId: opened.id,
    expectedVersion: 3,
    actorId: "actor-approve",
    at: approveAt,
    idempotencyKey: `approve-${claimId}`,
  });
}

async function seedInvoiceGrant(
  ctx,
  { id, policyId, quantity, sliceQuantity, replacementPolicy = "remaining" },
) {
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

async function parityScenario(store, prefix) {
  const ctx = commandsFor(store, prefix);
  const grant = await seedGrant(ctx);
  const claim = await seedApprovedReplacement(ctx, grant.id, "2", `${prefix}-claim`);
  const first = await ctx.claims.confirmReplacement({
    claimId: claim.id,
    expectedVersion: 4,
    lineId: "1",
    quantity: "1",
    occurredAt: "2026-03-13T10:00:00.000Z",
    recordedAt: "2026-03-13T10:05:00.000Z",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: `${prefix}-rd-1`,
    },
    successorSubject: {
      kind: "quantity",
      sellableId: "sellable-2",
      quantity: "1",
      physicalReferences: [],
    },
    successorGrantId: `${prefix}-successor-1`,
    executionId: `${prefix}-exec-1`,
    transferId: `${prefix}-transfer-1`,
    actorId: "actor-exec",
    idempotencyKey: `${prefix}-replace-1`,
  });
  const second = await ctx.claims.confirmReplacement({
    claimId: claim.id,
    expectedVersion: 5,
    lineId: "1",
    quantity: "1",
    occurredAt: "2026-03-14T10:00:00.000Z",
    recordedAt: "2026-03-14T10:05:00.000Z",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: `${prefix}-rd-2`,
    },
    successorSubject: {
      kind: "quantity",
      sellableId: "sellable-3",
      quantity: "1",
      physicalReferences: [],
    },
    successorGrantId: `${prefix}-successor-2`,
    executionId: `${prefix}-exec-2`,
    transferId: `${prefix}-transfer-2`,
    actorId: "actor-exec",
    idempotencyKey: `${prefix}-replace-2`,
  });
  const sourceCoverage = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-03-14T10:05:00.000Z",
  });
  const successorCoverage = await ctx.grantQueries.getCoverage({
    grantId: `${prefix}-successor-1`,
    at: "2026-03-14T12:00:00.000Z",
  });
  return {
    first,
    second,
    sourceCoverage,
    successorCoverage,
    transfers: await ctx.claimQueries.listCoverageTransfersByGrant(grant.id),
    claimTransfers: await ctx.claimQueries.listCoverageTransfersByClaim(claim.id),
    transfersByClaimAlias: await ctx.claimQueries.listTransfersByGrant(grant.id),
    executionHistory: await ctx.claimQueries.getClaimExecutions(claim.id),
    grant: await ctx.grantQueries.getGrant(grant.id),
    successor: await ctx.grantQueries.getGrant(`${prefix}-successor-1`),
    sourceGet: await ctx.grantQueries.getGrant(grant.id),
  };
}

test("replacements: memory and PostgreSQL produce identical replacement results and query DTOs", async () => {
  const scope = new CompanyScope("company-parity", "scope-actor");
  const memory = parityScenario(new InMemoryWarrantyPolicyStore(scope), "p");
  const memoryResult = await memory;
  let postgresResult;
  await withDatabase(async (_admin, app) => {
    const store = new PostgresWarrantyPolicyStore(app, scope);
    postgresResult = await parityScenario(store, "p");
  });
  assert.deepEqual(postgresResult.first.execution.id, "p-exec-1");
  assert.equal(postgresResult.sourceCoverage.status, "active");
  assert.equal(postgresResult.sourceCoverage.balance.transferred, "2");
  assert.equal(postgresResult.successorCoverage.balance.available, "1");
  assert.deepEqual(postgresResult, JSON.parse(JSON.stringify(memoryResult)));
});

test("replacements: PostgreSQL persists provenance, transfer rows and both outbox messages atomically", async () => {
  await withDatabase(async (admin, app) => {
    const scope = new CompanyScope("company-outbox", "scope-actor");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store, "o");
    const grant = await seedGrant(ctx, { id: "o-grant", policyId: "o-policy" });
    const claim = await seedApprovedReplacement(ctx, grant.id, "2", "o-claim");
    const result = await ctx.claims.confirmReplacement({
      claimId: claim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "2",
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "o-rd-1",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "2",
        physicalReferences: [],
      },
      successorGrantId: "o-successor",
      executionId: "o-exec",
      transferId: "o-transfer",
      actorId: "actor-exec",
      idempotencyKey: "o-replace",
    });
    assert.equal(result.claim.status, "resolved");
    assert.equal(result.successorGrant.replacementProvenance.transferId, "o-transfer");
    assert.equal(
      result.successorGrant.replacementProvenance.effectiveAt,
      "2026-03-13T10:05:00.000Z",
    );
    const stored = await ctx.grantQueries.getGrant("o-successor");
    assert.deepEqual(stored.replacementProvenance, result.successorGrant.replacementProvenance);
    assert.deepEqual(await ctx.claimQueries.getCoverageTransfer("o-transfer"), result.transfer);

    const messages = await admin.query(
      `select id, topic, aggregate_id, payload, idempotency_key
         from warranty.outbox_message
        where company_id = 'company-outbox'
        order by id collate "C"`,
    );
    assert.deepEqual(
      messages.rows.map((row) => [row.id, row.topic]),
      [
        ["claim-approved:o-claim:4", "warranty.claim-approved"],
        ["claim-execution-confirmed:o-exec", "warranty.execution-confirmed"],
        ["claim-opened:o-claim", "warranty.claim-opened"],
        ["claim-resolution-revised:o-claim:1", "warranty.resolution-revised"],
        ["claim-resolved:o-claim:5", "warranty.claim-resolved"],
        ["coverage-transferred:o-transfer", "warranty.coverage-transferred"],
        ["grant-registered:o-grant", "warranty.grant-registered"],
        ["grant-registered:o-successor", "warranty.grant-registered"],
      ],
    );
    const coverageEvent = messages.rows.find(
      (row) => row.topic === "warranty.coverage-transferred",
    );
    assert.deepEqual(coverageEvent.payload, {
      payloadVersion: 1,
      transferId: "o-transfer",
      sourceGrantId: "o-grant",
      successorGrantId: "o-successor",
      claimId: "o-claim",
      resolutionRevision: 1,
      lineId: "1",
      executionId: "o-exec",
      quantity: "2",
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      continuityPolicy: "remaining",
      startsAt: "2026-03-13T10:00:00.000Z",
      endsAt: "2026-04-01T00:00:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "o-rd-1",
      },
    });
    assert.equal(
      messages.rows.some((row) => row.topic === "warranty.execution-confirmed"),
      true,
    );
    assert.equal(
      messages.rows.some((row) => row.topic === "warranty.claim-resolved"),
      true,
    );
  });
});

test("replacements: PostgreSQL guards transfer uniqueness, provenance shape, immutability and RLS", async () => {
  await withDatabase(async (admin, app) => {
    const scope = new CompanyScope("company-a", "scope-actor");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store, "g");
    const grant = await seedGrant(ctx, { id: "g-grant", policyId: "g-policy" });
    const claim = await seedApprovedReplacement(ctx, grant.id, "2", "g-claim");
    await ctx.claims.confirmReplacement({
      claimId: claim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "2",
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "g-rd-1",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "2",
        physicalReferences: [],
      },
      successorGrantId: "g-successor",
      executionId: "g-exec",
      transferId: "g-transfer",
      actorId: "actor-exec",
      idempotencyKey: "g-replace",
    });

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
        "update warranty.claim_coverage_transfers set reason = 'changed' where id = 'g-transfer'",
        [],
        (error) => error.code === "55000" && /immutable/i.test(error.message),
      );
      await expectSqlError(
        "delete from warranty.claim_coverage_transfers where id = 'g-transfer'",
        [],
        (error) => error.code === "55000" && /immutable/i.test(error.message),
      );
      await expectSqlError(
        "update warranty.grants set replacement_provenance = null where id = 'g-successor'",
        [],
        (error) => error.code === "55000" && /immutable/i.test(error.message),
      );
      await expectSqlError(
        `insert into warranty.claim_coverage_transfers
           (company_id, id, source_grant_id, successor_grant_id, claim_id, revision, line_id,
            execution_id, quantity, occurred_at, recorded_at, continuity_policy,
            successor_starts_at, successor_ends_at, actor_id, reason,
            reference_source, reference_resource_type, reference_resource_id)
         values ('company-a', 'g-transfer', 'g-grant', 'g-successor', 'g-claim', 1, '1',
                 'g-exec', '2', '2026-03-13T10:00:00.000Z', '2026-03-13T10:05:00.000Z',
                 'remaining', '2026-03-13T10:00:00.000Z', '2026-04-01T00:00:00.000Z',
                 'actor-exec', null, 'host', 'replacement-delivery', 'g-rd-1')`,
        [],
        (error) => error.code === "23505",
      );
      await expectSqlError(
        `insert into warranty.claim_coverage_transfers
           (company_id, id, source_grant_id, successor_grant_id, claim_id, revision, line_id,
            execution_id, quantity, occurred_at, recorded_at, continuity_policy,
            successor_starts_at, successor_ends_at, actor_id, reason,
            reference_source, reference_resource_type, reference_resource_id)
         values ('company-a', 'bad-transfer', 'g-grant', 'g-successor', 'g-claim', 1, '1',
                 'g-exec', '2', '2026-03-13T10:00:00.000Z', '2026-03-13T10:05:00.000Z',
                 'remaining', '2026-03-13T10:00:00.000Z', '2026-04-01T00:00:00.000Z',
                 'actor-exec', null, 'host', 'replacement-delivery', 'g-rd-1')`,
        [],
        (error) => error.code === "23514" && /provenance/i.test(error.message),
      );
      await expectSqlError(
        `insert into warranty.grants
           (company_id, id, direction, subject_kind, sellable_id, quantity, counterparty_id,
            snapshot, origin, starts_on, recorded_at, starts_at, ends_at)
         values ('company-a', 'g-bad-origin', 'issued', 'quantity', 'sellable-1', '1',
                 'counterparty-1', '{}'::jsonb, 'replacement', 'manual',
                 '2026-03-13T10:00:00.000Z', '2026-03-13T10:00:00.000Z',
                 '2026-04-01T00:00:00.000Z')`,
        [],
        (error) => error.code === "23514",
      );
      await expectSqlError(
        `insert into warranty.grants
           (company_id, id, direction, subject_kind, sellable_id, quantity, counterparty_id,
            snapshot, origin, starts_on, recorded_at, starts_at, ends_at,
            replacement_provenance)
         values ('company-a', 'g-missing-effective', 'issued', 'quantity', 'sellable-1', '1',
                 'counterparty-1', '{}'::jsonb, 'replacement', 'manual',
                 '2026-03-13T10:00:00.000Z', '2026-03-13T10:00:00.000Z',
                 '2026-04-01T00:00:00.000Z',
                 '{"previousGrantId":"g-grant","claimId":"g-claim","resolutionRevision":1,
                   "lineId":"1","executionId":"g-exec","transferId":"g-transfer",
                   "reference":{"source":"host","resourceType":"replacement-delivery",
                   "resourceId":"g-rd-1"}}'::jsonb)`,
        [],
        (error) => error.code === "23514" && /provenance/i.test(error.message),
      );
      await expectSqlError(
        `insert into warranty.grants
           (company_id, id, direction, subject_kind, sellable_id, quantity, counterparty_id,
            snapshot, origin, starts_on, recorded_at, starts_at, ends_at,
            replacement_provenance)
         values ('company-a', 'g-missing-prev', 'issued', 'quantity', 'sellable-1', '1',
                 'counterparty-1', '{}'::jsonb, 'replacement', 'manual',
                 '2026-03-13T10:00:00.000Z', '2026-03-13T10:00:00.000Z',
                 '2026-04-01T00:00:00.000Z',
                 '{"previousGrantId":"missing","claimId":"g-claim","resolutionRevision":1,
                   "lineId":"1","executionId":"g-exec","transferId":"g-transfer",
                   "effectiveAt":"2026-03-13T10:05:00.000Z",
                   "reference":{"source":"host","resourceType":"replacement-delivery",
                   "resourceId":"g-rd-1"}}'::jsonb)`,
        [],
        (error) => error.code === "23503",
      );
      await expectSqlError(
        `insert into warranty.grants
           (company_id, id, direction, subject_kind, sellable_id, quantity, counterparty_id,
            snapshot, origin, starts_on, recorded_at, starts_at, ends_at,
            replacement_provenance)
         values ('company-a', 'g-cycle', 'issued', 'quantity', 'sellable-1', '1',
                 'counterparty-1', '{}'::jsonb, 'replacement', 'manual',
                 '2026-03-13T10:00:00.000Z', '2026-03-13T10:00:00.000Z',
                 '2026-04-01T00:00:00.000Z',
                 '{"previousGrantId":"g-cycle","claimId":"g-claim","resolutionRevision":1,
                   "lineId":"1","executionId":"g-exec","transferId":"g-transfer",
                   "effectiveAt":"2026-03-13T10:05:00.000Z",
                   "reference":{"source":"host","resourceType":"replacement-delivery",
                   "resourceId":"g-rd-1"}}'::jsonb)`,
        [],
        (error) => error.code === "23514" && /cycle/i.test(error.message),
      );
      await client.query("rollback");
    } finally {
      client.release();
    }

    const cross = await app.connect();
    try {
      await cross.query("begin");
      await cross.query("select set_config('app.company_id', $1, true)", ["company-b"]);
      const hidden = await cross.query(
        "select count(*)::int as count from warranty.claim_coverage_transfers",
      );
      assert.equal(hidden.rows[0].count, 0);
      const hiddenGrants = await cross.query(
        "select count(*)::int as count from warranty.grants where id in ('g-grant', 'g-successor')",
      );
      assert.equal(hiddenGrants.rows[0].count, 0);
      await cross.query("rollback");
    } finally {
      cross.release();
    }

    const noContext = await app.connect();
    try {
      const hidden = await noContext.query(
        "select count(*)::int as count from warranty.claim_coverage_transfers",
      );
      assert.equal(hidden.rows[0].count, 0);
    } finally {
      noContext.release();
    }

    const forged = await app.connect();
    try {
      await forged.query("begin");
      await forged.query("select set_config('app.company_id', $1, true)", ["company-b"]);
      await forged.query("savepoint forged");
      await assert.rejects(
        forged.query(
          `insert into warranty.claim_coverage_transfers
             (company_id, id, source_grant_id, successor_grant_id, claim_id, revision, line_id,
              execution_id, quantity, occurred_at, recorded_at, continuity_policy,
              successor_starts_at, successor_ends_at, actor_id, reason,
              reference_source, reference_resource_type, reference_resource_id)
           values ('company-a', 'forged-transfer', 'g-grant', 'g-successor', 'g-claim', 1, '1',
                   'g-exec', '2', '2026-03-13T10:00:00.000Z', '2026-03-13T10:05:00.000Z',
                   'remaining', '2026-03-13T10:00:00.000Z', '2026-04-01T00:00:00.000Z',
                   'actor-exec', null, 'host', 'replacement-delivery', 'g-rd-1')`,
        ),
        (error) => error.code === "42501",
      );
      await forged.query("rollback to savepoint forged");
      await forged.query("rollback");
    } finally {
      forged.release();
    }

    const tableRole = await admin.query(
      `select tableowner from pg_tables where schemaname = 'warranty' and tablename = 'claim_coverage_transfers'`,
    );
    assert.notEqual(tableRole.rows[0].tableowner, "warranty_app");
  });
});

test("replacements: concurrent confirmReplacement has exactly one winner per claim and per reference", async () => {
  await withDatabase(async (admin, app) => {
    const scope = new CompanyScope("company-concurrent", "scope-actor");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store, "c");
    const grant = await seedGrant(ctx, { id: "c-grant", policyId: "c-policy", quantity: "10" });
    const claim = await seedApprovedReplacement(ctx, grant.id, "2", "c-claim");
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
        resourceId: "c-rd-same",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "2",
        physicalReferences: [],
      },
      successorGrantId: "c-successor",
      executionId: "c-exec",
      transferId: "c-transfer",
      actorId: "actor-exec",
    };
    const stores = [
      new PostgresWarrantyPolicyStore(app, scope),
      new PostgresWarrantyPolicyStore(app, scope),
    ];
    const commands = stores.map((each) => commandsFor(each, "c2").claims);
    const outcomes = await Promise.all([
      rejection(commands[0].confirmReplacement({ ...input, idempotencyKey: "c-key-1" })),
      rejection(commands[1].confirmReplacement({ ...input, idempotencyKey: "c-key-2" })),
    ]);
    assert.equal(outcomes.filter((outcome) => outcome.name === "resolved").length, 1);
    assert.equal(outcomes.filter((outcome) => outcome.name !== "resolved").length, 1);
    const counts = await admin.query(
      `select
         (select count(*)::int from warranty.claim_executions where claim_id = 'c-claim') as executions,
         (select count(*)::int from warranty.claim_coverage_transfers where claim_id = 'c-claim') as transfers,
         (select count(*)::int from warranty.grants where origin = 'replacement') as successors,
         (select count(*)::int from warranty.outbox_message where topic = 'warranty.coverage-transferred') as events,
         (select version from warranty.claims where id = 'c-claim') as version`,
    );
    assert.deepEqual(counts.rows[0], {
      executions: 1,
      transfers: 1,
      successors: 1,
      events: 1,
      version: 5,
    });

    const refGrant = await seedGrant(ctx, {
      id: "c-ref-grant",
      policyId: "c-ref-policy",
      quantity: "6",
    });
    const claimA = await seedApprovedReplacement(ctx, refGrant.id, "1", "c-ref-claim-a");
    const claimB = await seedApprovedReplacement(ctx, refGrant.id, "1", "c-ref-claim-b");
    const raceInputs = [
      {
        claimId: claimA.id,
        successorGrantId: "c-ref-successor-a",
        executionId: "c-ref-exec-a",
        transferId: "c-ref-transfer-a",
        idempotencyKey: "c-ref-key-a",
      },
      {
        claimId: claimB.id,
        successorGrantId: "c-ref-successor-b",
        executionId: "c-ref-exec-b",
        transferId: "c-ref-transfer-b",
        idempotencyKey: "c-ref-key-b",
      },
    ];
    const refOutcomes = await Promise.all(
      raceInputs.map((race, index) =>
        rejection(
          commands[index].confirmReplacement({
            ...race,
            expectedVersion: 4,
            lineId: "1",
            quantity: "1",
            occurredAt: "2026-03-15T10:00:00.000Z",
            recordedAt: "2026-03-15T10:05:00.000Z",
            reference: {
              source: "host",
              resourceType: "replacement-delivery",
              resourceId: "c-ref-shared-rd",
            },
            successorSubject: {
              kind: "quantity",
              sellableId: "sellable-2",
              quantity: "1",
              physicalReferences: [],
            },
            actorId: "actor-exec",
          }),
        ),
      ),
    );
    assert.equal(refOutcomes.filter((outcome) => outcome.name === "resolved").length, 1);
    assert.equal(refOutcomes.filter((outcome) => outcome.name !== "resolved").length, 1);
    const refCount = await admin.query(
      `select count(*)::int as count from warranty.claim_coverage_transfers
        where company_id = 'company-concurrent'
          and reference_resource_id = 'c-ref-shared-rd'`,
    );
    assert.equal(refCount.rows[0].count, 1);
    const claimIds = (
      await admin.query(
        `select id, version from warranty.claims
        where id in ('c-ref-claim-a', 'c-ref-claim-b') order by id collate "C"`,
      )
    ).rows;
    assert.deepEqual(claimIds.map((row) => row.version).toSorted(), [4, 5]);
  });
});

async function combinedConsumptionScenario(store, prefix) {
  const ctx = commandsFor(store, prefix);
  const at = "2026-03-13T12:00:00.000Z";

  const mixed = await seedGrant(ctx, {
    id: `${prefix}-mixed`,
    policyId: `${prefix}-policy-mixed`,
    quantity: "2",
  });
  const mixedReplacement = await seedApprovedReplacement(
    ctx,
    mixed.id,
    "1",
    `${prefix}-claim-mixed-repl`,
  );
  const mixedTerminate = await seedApprovedTerminate(
    ctx,
    mixed.id,
    "1",
    `${prefix}-claim-mixed-term`,
  );
  await ctx.claims.confirmReplacement({
    claimId: mixedReplacement.id,
    expectedVersion: 4,
    lineId: "1",
    quantity: "1",
    occurredAt: "2026-03-13T10:00:00.000Z",
    recordedAt: "2026-03-13T10:05:00.000Z",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: `${prefix}-rd-mixed-replace`,
    },
    successorSubject: {
      kind: "quantity",
      sellableId: "sellable-2",
      quantity: "1",
      physicalReferences: [],
    },
    successorGrantId: `${prefix}-mixed-successor`,
    executionId: `${prefix}-exec-mixed-replace`,
    transferId: `${prefix}-transfer-mixed-replace`,
    actorId: "actor-exec",
    idempotencyKey: `${prefix}-replace-mixed`,
  });
  await ctx.claims.confirmExecution({
    claimId: mixedTerminate.id,
    expectedVersion: 4,
    lineId: "1",
    quantity: "1",
    occurredAt: "2026-03-13T11:00:00.000Z",
    recordedAt: "2026-03-13T11:05:00.000Z",
    reference: {
      source: "billing",
      resourceType: "refund-confirmation",
      resourceId: `${prefix}-refund-mixed-term`,
    },
    actorId: "actor-exec",
    executionId: `${prefix}-exec-mixed-term`,
    idempotencyKey: `${prefix}-exec-mixed-term`,
  });
  const mixedCoverage = await ctx.grantQueries.getCoverage({ grantId: mixed.id, at });

  const partial = await seedGrant(ctx, {
    id: `${prefix}-partial`,
    policyId: `${prefix}-policy-partial`,
    quantity: "3",
  });
  const partialReplacement = await seedApprovedReplacement(
    ctx,
    partial.id,
    "1",
    `${prefix}-claim-partial-repl`,
  );
  const partialTerminate = await seedApprovedTerminate(
    ctx,
    partial.id,
    "1",
    `${prefix}-claim-partial-term`,
  );
  await ctx.claims.confirmReplacement({
    claimId: partialReplacement.id,
    expectedVersion: 4,
    lineId: "1",
    quantity: "1",
    occurredAt: "2026-03-13T10:00:00.000Z",
    recordedAt: "2026-03-13T10:05:00.000Z",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: `${prefix}-rd-partial-replace`,
    },
    successorSubject: {
      kind: "quantity",
      sellableId: "sellable-2",
      quantity: "1",
      physicalReferences: [],
    },
    successorGrantId: `${prefix}-partial-successor`,
    executionId: `${prefix}-exec-partial-replace`,
    transferId: `${prefix}-transfer-partial-replace`,
    actorId: "actor-exec",
    idempotencyKey: `${prefix}-replace-partial`,
  });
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
      resourceId: `${prefix}-refund-partial-term`,
    },
    actorId: "actor-exec",
    executionId: `${prefix}-exec-partial-term`,
    idempotencyKey: `${prefix}-exec-partial-term`,
  });
  const partialCoverage = await ctx.grantQueries.getCoverage({ grantId: partial.id, at });

  const terminated = await seedGrant(ctx, {
    id: `${prefix}-terminated`,
    policyId: `${prefix}-policy-terminated`,
    quantity: "2",
  });
  const terminateAll = await seedApprovedTerminate(
    ctx,
    terminated.id,
    "2",
    `${prefix}-claim-terminated`,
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
      resourceId: `${prefix}-refund-terminated`,
    },
    actorId: "actor-exec",
    executionId: `${prefix}-exec-terminated`,
    idempotencyKey: `${prefix}-exec-terminated`,
  });
  const terminatedCoverage = await ctx.grantQueries.getCoverage({ grantId: terminated.id, at });

  const transferred = await seedGrant(ctx, {
    id: `${prefix}-replaced`,
    policyId: `${prefix}-policy-replaced`,
    quantity: "2",
  });
  const transferAll = await seedApprovedReplacement(
    ctx,
    transferred.id,
    "2",
    `${prefix}-claim-replaced`,
  );
  const replacedResult = await ctx.claims.confirmReplacement({
    claimId: transferAll.id,
    expectedVersion: 4,
    lineId: "1",
    quantity: "2",
    occurredAt: "2026-03-13T10:00:00.000Z",
    recordedAt: "2026-03-13T10:05:00.000Z",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: `${prefix}-rd-replaced`,
    },
    successorSubject: {
      kind: "quantity",
      sellableId: "sellable-2",
      quantity: "2",
      physicalReferences: [],
    },
    successorGrantId: `${prefix}-replaced-successor`,
    executionId: `${prefix}-exec-replaced`,
    transferId: `${prefix}-transfer-replaced`,
    actorId: "actor-exec",
    idempotencyKey: `${prefix}-replace-replaced`,
  });
  const replacedCoverage = await ctx.grantQueries.getCoverage({ grantId: transferred.id, at });

  const replacedIds = (await ctx.grantQueries.listCoverage({ at, status: "replaced" })).map(
    (row) => row.grantId,
  );
  const terminatedIds = (await ctx.grantQueries.listCoverage({ at, status: "terminated" })).map(
    (row) => row.grantId,
  );
  const activeIds = (await ctx.grantQueries.listCoverage({ at, status: "active" })).map(
    (row) => row.grantId,
  );
  return {
    mixedCoverage,
    partialCoverage,
    terminatedCoverage,
    replacedCoverage,
    replacedSourceBalance: replacedResult.sourceBalance,
    replacedIds,
    terminatedIds,
    activeIds,
  };
}

test("replacements: PostgreSQL derives terminal status from combined transferred and terminated coverage", async () => {
  const scope = new CompanyScope("company-combined", "scope-actor");
  const memory = await combinedConsumptionScenario(new InMemoryWarrantyPolicyStore(scope), "m");
  let postgres;
  await withDatabase(async (_admin, app) => {
    postgres = await combinedConsumptionScenario(new PostgresWarrantyPolicyStore(app, scope), "m");
  });
  assert.equal(postgres.mixedCoverage.status, "replaced");
  assert.deepEqual(postgres.mixedCoverage.balance, {
    granted: "2",
    pending: "0",
    reserved: "0",
    transferred: "1",
    terminated: "1",
    available: "0",
  });
  assert.equal(postgres.partialCoverage.status, "active");
  assert.deepEqual(postgres.partialCoverage.balance, {
    granted: "3",
    pending: "0",
    reserved: "0",
    transferred: "1",
    terminated: "1",
    available: "1",
  });
  assert.equal(postgres.terminatedCoverage.status, "terminated");
  assert.equal(postgres.terminatedCoverage.balance.terminated, "2");
  assert.equal(postgres.replacedCoverage.status, "replaced");
  assert.equal(postgres.replacedCoverage.balance.transferred, "2");
  assert.ok(postgres.replacedIds.includes("m-mixed"));
  assert.ok(postgres.replacedIds.includes("m-replaced"));
  assert.ok(postgres.terminatedIds.includes("m-terminated"));
  assert.equal(postgres.activeIds.includes("m-mixed"), false);
  assert.equal(postgres.activeIds.includes("m-terminated"), false);
  assert.equal(postgres.activeIds.includes("m-replaced"), false);
  assert.ok(postgres.activeIds.includes("m-partial"));
  assert.deepEqual(postgres, JSON.parse(JSON.stringify(memory)));
});

test("replacements: PostgreSQL rejects continuity overrides for remaining/restart and persists manual audit", async () => {
  await withDatabase(async (admin, app) => {
    const scope = new CompanyScope("company-overrides", "scope-actor");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store, "x");
    const counts = async () => {
      const result = await admin.query(
        `select
           (select count(*)::int from warranty.claim_executions where company_id = $1) as executions,
           (select count(*)::int from warranty.claim_coverage_transfers where company_id = $1) as transfers,
           (select count(*)::int from warranty.grants
             where company_id = $1 and origin = 'replacement') as successors,
           (select count(*)::int from warranty.outbox_message where company_id = $1) as outbox`,
        ["company-overrides"],
      );
      return result.rows[0];
    };

    for (const replacementPolicy of ["remaining", "restart"]) {
      const grant = await seedGrant(ctx, {
        id: `x-${replacementPolicy}-grant`,
        policyId: `x-${replacementPolicy}-policy`,
        quantity: "1",
        replacementPolicy,
      });
      const claim = await seedApprovedReplacement(
        ctx,
        grant.id,
        "1",
        `x-${replacementPolicy}-claim`,
      );
      const before = await counts();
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
          ctx.claims.confirmReplacement({
            claimId: claim.id,
            expectedVersion: 4,
            lineId: "1",
            quantity: "1",
            occurredAt: "2026-03-13T10:00:00.000Z",
            recordedAt: "2026-03-13T10:05:00.000Z",
            reference: {
              source: "host",
              resourceType: "replacement-delivery",
              resourceId: `x-${replacementPolicy}-override-${index}`,
            },
            successorSubject: {
              kind: "quantity",
              sellableId: "sellable-2",
              quantity: "1",
              physicalReferences: [],
            },
            actorId: "actor-exec",
            idempotencyKey: `x-${replacementPolicy}-override-${index}`,
            ...override,
          }),
        );
        assert.equal(
          outcome.name,
          "ClaimReplacementContinuityOverrideNotAllowedError",
          `${replacementPolicy} ${label}`,
        );
      }
      assert.deepEqual(await counts(), before);
      assert.equal((await ctx.claimQueries.getClaim(claim.id)).status, "approved");
      assert.equal((await ctx.claimQueries.getClaim(claim.id)).version, 4);
      assert.deepEqual(await ctx.claimQueries.getClaimExecutions(claim.id), []);
      assert.deepEqual(await ctx.claimQueries.listCoverageTransfersByClaim(claim.id), []);
      assert.equal(
        (await ctx.grantQueries.listGrants({ origin: "replacement" })).length,
        before.successors,
      );
      const idem = await admin.query(
        `select count(*)::int as count from warranty.idempotency_keys
          where company_id = $1 and operation = 'confirm-claim-replacement' and key like $2`,
        ["company-overrides", `x-${replacementPolicy}-override-%`],
      );
      assert.equal(idem.rows[0].count, 0);

      const validInput = {
        claimId: claim.id,
        expectedVersion: 4,
        lineId: "1",
        quantity: "1",
        occurredAt: "2026-03-13T10:00:00.000Z",
        recordedAt: "2026-03-13T10:05:00.000Z",
        reference: {
          source: "host",
          resourceType: "replacement-delivery",
          resourceId: `x-${replacementPolicy}-override-0`,
        },
        successorSubject: {
          kind: "quantity",
          sellableId: "sellable-2",
          quantity: "1",
          physicalReferences: [],
        },
        actorId: "actor-exec",
        idempotencyKey: `x-${replacementPolicy}-override-0`,
      };
      const result = await ctx.claims.confirmReplacement(validInput);
      assert.equal(result.claim.status, "resolved");
      assert.deepEqual(await ctx.claims.confirmReplacement(validInput), result);
      const conflict = await rejection(
        ctx.claims.confirmReplacement({
          ...validInput,
          successorSubject: {
            kind: "quantity",
            sellableId: "sellable-conflict",
            quantity: "1",
            physicalReferences: [],
          },
        }),
      );
      assert.equal(conflict.name, "IdempotencyKeyConflictError");
    }

    const manualGrant = await seedGrant(ctx, {
      id: "x-manual-grant",
      policyId: "x-manual-policy",
      quantity: "1",
      replacementPolicy: "manual",
    });
    const manualClaim = await seedApprovedReplacement(ctx, manualGrant.id, "1", "x-manual-claim");
    const manualBefore = await counts();
    const manualFailures = [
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
    for (const [index, [label, override, pattern]] of manualFailures.entries()) {
      const outcome = await rejection(
        ctx.claims.confirmReplacement({
          claimId: manualClaim.id,
          expectedVersion: 4,
          lineId: "1",
          quantity: "1",
          occurredAt: "2026-03-13T10:00:00.000Z",
          recordedAt: "2026-03-13T10:05:00.000Z",
          reference: {
            source: "host",
            resourceType: "replacement-delivery",
            resourceId: `x-manual-invalid-${index}`,
          },
          successorSubject: {
            kind: "quantity",
            sellableId: "sellable-2",
            quantity: "1",
            physicalReferences: [],
          },
          actorId: "actor-exec",
          idempotencyKey: `x-manual-invalid-${index}`,
          ...override,
        }),
      );
      assert.equal(outcome.name, "ClaimReplacementContinuityRequiredError", label);
      assert.match(outcome.message, pattern, label);
    }
    assert.deepEqual(await counts(), manualBefore);
    assert.equal((await ctx.claimQueries.getClaim(manualClaim.id)).version, 4);
    assert.deepEqual(await ctx.claimQueries.getClaimExecutions(manualClaim.id), []);
    assert.deepEqual(await ctx.claimQueries.listCoverageTransfersByClaim(manualClaim.id), []);
    assert.equal(
      (await ctx.grantQueries.listGrants({ origin: "replacement" })).length,
      manualBefore.successors,
    );

    const manualInput = {
      claimId: manualClaim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "1",
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "x-manual-valid",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "1",
        physicalReferences: [],
      },
      successorGrantId: "x-manual-successor",
      executionId: "x-manual-exec",
      transferId: "x-manual-transfer",
      actorId: "actor-exec",
      reason: "Execution manual reason",
      continuity: {
        startsAt: "2026-04-10T00:00:00.000Z",
        endsAt: "2026-05-10T00:00:00.000Z",
        actorId: "actor-manual-audit",
        reason: "Manual continuity reason",
      },
      idempotencyKey: "x-manual-key",
    };
    const manualResult = await ctx.claims.confirmReplacement(manualInput);
    assert.equal(manualResult.successorGrant.startsAt, "2026-04-10T00:00:00.000Z");
    assert.equal(manualResult.successorGrant.endsAt, "2026-05-10T00:00:00.000Z");
    assert.equal(manualResult.successorGrant.actorId, "actor-manual-audit");
    assert.equal(manualResult.successorGrant.reason, "Manual continuity reason");
    assert.equal(manualResult.transfer.actorId, "actor-manual-audit");
    assert.equal(manualResult.transfer.reason, "Manual continuity reason");
    assert.equal(manualResult.claim.history.at(-1).reason, "Execution manual reason");
    const stored = await ctx.grantQueries.getGrant("x-manual-successor");
    assert.equal(stored.actorId, "actor-manual-audit");
    assert.equal(stored.reason, "Manual continuity reason");
    const successorRow = await admin.query(
      `select actor_id, reason,
              to_char(starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as starts_at,
              to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as ends_at
         from warranty.grants
        where company_id = $1 and id = $2`,
      ["company-overrides", "x-manual-successor"],
    );
    assert.deepEqual(successorRow.rows[0], {
      actor_id: "actor-manual-audit",
      reason: "Manual continuity reason",
      starts_at: "2026-04-10T00:00:00.000Z",
      ends_at: "2026-05-10T00:00:00.000Z",
    });
    const transferRow = await admin.query(
      `select actor_id, reason,
              to_char(successor_starts_at at time zone 'UTC',
                'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as starts_at,
              to_char(successor_ends_at at time zone 'UTC',
                'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as ends_at
         from warranty.claim_coverage_transfers
        where company_id = $1 and id = $2`,
      ["company-overrides", "x-manual-transfer"],
    );
    assert.deepEqual(transferRow.rows[0], {
      actor_id: "actor-manual-audit",
      reason: "Manual continuity reason",
      starts_at: "2026-04-10T00:00:00.000Z",
      ends_at: "2026-05-10T00:00:00.000Z",
    });
    assert.deepEqual(await ctx.claims.confirmReplacement(manualInput), manualResult);
    const manualConflict = await rejection(
      ctx.claims.confirmReplacement({
        ...manualInput,
        continuity: {
          ...manualInput.continuity,
          startsAt: "2026-04-11T00:00:00.000Z",
        },
      }),
    );
    assert.equal(manualConflict.name, "IdempotencyKeyConflictError");
    assert.equal(
      (await ctx.grantQueries.listGrants({ origin: "replacement" })).filter(
        (grant) => grant.id === "x-manual-successor",
      ).length,
      1,
    );
    const manualIdem = await admin.query(
      `select count(*)::int as count from warranty.idempotency_keys
        where company_id = $1 and operation = 'confirm-claim-replacement' and key = $2`,
      ["company-overrides", "x-manual-key"],
    );
    assert.equal(manualIdem.rows[0].count, 1);
  });
});

test("replacements: PostgreSQL enforces transferred capacity, successor invoice coverage and delayed effective histories", async () => {
  await withDatabase(async (admin, app) => {
    const scope = new CompanyScope("company-review-fixes", "scope-actor");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store, "f");

    const invoiceSource = await seedInvoiceGrant(ctx, {
      id: "f-inv-source",
      policyId: "f-inv-policy",
      quantity: "5",
      sliceQuantity: "5",
    });
    const invoiceClaim = await seedApprovedClaimAt(ctx, {
      grantId: invoiceSource.id,
      quantity: "3",
      claimId: "f-inv-claim",
      openedAt: "2026-03-10T10:00:00.000Z",
      reviewAt: "2026-03-11T09:00:00.000Z",
      recordedAt: "2026-03-11T10:00:00.000Z",
      approveAt: "2026-03-12T10:00:00.000Z",
    });
    const invoiceReplaced = await ctx.claims.confirmReplacement({
      claimId: invoiceClaim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "3",
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "f-rd-inv-source",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "3",
        physicalReferences: [],
      },
      successorGrantId: "f-inv-successor1",
      executionId: "f-inv-exec1",
      transferId: "f-inv-transfer1",
      actorId: "actor-exec",
      idempotencyKey: "f-replace-inv-1",
    });
    assert.equal(invoiceReplaced.successorGrant.snapshot.startsOn, "invoice");
    assert.equal(invoiceReplaced.successorGrant.startsAt, "2026-03-13T10:00:00.000Z");
    assert.equal(invoiceReplaced.successorGrant.endsAt, "2026-04-01T00:00:00.000Z");
    const invoiceSuccessorCoverage = await ctx.grantQueries.getCoverage({
      grantId: "f-inv-successor1",
      at: "2026-03-14T00:00:00.000Z",
    });
    assert.equal(invoiceSuccessorCoverage.status, "active");
    assert.deepEqual(invoiceSuccessorCoverage.balance, {
      granted: "3",
      pending: "0",
      reserved: "0",
      transferred: "0",
      terminated: "0",
      available: "3",
    });
    const invoiceChainClaim = await seedApprovedClaimAt(ctx, {
      grantId: "f-inv-successor1",
      quantity: "2",
      claimId: "f-inv-chain",
      openedAt: "2026-03-14T10:00:00.000Z",
      reviewAt: "2026-03-14T11:00:00.000Z",
      recordedAt: "2026-03-14T12:00:00.000Z",
      approveAt: "2026-03-15T10:00:00.000Z",
    });
    await ctx.claims.confirmReplacement({
      claimId: invoiceChainClaim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "2",
      occurredAt: "2026-03-15T10:00:00.000Z",
      recordedAt: "2026-03-15T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "f-rd-inv-chain",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "2",
        physicalReferences: [],
      },
      successorGrantId: "f-inv-successor2",
      executionId: "f-inv-exec2",
      transferId: "f-inv-transfer2",
      actorId: "actor-exec",
      idempotencyKey: "f-replace-inv-2",
    });
    const chainSourceCoverage = await ctx.grantQueries.getCoverage({
      grantId: "f-inv-successor1",
      at: "2026-03-16T00:00:00.000Z",
    });
    assert.equal(chainSourceCoverage.status, "active");
    assert.equal(chainSourceCoverage.balance.transferred, "2");
    assert.equal(chainSourceCoverage.balance.available, "1");
    const chainSuccessorCoverage = await ctx.grantQueries.getCoverage({
      grantId: "f-inv-successor2",
      at: "2026-03-16T00:00:00.000Z",
    });
    assert.equal(chainSuccessorCoverage.status, "active");
    assert.deepEqual(chainSuccessorCoverage.balance, {
      granted: "2",
      pending: "0",
      reserved: "0",
      transferred: "0",
      terminated: "0",
      available: "2",
    });

    const expiredInvoiceSource = await seedInvoiceGrant(ctx, {
      id: "f-inv-exp-source",
      policyId: "f-inv-exp-policy",
      quantity: "2",
      sliceQuantity: "2",
    });
    const expiredInvoiceClaim = await seedApprovedClaimAt(ctx, {
      grantId: expiredInvoiceSource.id,
      quantity: "2",
      claimId: "f-inv-exp-claim",
      openedAt: "2026-03-10T10:00:00.000Z",
      reviewAt: "2026-03-11T09:00:00.000Z",
      recordedAt: "2026-03-11T10:00:00.000Z",
      approveAt: "2026-03-12T10:00:00.000Z",
    });
    const expiredInvoiceReplaced = await ctx.claims.confirmReplacement({
      claimId: expiredInvoiceClaim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "2",
      occurredAt: "2026-04-05T10:00:00.000Z",
      recordedAt: "2026-04-06T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "f-rd-inv-exp",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "2",
        physicalReferences: [],
      },
      successorGrantId: "f-inv-exp-successor",
      executionId: "f-inv-exp-exec",
      transferId: "f-inv-exp-transfer",
      actorId: "actor-exec",
      idempotencyKey: "f-replace-inv-exp",
    });
    assert.equal(expiredInvoiceReplaced.successorGrant.startsAt, "2026-04-05T10:00:00.000Z");
    assert.equal(expiredInvoiceReplaced.successorGrant.endsAt, "2026-04-01T00:00:00.000Z");
    const expiredInvoiceCoverage = await ctx.grantQueries.getCoverage({
      grantId: "f-inv-exp-successor",
      at: "2026-04-07T00:00:00.000Z",
    });
    assert.equal(expiredInvoiceCoverage.status, "expired");
    assert.deepEqual(expiredInvoiceCoverage.balance, {
      granted: "2",
      pending: "0",
      reserved: "0",
      transferred: "0",
      terminated: "0",
      available: "0",
    });
    const expiredInvoiceOpen = await rejection(
      ctx.claims.openClaim({
        id: "f-inv-exp-child",
        grantId: "f-inv-exp-successor",
        counterpartyId: "counterparty-1",
        quantity: "1",
        description: "Falla de motor",
        actorId: "actor-open",
        openedAt: "2026-04-07T00:00:00.000Z",
        idempotencyKey: "open-f-inv-exp-child",
      }),
    );
    assert.equal(expiredInvoiceOpen.name, "ClaimExternalAuthorizationRequiredError");

    const capacityGrant = await seedGrant(ctx, {
      id: "f-cap-grant",
      policyId: "f-cap-policy",
      quantity: "5",
    });
    const preClaim = await ctx.claims.openClaim({
      id: "f-cap-pre",
      grantId: capacityGrant.id,
      counterpartyId: "counterparty-1",
      quantity: "3",
      description: "Falla de motor",
      actorId: "actor-open",
      openedAt: "2026-03-10T10:00:00.000Z",
      idempotencyKey: "open-f-cap-pre",
    });
    await ctx.claims.startClaimReview({
      claimId: preClaim.id,
      expectedVersion: 1,
      actorId: "actor-review",
      at: "2026-03-11T09:00:00.000Z",
      idempotencyKey: "review-f-cap-pre",
    });
    const capacityTransferClaim = await seedApprovedReplacement(
      ctx,
      capacityGrant.id,
      "3",
      "f-cap-transfer",
    );
    await ctx.claims.confirmReplacement({
      claimId: capacityTransferClaim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "3",
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "f-rd-cap-transfer",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "3",
        physicalReferences: [],
      },
      successorGrantId: "f-cap-successor",
      executionId: "f-cap-exec",
      transferId: "f-cap-transfer-tx",
      actorId: "actor-exec",
      idempotencyKey: "f-replace-cap-transfer",
    });
    const rejectedOpen = await rejection(
      ctx.claims.openClaim({
        id: "f-cap-too-big",
        grantId: capacityGrant.id,
        counterpartyId: "counterparty-1",
        quantity: "3",
        description: "Falla de motor",
        actorId: "actor-open",
        openedAt: "2026-03-13T11:00:00.000Z",
        idempotencyKey: "open-f-cap-too-big",
      }),
    );
    assert.equal(rejectedOpen.name, "ClaimInsufficientCoverageError");
    assert.match(rejectedOpen.message, /available coverage 2/);
    const openedTwo = await ctx.claims.openClaim({
      id: "f-cap-two",
      grantId: capacityGrant.id,
      counterpartyId: "counterparty-1",
      quantity: "2",
      description: "Falla de motor",
      actorId: "actor-open",
      openedAt: "2026-03-13T11:00:00.000Z",
      idempotencyKey: "open-f-cap-two",
    });
    assert.equal(openedTwo.id, "f-cap-two");
    await ctx.claims.reviseResolution({
      claimId: "f-cap-pre",
      expectedVersion: 2,
      actorId: "actor-resolution",
      reason: "Reemplazo aprobado",
      lines: [{ kind: "replacement", quantity: "3" }],
      recordedAt: "2026-03-13T11:10:00.000Z",
      idempotencyKey: "res-f-cap-pre",
    });
    const rejectedApprove = await rejection(
      ctx.claims.approveClaim({
        claimId: "f-cap-pre",
        expectedVersion: 3,
        actorId: "actor-approve",
        at: "2026-03-13T11:15:00.000Z",
        idempotencyKey: "approve-f-cap-pre",
      }),
    );
    assert.equal(rejectedApprove.name, "ClaimInsufficientCoverageError");
    assert.match(rejectedApprove.message, /available coverage 2/);
    await ctx.claims.reviseResolution({
      claimId: "f-cap-pre",
      expectedVersion: 3,
      actorId: "actor-resolution",
      reason: "Ajuste a cobertura disponible",
      lines: [
        { lineId: "1", kind: "replacement", quantity: "2" },
        { lineId: "2", kind: "reject", quantity: "1", description: "No cubierto" },
      ],
      recordedAt: "2026-03-13T11:20:00.000Z",
      idempotencyKey: "res-f-cap-pre-2",
    });
    const approvedPre = await ctx.claims.approveClaim({
      claimId: "f-cap-pre",
      expectedVersion: 4,
      actorId: "actor-approve",
      at: "2026-03-13T11:25:00.000Z",
      idempotencyKey: "approve-f-cap-pre-ok",
    });
    assert.equal(approvedPre.status, "approved");
    const committedCoverage = await ctx.grantQueries.getCoverage({
      grantId: capacityGrant.id,
      at: "2026-03-13T12:00:00.000Z",
    });
    assert.deepEqual(committedCoverage.balance, {
      granted: "5",
      pending: "0",
      reserved: "2",
      transferred: "3",
      terminated: "0",
      available: "0",
    });
    await ctx.claims.cancelClaim({
      claimId: "f-cap-pre",
      expectedVersion: 5,
      actorId: "actor-cancel",
      reason: "Reclamo cancelado",
      at: "2026-03-13T12:10:00.000Z",
      idempotencyKey: "cancel-f-cap-pre",
    });
    const releasedCoverage = await ctx.grantQueries.getCoverage({
      grantId: capacityGrant.id,
      at: "2026-03-13T12:15:00.000Z",
    });
    assert.equal(releasedCoverage.balance.transferred, "3");
    assert.equal(releasedCoverage.balance.reserved, "0");
    assert.equal(releasedCoverage.balance.available, "2");

    const revisionGrant = await seedGrant(ctx, {
      id: "f-rev-grant",
      policyId: "f-rev-policy",
      quantity: "5",
    });
    const revisionBase = await ctx.claims.openClaim({
      id: "f-rev-base",
      grantId: revisionGrant.id,
      counterpartyId: "counterparty-1",
      quantity: "5",
      description: "Falla de motor",
      actorId: "actor-open",
      openedAt: "2026-03-10T10:00:00.000Z",
      idempotencyKey: "open-f-rev-base",
    });
    await ctx.claims.startClaimReview({
      claimId: revisionBase.id,
      expectedVersion: 1,
      actorId: "actor-review",
      at: "2026-03-11T09:00:00.000Z",
      idempotencyKey: "review-f-rev-base",
    });
    await ctx.claims.reviseResolution({
      claimId: "f-rev-base",
      expectedVersion: 2,
      actorId: "actor-resolution",
      reason: "Parcial con rechazo",
      lines: [
        { lineId: "1", kind: "replacement", quantity: "2" },
        { lineId: "2", kind: "reject", quantity: "3", description: "Rechazado" },
      ],
      recordedAt: "2026-03-11T10:00:00.000Z",
      idempotencyKey: "res-f-rev-base-1",
    });
    await ctx.claims.approveClaim({
      claimId: "f-rev-base",
      expectedVersion: 3,
      actorId: "actor-approve",
      at: "2026-03-12T10:00:00.000Z",
      idempotencyKey: "approve-f-rev-base",
    });
    const revisionTransferClaim = await seedApprovedReplacement(
      ctx,
      revisionGrant.id,
      "3",
      "f-rev-transfer",
    );
    await ctx.claims.confirmReplacement({
      claimId: revisionTransferClaim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "3",
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "f-rd-rev-transfer",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "3",
        physicalReferences: [],
      },
      successorGrantId: "f-rev-successor",
      executionId: "f-rev-exec",
      transferId: "f-rev-transfer-tx",
      actorId: "actor-exec",
      idempotencyKey: "f-replace-rev-transfer",
    });
    const rejectedRevision = await rejection(
      ctx.claims.reviseResolution({
        claimId: "f-rev-base",
        expectedVersion: 4,
        actorId: "actor-resolution",
        reason: "Excede saldo",
        lines: [
          { lineId: "1", kind: "replacement", quantity: "3" },
          { lineId: "2", kind: "reject", quantity: "2", description: "Rechazado" },
        ],
        recordedAt: "2026-03-14T10:00:00.000Z",
        idempotencyKey: "res-f-rev-base-too-big",
      }),
    );
    assert.equal(rejectedRevision.name, "ClaimInsufficientCoverageError");
    assert.match(rejectedRevision.message, /available coverage 2/);
    assert.equal((await ctx.claimQueries.getResolution("f-rev-base")).revision, 1);
    await ctx.claims.reviseResolution({
      claimId: "f-rev-base",
      expectedVersion: 4,
      actorId: "actor-resolution",
      reason: "Ajusta pendiente",
      lines: [
        { lineId: "1", kind: "replacement", quantity: "2" },
        { lineId: "2", kind: "reject", quantity: "3", description: "Rechazado" },
      ],
      recordedAt: "2026-03-14T10:10:00.000Z",
      idempotencyKey: "res-f-rev-base-fit",
    });
    const revisionCoverage = await ctx.grantQueries.getCoverage({
      grantId: revisionGrant.id,
      at: "2026-03-14T11:00:00.000Z",
    });
    assert.equal(revisionCoverage.balance.transferred, "3");
    assert.equal(revisionCoverage.balance.reserved, "2");
    assert.equal(revisionCoverage.balance.available, "0");

    const mixGrant = await seedGrant(ctx, {
      id: "f-mix-grant",
      policyId: "f-mix-policy",
      quantity: "5",
    });
    const mixTransferClaim = await seedApprovedReplacement(ctx, mixGrant.id, "2", "f-mix-transfer");
    await ctx.claims.confirmReplacement({
      claimId: mixTransferClaim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "2",
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "f-rd-mix-transfer",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "2",
        physicalReferences: [],
      },
      successorGrantId: "f-mix-successor",
      executionId: "f-mix-exec-transfer",
      transferId: "f-mix-transfer-tx",
      actorId: "actor-exec",
      idempotencyKey: "f-replace-mix-transfer",
    });
    const mixTerminateClaim = await seedApprovedClaim(ctx, mixGrant.id, "1", "f-mix-terminate", {
      kind: "refund",
      quantity: "1",
      effect: "terminate",
    });
    await ctx.claims.confirmExecution({
      claimId: mixTerminateClaim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "1",
      occurredAt: "2026-03-13T11:00:00.000Z",
      recordedAt: "2026-03-13T11:05:00.000Z",
      reference: {
        source: "billing",
        resourceType: "refund-confirmation",
        resourceId: "f-refund-mix-terminate",
      },
      actorId: "actor-exec",
      executionId: "f-exec-mix-terminate",
      idempotencyKey: "f-exec-mix-terminate",
    });
    const mixRepairClaim = await seedApprovedClaim(ctx, mixGrant.id, "1", "f-mix-repair", {
      kind: "repair",
      quantity: "1",
    });
    await ctx.claims.confirmExecution({
      claimId: mixRepairClaim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "1",
      occurredAt: "2026-03-13T12:10:00.000Z",
      recordedAt: "2026-03-13T12:15:00.000Z",
      reference: {
        source: "workorder",
        resourceType: "work-order",
        resourceId: "f-wo-mix-repair",
      },
      actorId: "actor-exec",
      executionId: "f-exec-mix-repair",
      idempotencyKey: "f-exec-mix-repair",
    });
    const mixCoverage = await ctx.grantQueries.getCoverage({
      grantId: mixGrant.id,
      at: "2026-03-13T13:00:00.000Z",
    });
    assert.deepEqual(mixCoverage.balance, {
      granted: "5",
      pending: "0",
      reserved: "0",
      transferred: "2",
      terminated: "1",
      available: "2",
    });
    const mixRejected = await rejection(
      ctx.claims.openClaim({
        id: "f-mix-too-big",
        grantId: mixGrant.id,
        counterpartyId: "counterparty-1",
        quantity: "3",
        description: "Falla de motor",
        actorId: "actor-open",
        openedAt: "2026-03-13T13:10:00.000Z",
        idempotencyKey: "open-f-mix-too-big",
      }),
    );
    assert.equal(mixRejected.name, "ClaimInsufficientCoverageError");
    assert.match(mixRejected.message, /available coverage 2/);

    const lateGrant = await seedGrant(ctx, {
      id: "f-late-grant",
      policyId: "f-late-policy",
      quantity: "5",
    });
    const lateTransferClaim = await seedApprovedReplacement(
      ctx,
      lateGrant.id,
      "3",
      "f-late-transfer",
    );
    await ctx.claims.confirmReplacement({
      claimId: lateTransferClaim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "3",
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "f-rd-late-transfer",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "3",
        physicalReferences: [],
      },
      successorGrantId: "f-late-successor",
      executionId: "f-late-exec-transfer",
      transferId: "f-late-transfer-tx",
      actorId: "actor-exec",
      idempotencyKey: "f-replace-late-transfer",
    });
    const lateAuthorization = {
      reference: "f-auth-late",
      reason: "Apertura tardia",
      evidenceDocumentId: "f-doc-late-transfer",
    };
    const lateEvidence = [
      {
        documentId: "f-doc-late-transfer",
        kind: "purchase-proof",
        addedAt: "2026-04-10T09:00:00.000Z",
        actorId: "actor-open",
      },
    ];
    const lateRejected = await rejection(
      ctx.claims.openClaim({
        id: "f-late-too-big",
        grantId: lateGrant.id,
        counterpartyId: "counterparty-1",
        quantity: "3",
        description: "Falla de motor",
        actorId: "actor-open",
        openedAt: "2026-04-10T10:00:00.000Z",
        evidence: lateEvidence,
        externalAuthorization: lateAuthorization,
        idempotencyKey: "open-f-late-too-big",
      }),
    );
    assert.equal(lateRejected.name, "ClaimInsufficientCoverageError");
    assert.match(lateRejected.message, /available coverage 2/);
    const lateApproved = await seedApprovedClaimAt(ctx, {
      grantId: lateGrant.id,
      quantity: "2",
      claimId: "f-late-ok",
      openedAt: "2026-04-10T10:00:00.000Z",
      reviewAt: "2026-04-10T11:00:00.000Z",
      recordedAt: "2026-04-11T10:00:00.000Z",
      approveAt: "2026-04-12T10:00:00.000Z",
      evidence: lateEvidence,
      externalAuthorization: lateAuthorization,
    });
    assert.equal(lateApproved.status, "approved");

    const secondGrant = await seedGrant(ctx, {
      id: "f-second-grant",
      policyId: "f-second-policy",
      quantity: "5",
    });
    const secondFirstClaim = await seedApprovedReplacement(
      ctx,
      secondGrant.id,
      "3",
      "f-second-first",
    );
    await ctx.claims.confirmReplacement({
      claimId: secondFirstClaim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "3",
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "f-rd-second-first",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "3",
        physicalReferences: [],
      },
      successorGrantId: "f-second-successor1",
      executionId: "f-second-exec1",
      transferId: "f-second-transfer1",
      actorId: "actor-exec",
      idempotencyKey: "f-replace-second-first",
    });
    const secondSecondClaim = await seedApprovedReplacement(
      ctx,
      secondGrant.id,
      "2",
      "f-second-second",
    );
    const secondPartial = await ctx.claims.confirmReplacement({
      claimId: secondSecondClaim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "1",
      occurredAt: "2026-03-14T10:00:00.000Z",
      recordedAt: "2026-03-14T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "f-rd-second-partial1",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "1",
        physicalReferences: [],
      },
      successorGrantId: "f-second-successor2",
      executionId: "f-second-exec2",
      transferId: "f-second-transfer2",
      actorId: "actor-exec",
      idempotencyKey: "f-replace-second-partial1",
    });
    assert.equal(secondPartial.sourceBalance.transferred, "4");
    assert.equal(secondPartial.sourceBalance.reserved, "1");
    assert.equal(secondPartial.sourceBalance.available, "0");
    const secondFull = await ctx.claims.confirmReplacement({
      claimId: secondSecondClaim.id,
      expectedVersion: 5,
      lineId: "1",
      quantity: "1",
      occurredAt: "2026-03-14T11:00:00.000Z",
      recordedAt: "2026-03-14T11:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "f-rd-second-partial2",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "1",
        physicalReferences: [],
      },
      successorGrantId: "f-second-successor3",
      executionId: "f-second-exec3",
      transferId: "f-second-transfer3",
      actorId: "actor-exec",
      idempotencyKey: "f-replace-second-partial2",
    });
    assert.deepEqual(secondFull.sourceBalance, {
      granted: "5",
      pending: "0",
      reserved: "0",
      transferred: "5",
      terminated: "0",
      available: "0",
    });
    const secondRejected = await rejection(
      ctx.claims.openClaim({
        id: "f-second-third",
        grantId: secondGrant.id,
        counterpartyId: "counterparty-1",
        quantity: "1",
        description: "Falla de motor",
        actorId: "actor-open",
        openedAt: "2026-03-14T12:00:00.000Z",
        idempotencyKey: "open-f-second-third",
      }),
    );
    assert.equal(secondRejected.name, "ClaimInsufficientCoverageError");
    assert.match(secondRejected.message, /available coverage 0/);

    const delayedGrant = await seedGrant(ctx, {
      id: "f-delay-grant",
      policyId: "f-delay-policy",
      quantity: "4",
    });
    const delayedClaim = await seedApprovedReplacement(ctx, delayedGrant.id, "2", "f-delay-claim");
    const delayedResult = await ctx.claims.confirmReplacement({
      claimId: delayedClaim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "2",
      occurredAt: "2026-03-10T10:00:00.000Z",
      recordedAt: "2026-03-15T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "f-rd-delay",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "2",
        physicalReferences: [],
      },
      successorGrantId: "f-delay-successor",
      executionId: "f-delay-exec",
      transferId: "f-delay-transfer",
      actorId: "actor-exec",
      idempotencyKey: "f-replace-delay",
    });
    assert.equal(delayedResult.transfer.successorStartsAt, "2026-03-10T10:00:00.000Z");
    assert.equal(delayedResult.successorGrant.startsAt, "2026-03-10T10:00:00.000Z");
    assert.equal(delayedResult.successorGrant.endsAt, "2026-04-01T00:00:00.000Z");
    assert.equal(
      delayedResult.successorGrant.replacementProvenance.effectiveAt,
      "2026-03-15T10:05:00.000Z",
    );
    const delayedSourceBefore = await ctx.grantQueries.getCoverage({
      grantId: delayedGrant.id,
      at: "2026-03-12T00:00:00.000Z",
    });
    assert.equal(delayedSourceBefore.status, "active");
    assert.deepEqual(delayedSourceBefore.balance, {
      granted: "4",
      pending: "0",
      reserved: "0",
      transferred: "0",
      terminated: "0",
      available: "4",
    });
    const delayedSuccessorBefore = await ctx.grantQueries.getCoverage({
      grantId: "f-delay-successor",
      at: "2026-03-12T00:00:00.000Z",
    });
    assert.equal(delayedSuccessorBefore.status, "pending");
    assert.equal(delayedSuccessorBefore.startsAt, "2026-03-15T10:05:00.000Z");
    assert.equal(delayedSuccessorBefore.endsAt, "2026-04-01T00:00:00.000Z");
    assert.match(delayedSuccessorBefore.pendingReason, /effective|starts at/i);
    assert.equal(delayedSuccessorBefore.balance.available, "0");
    const delayedRejected = await rejection(
      ctx.claims.openClaim({
        id: "f-delay-successor-before",
        grantId: "f-delay-successor",
        counterpartyId: "counterparty-1",
        quantity: "1",
        description: "Falla de motor",
        actorId: "actor-open",
        openedAt: "2026-03-12T00:00:00.000Z",
        idempotencyKey: "open-f-delay-successor-before",
      }),
    );
    assert.equal(delayedRejected.name, "ClaimGrantNotActiveError");
    const delayedSourceAfter = await ctx.grantQueries.getCoverage({
      grantId: delayedGrant.id,
      at: "2026-03-16T00:00:00.000Z",
    });
    assert.equal(delayedSourceAfter.balance.transferred, "2");
    assert.equal(delayedSourceAfter.balance.available, "2");
    const delayedSuccessorAfter = await ctx.grantQueries.getCoverage({
      grantId: "f-delay-successor",
      at: "2026-03-16T00:00:00.000Z",
    });
    assert.equal(delayedSuccessorAfter.status, "active");
    assert.equal(delayedSuccessorAfter.balance.available, "2");
    const delayedSuccessorExpired = await ctx.grantQueries.getCoverage({
      grantId: "f-delay-successor",
      at: "2026-04-01T00:00:00.000Z",
    });
    assert.equal(delayedSuccessorExpired.status, "expired");
    assert.equal(delayedSuccessorExpired.balance.available, "0");
    const delayedOpened = await ctx.claims.openClaim({
      id: "f-delay-successor-after",
      grantId: "f-delay-successor",
      counterpartyId: "counterparty-1",
      quantity: "2",
      description: "Falla de motor",
      actorId: "actor-open",
      openedAt: "2026-03-16T00:00:00.000Z",
      idempotencyKey: "open-f-delay-successor-after",
    });
    assert.equal(delayedOpened.id, "f-delay-successor-after");

    const restartGrant = await seedGrant(ctx, {
      id: "f-delay-restart-grant",
      policyId: "f-delay-restart-policy",
      quantity: "1",
      replacementPolicy: "restart",
    });
    const restartClaim = await seedApprovedReplacement(
      ctx,
      restartGrant.id,
      "1",
      "f-delay-restart-claim",
    );
    const restartResult = await ctx.claims.confirmReplacement({
      claimId: restartClaim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "1",
      occurredAt: "2026-03-10T10:00:00.000Z",
      recordedAt: "2026-03-15T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "f-rd-delay-restart",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "1",
        physicalReferences: [],
      },
      successorGrantId: "f-delay-restart-successor",
      executionId: "f-delay-restart-exec",
      transferId: "f-delay-restart-transfer",
      actorId: "actor-exec",
      idempotencyKey: "f-replace-delay-restart",
    });
    assert.equal(restartResult.successorGrant.startsAt, "2026-03-10T10:00:00.000Z");
    assert.equal(restartResult.successorGrant.endsAt, "2026-04-10T10:00:00.000Z");
    assert.equal(
      restartResult.successorGrant.replacementProvenance.effectiveAt,
      "2026-03-15T10:05:00.000Z",
    );
    const restartBefore = await ctx.grantQueries.getCoverage({
      grantId: "f-delay-restart-successor",
      at: "2026-03-12T00:00:00.000Z",
    });
    assert.equal(restartBefore.status, "pending");
    assert.equal(restartBefore.balance.available, "0");
    const restartAfter = await ctx.grantQueries.getCoverage({
      grantId: "f-delay-restart-successor",
      at: "2026-03-16T00:00:00.000Z",
    });
    assert.equal(restartAfter.status, "active");
    assert.equal(restartAfter.balance.available, "1");
    const restartLater = await ctx.grantQueries.getCoverage({
      grantId: "f-delay-restart-successor",
      at: "2026-04-05T00:00:00.000Z",
    });
    assert.equal(restartLater.status, "active");
    assert.equal(restartLater.balance.available, "1");
    const restartExpired = await ctx.grantQueries.getCoverage({
      grantId: "f-delay-restart-successor",
      at: "2026-04-10T10:00:00.000Z",
    });
    assert.equal(restartExpired.status, "expired");
    assert.equal(restartExpired.balance.available, "0");

    const manualGrant = await seedGrant(ctx, {
      id: "f-delay-manual-grant",
      policyId: "f-delay-manual-policy",
      quantity: "1",
      replacementPolicy: "manual",
    });
    const manualClaim = await seedApprovedReplacement(
      ctx,
      manualGrant.id,
      "1",
      "f-delay-manual-claim",
    );
    const manualEarly = await rejection(
      ctx.claims.confirmReplacement({
        claimId: manualClaim.id,
        expectedVersion: 4,
        lineId: "1",
        quantity: "1",
        occurredAt: "2026-03-10T10:00:00.000Z",
        recordedAt: "2026-03-15T10:05:00.000Z",
        reference: {
          source: "host",
          resourceType: "replacement-delivery",
          resourceId: "f-rd-delay-manual-early",
        },
        successorSubject: {
          kind: "quantity",
          sellableId: "sellable-2",
          quantity: "1",
          physicalReferences: [],
        },
        continuity: {
          startsAt: "2026-03-14T00:00:00.000Z",
          endsAt: "2026-04-20T00:00:00.000Z",
          actorId: "actor-manual-delayed",
          reason: "Manual delayed",
        },
        actorId: "actor-exec",
        idempotencyKey: "f-replace-delay-manual-early",
      }),
    );
    assert.equal(manualEarly.name, "CoverageTransferInvalidPeriodError");
    assert.equal((await ctx.claimQueries.getClaim(manualClaim.id)).version, 4);
    assert.deepEqual(await ctx.claimQueries.getClaimExecutions(manualClaim.id), []);
    assert.deepEqual(await ctx.claimQueries.listCoverageTransfersByClaim(manualClaim.id), []);
    assert.equal(await ctx.grantQueries.getGrant("f-delay-manual-successor"), null);
    const manualResult = await ctx.claims.confirmReplacement({
      claimId: manualClaim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "1",
      occurredAt: "2026-03-10T10:00:00.000Z",
      recordedAt: "2026-03-15T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "f-rd-delay-manual",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "1",
        physicalReferences: [],
      },
      successorGrantId: "f-delay-manual-successor",
      executionId: "f-delay-manual-exec",
      transferId: "f-delay-manual-transfer",
      continuity: {
        startsAt: "2026-03-16T00:00:00.000Z",
        endsAt: "2026-04-20T00:00:00.000Z",
        actorId: "actor-manual-delayed",
        reason: "Manual delayed",
      },
      actorId: "actor-exec",
      idempotencyKey: "f-replace-delay-manual",
    });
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
      grantId: "f-delay-manual-successor",
      at: "2026-03-15T12:00:00.000Z",
    });
    assert.equal(manualBetweenSuccessor.status, "pending");
    assert.equal(manualBetweenSuccessor.balance.available, "0");
    const manualAfter = await ctx.grantQueries.getCoverage({
      grantId: "f-delay-manual-successor",
      at: "2026-03-16T00:00:00.000Z",
    });
    assert.equal(manualAfter.status, "active");
    assert.equal(manualAfter.balance.available, "1");

    const coverageRows = await admin.query(
      `select id from warranty.grants
        where company_id = $1 and origin = 'replacement'
        order by id collate "C"`,
      ["company-review-fixes"],
    );
    assert.equal(coverageRows.rows.length >= 5, true);
  });
});

test("replacements: PostgreSQL rejects invalid raw transfer insertions for subject, dates, continuity, provenance and over-transfer", async () => {
  await withDatabase(async (admin, app) => {
    const scope = new CompanyScope("company-invalid-transfer", "scope-actor");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store, "i");
    const grant = await seedGrant(ctx, {
      id: "i-grant",
      policyId: "i-policy",
      quantity: "5",
    });
    await seedApprovedReplacement(ctx, grant.id, "5", "i-claim");
    const company = "company-invalid-transfer";
    const sourceId = grant.id;
    const occurredAt = "2026-03-13T10:00:00.000Z";
    const recordedAt = "2026-03-13T10:05:00.000Z";
    const effectiveAt = "2026-03-13T10:05:00.000Z";
    const endsAt = "2026-04-01T00:00:00.000Z";

    const client = await app.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('app.company_id', $1, true)", [company]);
      const invalidCases = [
        {
          name: "qty",
          successorQuantity: "1",
          transferQuantity: "2",
          pattern: /subject quantity/i,
        },
        {
          name: "date",
          successorQuantity: "2",
          transferQuantity: "2",
          successorEndsAt: "2026-04-02T00:00:00.000Z",
          pattern: /dates/i,
        },
        {
          name: "continuity",
          successorQuantity: "2",
          transferQuantity: "2",
          continuityPolicy: "restart",
          pattern: /continuity/i,
        },
        {
          name: "provenance",
          successorQuantity: "2",
          transferQuantity: "2",
          provenanceTransferId: "i-other-transfer",
          pattern: /provenance/i,
        },
        {
          name: "overtransfer",
          successorQuantity: "6",
          transferQuantity: "6",
          pattern: /exceeds source grant coverage/i,
        },
      ];
      for (const item of invalidCases) {
        const successorId = `i-successor-${item.name}`;
        const executionId = `i-exec-${item.name}`;
        const transferId = `i-transfer-${item.name}`;
        const referenceId = `i-rd-${item.name}`;
        const successorStartsAt = item.successorStartsAt ?? occurredAt;
        const successorEndsAt = item.successorEndsAt ?? endsAt;
        const transferStartsAt = item.transferStartsAt ?? occurredAt;
        const transferEndsAt = item.transferEndsAt ?? endsAt;
        const provenance = {
          previousGrantId: sourceId,
          claimId: "i-claim",
          resolutionRevision: 1,
          lineId: "1",
          executionId,
          transferId: item.provenanceTransferId ?? transferId,
          effectiveAt,
          reference: {
            source: "host",
            resourceType: "replacement-delivery",
            resourceId: referenceId,
          },
        };
        await client.query("savepoint invalid_transfer_case");
        try {
          await client.query(
            `insert into warranty.grants
               (company_id, id, direction, subject_kind, sellable_id, unit_id, quantity,
                physical_references, counterparty_id, snapshot, origin, starts_on, recorded_at,
                occurred_at, starts_at, ends_at, actor_id, reason, replacement_provenance)
             select company_id, $1, direction, subject_kind, sellable_id, unit_id, $2,
                    physical_references, counterparty_id, snapshot, 'replacement', starts_on,
                    $3, $4, $5, $6, actor_id, reason, $7::jsonb
               from warranty.grants
              where company_id = $8 and id = $9`,
            [
              successorId,
              item.successorQuantity,
              recordedAt,
              occurredAt,
              successorStartsAt,
              successorEndsAt,
              JSON.stringify(provenance),
              company,
              sourceId,
            ],
          );
          await client.query(
            `insert into warranty.claim_executions
               (company_id, id, grant_id, claim_id, revision, line_id, kind, effect, quantity,
                reference_source, reference_resource_type, reference_resource_id, occurred_at,
                recorded_at, actor_id)
             values ($1, $2, $3, $4, 1, '1', 'replacement', 'transfer', $5, 'host',
                     'replacement-delivery', $6, $7, $8, 'actor-exec')`,
            [
              company,
              executionId,
              sourceId,
              "i-claim",
              item.transferQuantity,
              referenceId,
              occurredAt,
              recordedAt,
            ],
          );
          await assert.rejects(
            client.query(
              `insert into warranty.claim_coverage_transfers
                 (company_id, id, source_grant_id, successor_grant_id, claim_id, revision,
                  line_id, execution_id, quantity, occurred_at, recorded_at, continuity_policy,
                  successor_starts_at, successor_ends_at, actor_id, reason, reference_source,
                  reference_resource_type, reference_resource_id)
               values ($1, $2, $3, $4, $5, 1, '1', $6, $7, $8, $9, $10, $11, $12,
                       'actor-exec', null, 'host', 'replacement-delivery', $13)`,
              [
                company,
                transferId,
                sourceId,
                successorId,
                "i-claim",
                executionId,
                item.transferQuantity,
                occurredAt,
                recordedAt,
                item.continuityPolicy ?? "remaining",
                transferStartsAt,
                transferEndsAt,
                referenceId,
              ],
            ),
            (error) => error.code === "23514" && item.pattern.test(error.message),
            item.name,
          );
        } finally {
          await client.query("rollback to savepoint invalid_transfer_case");
        }
      }
      await client.query("rollback");
    } finally {
      client.release();
    }
    const persisted = await admin.query(
      `select
         (select count(*)::int from warranty.claim_coverage_transfers where company_id = $1)
           as transfers,
         (select count(*)::int from warranty.claim_executions where company_id = $1)
           as executions`,
      [company],
    );
    assert.deepEqual(persisted.rows[0], { transfers: 0, executions: 0 });
  });
});

test("replacements: PostgreSQL rejects authorized late claims on empty-window expired successors and keeps valid expired windows claimable", async () => {
  await withDatabase(async (admin, app) => {
    const company = "company-expired-window";
    const scope = new CompanyScope(company, "scope-actor");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store, "e");

    const source = await seedGrant(ctx, {
      id: "e-source",
      policyId: "e-policy",
      quantity: "2",
    });
    const sourceClaim = await seedApprovedReplacement(ctx, source.id, "2", "e-claim");
    const emptyReplacement = await ctx.claims.confirmReplacement({
      claimId: sourceClaim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "2",
      occurredAt: "2026-04-05T10:00:00.000Z",
      recordedAt: "2026-04-06T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "e-rd-empty-window",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "2",
        physicalReferences: [],
      },
      successorGrantId: "e-empty-successor",
      executionId: "e-empty-exec",
      transferId: "e-empty-transfer",
      actorId: "actor-exec",
      idempotencyKey: "e-replace-empty",
    });
    assert.equal(emptyReplacement.successorGrant.startsAt, "2026-04-05T10:00:00.000Z");
    assert.equal(emptyReplacement.successorGrant.endsAt, "2026-04-01T00:00:00.000Z");
    assert.ok(
      Date.parse(emptyReplacement.successorGrant.startsAt) >=
        Date.parse(emptyReplacement.successorGrant.endsAt),
    );
    const emptyCoverage = await ctx.grantQueries.getCoverage({
      grantId: "e-empty-successor",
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
    const mutationCounts = async () => {
      const result = await admin.query(
        `select
           (select count(*)::int from warranty.claims
             where company_id = $1 and grant_id = $2) as claims,
           (select count(*)::int from warranty.grants
             where company_id = $1 and origin = 'replacement') as successors,
           (select count(*)::int from warranty.claim_coverage_transfers
             where company_id = $1) as transfers`,
        [company, "e-empty-successor"],
      );
      return result.rows[0];
    };
    const before = await mutationCounts();
    const emptyOpenBase = {
      grantId: "e-empty-successor",
      counterpartyId: "counterparty-1",
      description: "Falla tardia",
      actorId: "actor-open",
      openedAt: "2026-04-07T00:00:00.000Z",
    };
    const withoutAuthorization = await rejection(
      ctx.claims.openClaim({
        ...emptyOpenBase,
        id: "e-empty-no-auth",
        quantity: "1",
        idempotencyKey: "e-open-empty-no-auth",
      }),
    );
    assert.equal(withoutAuthorization.name, "ClaimExternalAuthorizationRequiredError");
    const emptyEvidence = [
      {
        documentId: "e-doc-empty-window",
        kind: "purchase-proof",
        addedAt: "2026-04-06T00:00:00.000Z",
        actorId: "actor-open",
      },
    ];
    const emptyAuthorization = {
      reference: "e-auth-empty-window",
      reason: "Apertura tardia",
      evidenceDocumentId: "e-doc-empty-window",
    };
    const insufficient = await rejection(
      ctx.claims.openClaim({
        ...emptyOpenBase,
        id: "e-empty-authorized",
        quantity: "1",
        evidence: emptyEvidence,
        externalAuthorization: emptyAuthorization,
        idempotencyKey: "e-open-empty-authorized",
      }),
    );
    assert.equal(insufficient.name, "ClaimInsufficientCoverageError");
    assert.match(insufficient.message, /available coverage 0/);
    assert.equal(await ctx.claimQueries.getClaim("e-empty-authorized"), null);
    assert.deepEqual(await mutationCounts(), before);
    assert.deepEqual(
      await ctx.grantQueries.getCoverage({
        grantId: "e-empty-successor",
        at: "2026-04-07T00:00:00.000Z",
      }),
      emptyCoverage,
    );

    const validSource = await seedGrant(ctx, {
      id: "e-valid-source",
      policyId: "e-valid-policy",
      quantity: "2",
    });
    const validClaim = await seedApprovedReplacement(ctx, validSource.id, "2", "e-valid-claim");
    const validReplacement = await ctx.claims.confirmReplacement({
      claimId: validClaim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "2",
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "e-rd-valid-window",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "2",
        physicalReferences: [],
      },
      successorGrantId: "e-valid-successor",
      executionId: "e-valid-exec",
      transferId: "e-valid-transfer",
      actorId: "actor-exec",
      idempotencyKey: "e-replace-valid",
    });
    assert.ok(
      Date.parse(validReplacement.successorGrant.endsAt) >
        Date.parse(validReplacement.successorGrant.startsAt),
    );
    const validExpired = await ctx.grantQueries.getCoverage({
      grantId: "e-valid-successor",
      at: "2026-04-10T00:00:00.000Z",
    });
    assert.equal(validExpired.status, "expired");
    assert.equal(validExpired.balance.available, "0");
    const validLate = await ctx.claims.openClaim({
      id: "e-valid-late",
      grantId: "e-valid-successor",
      counterpartyId: "counterparty-1",
      quantity: "2",
      description: "Falla tardia autorizada",
      actorId: "actor-open",
      openedAt: "2026-04-10T00:00:00.000Z",
      evidence: [
        {
          documentId: "e-doc-valid-window",
          kind: "purchase-proof",
          addedAt: "2026-04-09T00:00:00.000Z",
          actorId: "actor-open",
        },
      ],
      externalAuthorization: {
        reference: "e-auth-valid-window",
        reason: "Apertura tardia",
        evidenceDocumentId: "e-doc-valid-window",
      },
      idempotencyKey: "e-open-valid-late",
    });
    assert.equal(validLate.id, "e-valid-late");
    assert.equal(validLate.quantity, "2");
    assert.equal(validLate.status, "open");
  });
});

test("replacements: PostgreSQL serializes concurrent raw transfer insertions on the source grant lock", async () => {
  await withDatabase(async (admin, app) => {
    const company = "company-raw-race";
    const scope = new CompanyScope(company, "scope-actor");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store, "r");
    const source = await seedGrant(ctx, {
      id: "r-grant",
      policyId: "r-policy",
      quantity: "2",
    });
    await seedApprovedReplacement(ctx, source.id, "2", "r-claim");
    const occurredAt = "2026-03-13T10:00:00.000Z";
    const recordedAt = "2026-03-13T10:05:00.000Z";
    const startsAt = occurredAt;
    const endsAt = "2026-04-01T00:00:00.000Z";
    const setup = await app.connect();
    try {
      await setup.query("begin");
      await setup.query("select set_config('app.company_id', $1, true)", [company]);
      for (const side of ["a", "b"]) {
        const successorId = `r-successor-${side}`;
        const executionId = `r-exec-${side}`;
        const transferId = `r-transfer-${side}`;
        const referenceId = `r-rd-${side}`;
        const provenance = {
          previousGrantId: source.id,
          claimId: "r-claim",
          resolutionRevision: 1,
          lineId: "1",
          executionId,
          transferId,
          effectiveAt: recordedAt,
          reference: {
            source: "host",
            resourceType: "replacement-delivery",
            resourceId: referenceId,
          },
        };
        await setup.query(
          `insert into warranty.grants
             (company_id, id, direction, subject_kind, sellable_id, unit_id, quantity,
              physical_references, counterparty_id, snapshot, origin, starts_on, recorded_at,
              occurred_at, starts_at, ends_at, actor_id, reason, replacement_provenance)
           select company_id, $1, direction, subject_kind, sellable_id, unit_id, $2,
                  physical_references, counterparty_id, snapshot, 'replacement', starts_on,
                  $3, $4, $5, $6, actor_id, reason, $7::jsonb
             from warranty.grants
            where company_id = $8 and id = $9`,
          [
            successorId,
            "2",
            recordedAt,
            occurredAt,
            startsAt,
            endsAt,
            JSON.stringify(provenance),
            company,
            source.id,
          ],
        );
        await setup.query(
          `insert into warranty.claim_executions
             (company_id, id, grant_id, claim_id, revision, line_id, kind, effect, quantity,
              reference_source, reference_resource_type, reference_resource_id, occurred_at,
              recorded_at, actor_id)
           values ($1, $2, $3, $4, 1, '1', 'replacement', 'transfer', $5, 'host',
                   'replacement-delivery', $6, $7, $8, 'actor-exec')`,
          [company, executionId, source.id, "r-claim", "2", referenceId, occurredAt, recordedAt],
        );
      }
      await setup.query("commit");
    } catch (error) {
      await setup.query("rollback").catch(() => {});
      throw error;
    } finally {
      setup.release();
    }

    const transferInsert = (successorId, executionId, transferId, referenceId) => [
      `insert into warranty.claim_coverage_transfers
         (company_id, id, source_grant_id, successor_grant_id, claim_id, revision, line_id,
          execution_id, quantity, occurred_at, recorded_at, continuity_policy,
          successor_starts_at, successor_ends_at, actor_id, reason, reference_source,
          reference_resource_type, reference_resource_id)
       values ($1, $2, $3, $4, $5, 1, '1', $6, '2', $7, $8, 'remaining', $9, $10,
               'actor-exec', null, 'host', 'replacement-delivery', $11)`,
      [
        company,
        transferId,
        source.id,
        successorId,
        "r-claim",
        executionId,
        occurredAt,
        recordedAt,
        startsAt,
        endsAt,
        referenceId,
      ],
    ];
    const left = await app.connect();
    const right = await app.connect();
    let leftCommitted = false;
    try {
      await left.query("begin");
      await left.query("select set_config('app.company_id', $1, true)", [company]);
      await right.query("begin");
      await right.query("select set_config('app.company_id', $1, true)", [company]);
      const [leftSql, leftParams] = transferInsert(
        "r-successor-a",
        "r-exec-a",
        "r-transfer-a",
        "r-rd-a",
      );
      await left.query(leftSql, leftParams);
      let rightOutcome = null;
      const [rightSql, rightParams] = transferInsert(
        "r-successor-b",
        "r-exec-b",
        "r-transfer-b",
        "r-rd-b",
      );
      const rightPending = right.query(rightSql, rightParams).then(
        () => {
          rightOutcome = { ok: true };
          return rightOutcome;
        },
        (error) => {
          rightOutcome = { ok: false, error };
          return rightOutcome;
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.equal(
        rightOutcome,
        null,
        "the second raw transfer insert must wait for the source grant row lock",
      );
      await left.query("commit");
      leftCommitted = true;
      await rightPending;
      assert.equal(rightOutcome?.ok, false);
      assert.equal(rightOutcome.error.code, "23514");
      assert.match(rightOutcome.error.message, /exceeds source grant coverage/i);
    } finally {
      if (!leftCommitted) {
        await left.query("rollback").catch(() => {});
      }
      await right.query("rollback").catch(() => {});
      left.release();
      right.release();
    }

    const rows = await admin.query(
      `select id from warranty.claim_coverage_transfers
        where company_id = $1 and source_grant_id = $2
        order by id collate "C"`,
      [company, source.id],
    );
    assert.deepEqual(
      rows.rows.map((row) => row.id),
      ["r-transfer-a"],
    );
  });
});

test("replacements: PostgreSQL successor coverage follows audited date corrections and empty windows", async () => {
  await withDatabase(async (admin, app) => {
    const company = "company-correction-window";
    const scope = new CompanyScope(company, "scope-actor");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store, "k");

    const source = await seedGrant(ctx, {
      id: "k-source",
      policyId: "k-policy",
      quantity: "2",
      replacementPolicy: "restart",
    });
    const claim = await seedApprovedReplacement(ctx, source.id, "2", "k-claim");
    const replaced = await ctx.claims.confirmReplacement({
      claimId: claim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "2",
      occurredAt: "2026-03-10T10:00:00.000Z",
      recordedAt: "2026-03-15T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "k-rd-1",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "2",
        physicalReferences: [],
      },
      successorGrantId: "k-successor-1",
      executionId: "k-exec-1",
      transferId: "k-transfer-1",
      actorId: "actor-exec",
      idempotencyKey: "k-replace-1",
    });
    assert.equal(replaced.successorGrant.startsAt, "2026-03-10T10:00:00.000Z");
    assert.equal(replaced.successorGrant.endsAt, "2026-04-10T10:00:00.000Z");
    assert.equal(
      replaced.successorGrant.replacementProvenance.effectiveAt,
      "2026-03-15T10:05:00.000Z",
    );
    const persistedProvenance = await admin.query(
      `select replacement_provenance->>'effectiveAt' as effective_at
         from warranty.grants
        where company_id = $1 and id = 'k-successor-1'`,
      [company],
    );
    assert.equal(persistedProvenance.rows[0].effective_at, "2026-03-15T10:05:00.000Z");

    const correctedLater = await ctx.grants.correctGrantDates({
      grantId: "k-successor-1",
      startsAt: "2026-03-20T00:00:00.000Z",
      actorId: "actor-correction",
      reason: "Fecha real corregida",
      idempotencyKey: "k-correct-later",
      recordedAt: "2026-03-17T00:00:00.000Z",
    });
    assert.equal(correctedLater.status, "pending");
    assert.equal(correctedLater.startsAt, "2026-03-20T00:00:00.000Z");
    assert.equal(correctedLater.endsAt, "2026-04-20T00:00:00.000Z");
    assert.equal(correctedLater.balance.available, "0");

    const historicalBeforeCorrection = await ctx.grantQueries.getCoverage({
      grantId: "k-successor-1",
      at: "2026-03-16T00:00:00.000Z",
    });
    assert.equal(historicalBeforeCorrection.status, "active");
    assert.equal(historicalBeforeCorrection.endsAt, "2026-04-10T10:00:00.000Z");
    assert.equal(historicalBeforeCorrection.balance.available, "2");
    assert.equal(historicalBeforeCorrection.history.dateCorrections.length, 0);

    const pendingAfterCorrection = await ctx.grantQueries.getCoverage({
      grantId: "k-successor-1",
      at: "2026-03-18T00:00:00.000Z",
    });
    assert.equal(pendingAfterCorrection.status, "pending");
    assert.equal(pendingAfterCorrection.startsAt, "2026-03-20T00:00:00.000Z");
    assert.equal(pendingAfterCorrection.endsAt, "2026-04-20T00:00:00.000Z");
    assert.match(pendingAfterCorrection.pendingReason, /starts at/i);
    assert.equal(pendingAfterCorrection.balance.available, "0");

    const activeAfterCorrection = await ctx.grantQueries.getCoverage({
      grantId: "k-successor-1",
      at: "2026-03-20T00:00:00.000Z",
    });
    assert.equal(activeAfterCorrection.status, "active");
    assert.equal(activeAfterCorrection.balance.available, "2");

    const chainClaim = await seedApprovedClaimAt(ctx, {
      grantId: "k-successor-1",
      quantity: "1",
      claimId: "k-chain-claim",
      openedAt: "2026-03-20T01:00:00.000Z",
      reviewAt: "2026-03-20T02:00:00.000Z",
      recordedAt: "2026-03-20T03:00:00.000Z",
      approveAt: "2026-03-21T00:00:00.000Z",
      line: { kind: "replacement", quantity: "1" },
    });
    const chain = await ctx.claims.confirmReplacement({
      claimId: chainClaim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "1",
      occurredAt: "2026-03-21T10:00:00.000Z",
      recordedAt: "2026-03-21T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "k-rd-chain",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-3",
        quantity: "1",
        physicalReferences: [],
      },
      successorGrantId: "k-successor-2",
      executionId: "k-exec-2",
      transferId: "k-transfer-2",
      actorId: "actor-exec",
      idempotencyKey: "k-replace-chain",
    });
    assert.equal(chain.successorGrant.replacementProvenance.previousGrantId, "k-successor-1");
    assert.equal(chain.successorGrant.startsAt, "2026-03-21T10:00:00.000Z");
    assert.equal(chain.successorGrant.endsAt, "2026-04-21T10:00:00.000Z");
    assert.equal(
      chain.successorGrant.replacementProvenance.effectiveAt,
      "2026-03-21T10:05:00.000Z",
    );
    const chainAfter = await ctx.grantQueries.getCoverage({
      grantId: "k-successor-2",
      at: "2026-03-22T00:00:00.000Z",
    });
    assert.equal(chainAfter.status, "active");
    assert.equal(chainAfter.balance.available, "1");

    const emptySource = await seedGrant(ctx, {
      id: "k-empty-source",
      policyId: "k-empty-policy",
      quantity: "2",
      replacementPolicy: "restart",
    });
    const emptyClaim = await seedApprovedReplacement(ctx, emptySource.id, "2", "k-empty-claim");
    await ctx.claims.confirmReplacement({
      claimId: emptyClaim.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "2",
      occurredAt: "2026-03-10T10:00:00.000Z",
      recordedAt: "2026-03-15T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "k-rd-empty",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "2",
        physicalReferences: [],
      },
      successorGrantId: "k-empty-successor",
      executionId: "k-empty-exec",
      transferId: "k-empty-transfer",
      actorId: "actor-exec",
      idempotencyKey: "k-replace-empty",
    });
    const beforeShortening = await ctx.grantQueries.getCoverage({
      grantId: "k-empty-successor",
      at: "2026-03-16T00:00:00.000Z",
    });
    assert.equal(beforeShortening.status, "active");
    assert.equal(beforeShortening.balance.available, "2");
    await ctx.grants.correctGrantDates({
      grantId: "k-empty-successor",
      startsAt: "2026-02-01T00:00:00.000Z",
      actorId: "actor-correction",
      reason: "Mueve fin antes de la transferencia",
      idempotencyKey: "k-correct-empty",
      recordedAt: "2026-03-17T00:00:00.000Z",
    });
    const invalidWindow = await ctx.grantQueries.getCoverage({
      grantId: "k-empty-successor",
      at: "2026-03-18T00:00:00.000Z",
    });
    assert.equal(invalidWindow.status, "expired");
    assert.equal(invalidWindow.balance.available, "0");
    const lateRejected = await rejection(
      ctx.claims.openClaim({
        id: "k-empty-late",
        grantId: "k-empty-successor",
        counterpartyId: "counterparty-1",
        quantity: "1",
        description: "Falla tardia",
        actorId: "actor-open",
        openedAt: "2026-03-18T00:00:00.000Z",
        evidence: [
          {
            documentId: "k-doc-empty",
            kind: "purchase-proof",
            addedAt: "2026-03-18T00:00:00.000Z",
            actorId: "actor-open",
          },
        ],
        externalAuthorization: {
          reference: "k-auth-empty",
          reason: "Apertura tardia",
          evidenceDocumentId: "k-doc-empty",
        },
        idempotencyKey: "k-open-empty-late",
      }),
    );
    assert.equal(lateRejected.name, "ClaimInsufficientCoverageError");
    assert.match(lateRejected.message, /available coverage 0/);
    assert.deepEqual(await ctx.claimQueries.listClaims({ grantId: "k-empty-successor" }), []);

    const cancelled = await ctx.grants.cancelGrant({
      grantId: "k-empty-successor",
      actorId: "actor-cancel",
      reason: "Anula sucesora vencida",
      idempotencyKey: "k-cancel-empty",
      recordedAt: "2026-03-19T00:00:00.000Z",
    });
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.balance.available, "0");
    const historicalBeforeCancel = await ctx.grantQueries.getCoverage({
      grantId: "k-empty-successor",
      at: "2026-03-18T00:00:00.000Z",
    });
    assert.equal(historicalBeforeCancel.status, "expired");
    assert.equal(historicalBeforeCancel.balance.available, "0");
    const afterCancel = await ctx.grantQueries.getCoverage({
      grantId: "k-empty-successor",
      at: "2026-03-19T00:00:00.000Z",
    });
    assert.equal(afterCancel.status, "cancelled");
    assert.equal(afterCancel.balance.available, "0");
  });
});

test("replacements: commercial fact correlation prevents duplicate generic grants in PostgreSQL", async () => {
  await withDatabase(async (admin, app) => {
    const company = "company-commercial-fact";
    const scope = new CompanyScope(company, "scope-actor");
    const store = new PostgresWarrantyPolicyStore(app, scope);
    const ctx = commandsFor(store, "cf");
    const factCommands = new WarrantyFactCommands(store, {
      idGenerator: createIds("cff"),
      clock: fixedClock(),
    });
    const factA = {
      producer: "billing",
      factKind: "product-delivery",
      factId: "cf-del-a",
      sourceDocumentId: "cf-sale-a",
      sourceLineId: "l1",
    };
    const envelopeA = quantityDeliveryEnvelope(
      {
        deliveryId: "cf-del-a",
        sourceDocumentId: "cf-sale-a",
        sourceLineId: "l1",
        sellableId: "sellable-2",
        quantity: "2",
        partyId: "counterparty-1",
      },
      { messageId: "cf:del-a", companyId: company },
    );
    await seedGrant(ctx, { id: "cf-grant-a", policyId: "cf-policy-a", quantity: "2" });
    const claimA = await seedApprovedReplacement(ctx, "cf-grant-a", "2", "cf-claim-a");
    const replacement = await ctx.claims.confirmReplacement({
      claimId: claimA.id,
      expectedVersion: 4,
      lineId: "1",
      quantity: "2",
      occurredAt: "2026-03-13T10:00:00.000Z",
      recordedAt: "2026-03-13T10:05:00.000Z",
      reference: {
        source: "host",
        resourceType: "replacement-delivery",
        resourceId: "cf-rd-a",
      },
      successorSubject: {
        kind: "quantity",
        sellableId: "sellable-2",
        quantity: "2",
        physicalReferences: [],
      },
      successorGrantId: "cf-successor-a",
      executionId: "cf-exec-a",
      transferId: "cf-transfer-a",
      commercialFact: factA,
      actorId: "actor-exec",
      idempotencyKey: "cf-replace-a",
    });
    assert.deepEqual(replacement.successorGrant.sourceFact, factA);
    await assert.rejects(
      () => factCommands.consumeBillingFact(envelopeA),
      (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
    );
    const countsA = await admin.query(
      `select
         (select count(*)::int from warranty.grants
           where company_id = $1 and producer = 'billing' and fact_id = $2) as fact_grants,
         (select count(*)::int from warranty.grants
           where company_id = $1 and origin = 'replacement') as successors,
         (select count(*)::int from warranty.outbox_message
           where company_id = $1 and topic = 'warranty.grant-registered'
             and aggregate_id = 'cf-successor-a') as successor_events,
         (select count(*)::int from warranty.inbox_message
           where company_id = $1 and message_id = $3) as inbox_rows`,
      [company, factA.factId, "cf:del-a"],
    );
    assert.deepEqual(countsA.rows[0], {
      fact_grants: 1,
      successors: 1,
      successor_events: 1,
      inbox_rows: 0,
    });

    const factB = {
      producer: "billing",
      factKind: "product-delivery",
      factId: "cf-del-b",
      sourceDocumentId: "cf-sale-b",
      sourceLineId: "l1",
    };
    const envelopeB = quantityDeliveryEnvelope(
      {
        deliveryId: "cf-del-b",
        sourceDocumentId: "cf-sale-b",
        sourceLineId: "l1",
        sellableId: "sellable-2",
        quantity: "2",
        partyId: "counterparty-1",
      },
      { messageId: "cf:del-b", companyId: company },
    );
    const generic = await factCommands.consumeBillingFact(envelopeB);
    assert.equal(generic.outcome, "grant");
    await seedGrant(ctx, { id: "cf-grant-b", policyId: "cf-policy-b", quantity: "2" });
    const claimB = await seedApprovedReplacement(ctx, "cf-grant-b", "2", "cf-claim-b");
    const outboxBefore = await admin.query(
      "select count(*)::int as count from warranty.outbox_message where company_id = $1",
      [company],
    );
    const conflict = await rejection(
      ctx.claims.confirmReplacement({
        claimId: claimB.id,
        expectedVersion: 4,
        lineId: "1",
        quantity: "2",
        occurredAt: "2026-03-13T10:00:00.000Z",
        recordedAt: "2026-03-13T10:05:00.000Z",
        reference: {
          source: "host",
          resourceType: "replacement-delivery",
          resourceId: "cf-rd-b",
        },
        successorSubject: {
          kind: "quantity",
          sellableId: "sellable-2",
          quantity: "2",
          physicalReferences: [],
        },
        successorGrantId: "cf-successor-b",
        executionId: "cf-exec-b",
        transferId: "cf-transfer-b",
        commercialFact: factB,
        actorId: "actor-exec",
        idempotencyKey: "cf-replace-b",
      }),
    );
    assert.equal(conflict.name, "ClaimReplacementCommercialFactConflictError");
    const after = await admin.query(
      `select
         (select count(*)::int from warranty.grants
           where company_id = $1 and producer = 'billing' and fact_id = $2) as fact_grants,
         (select count(*)::int from warranty.grants
           where company_id = $1 and id = 'cf-successor-b') as successor_b,
         (select count(*)::int from warranty.claim_executions
           where company_id = $1 and claim_id = 'cf-claim-b') as executions_b,
         (select count(*)::int from warranty.claim_coverage_transfers
           where company_id = $1 and claim_id = 'cf-claim-b') as transfers_b,
         (select version from warranty.claims
           where company_id = $1 and id = 'cf-claim-b') as claim_version,
         (select count(*)::int from warranty.outbox_message where company_id = $1) as outbox`,
      [company, factB.factId],
    );
    assert.deepEqual(after.rows[0], {
      fact_grants: 1,
      successor_b: 0,
      executions_b: 0,
      transfers_b: 0,
      claim_version: 4,
      outbox: outboxBefore.rows[0].count,
    });
  });
});
