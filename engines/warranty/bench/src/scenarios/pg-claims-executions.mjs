import { createWarrantyEngine } from "../../../packages/core/dist/index.js";
import { PostgresWarrantyPolicyStore } from "../../../packages/postgres/dist/index.js";

import { FIXED_CLOCK, createIds } from "../support/fixtures.mjs";
import { measureCase } from "../support/case.mjs";
import {
  buildSnapshotJson,
  scopeFor,
  warmupCount,
  withCompanyTx,
} from "../support/pg-fixtures.mjs";

const GRANT_COLUMNS = [
  "company_id",
  "id",
  "direction",
  "subject_kind",
  "sellable_id",
  "unit_id",
  "quantity",
  "physical_references",
  "counterparty_id",
  "snapshot",
  "origin",
  "starts_on",
  "recorded_at",
  "occurred_at",
  "starts_at",
  "ends_at",
  "producer",
  "fact_kind",
  "fact_id",
  "source_document_id",
  "source_line_id",
  "source_unit_id",
  "actor_id",
  "reason",
  "historical_state",
  "historical_fact_verified",
];

function line(lineId, kind, quantity, overrides = {}) {
  return { lineId, kind, quantity, ...overrides };
}

async function seedFlowGrants(pool, companyId, prefix, count, { quantity, endsAt }) {
  const snapshot = JSON.stringify(
    buildSnapshotJson({
      policyId: `${prefix}-policy`,
      direction: "issued",
      tracking: "quantity",
      startsOn: "manual",
      term: { length: 3, unit: "month" },
    }),
  );
  await withCompanyTx(pool, companyId, async (client) => {
    for (let index = 0; index < count; index += 1) {
      const grantId = `${prefix}-grant-${String(index)}`;
      const values = [
        companyId,
        grantId,
        "issued",
        "quantity",
        "sellable-1",
        null,
        quantity,
        "[]",
        "party-1",
        snapshot,
        "manual",
        "manual",
        "2026-01-20T00:00:00.000Z",
        null,
        "2026-02-01T00:00:00.000Z",
        endsAt,
        null,
        null,
        null,
        null,
        null,
        null,
        "bench-seed",
        "bench seed manual",
        null,
        false,
      ];
      const placeholders = values.map((_, position) => `$${String(position + 1)}`);
      const snapshotIndex = GRANT_COLUMNS.indexOf("snapshot") + 1;
      placeholders[snapshotIndex - 1] = `$${String(snapshotIndex)}::jsonb`;
      const referencesIndex = GRANT_COLUMNS.indexOf("physical_references") + 1;
      placeholders[referencesIndex - 1] = `$${String(referencesIndex)}::jsonb`;
      await client.query(
        `insert into warranty.grants (${GRANT_COLUMNS.join(", ")})
         values (${placeholders.join(", ")})`,
        values,
      );
    }
  });
}

async function mixedFlow(engine, prefix, index) {
  const grantId = `${prefix}-grant-${String(index)}`;
  const claimId = `${prefix}-claim-${String(index)}`;
  await engine.claims.openClaim({
    id: claimId,
    grantId,
    counterpartyId: "party-1",
    quantity: "5",
    description: "bench mixed 5-unit claim",
    actorId: "bench-open",
    openedAt: "2026-02-05T10:00:00.000Z",
    idempotencyKey: `${prefix}-open-${String(index)}`,
  });
  await engine.claims.startClaimReview({
    claimId,
    expectedVersion: 1,
    actorId: "bench-review",
    at: "2026-02-06T09:00:00.000Z",
    idempotencyKey: `${prefix}-review-${String(index)}`,
  });
  await engine.claims.reviseResolution({
    claimId,
    expectedVersion: 2,
    actorId: "bench-resolution",
    reason: "bench initial mixed resolution",
    lines: [
      line("repair", "repair", "1"),
      line("terminate", "refund", "1", { effect: "terminate" }),
      line("preserve", "refund", "1", { effect: "preserve" }),
      line("replacement", "replacement", "1"),
      line("reject", "reject", "1", { description: "bench reject" }),
    ],
    recordedAt: "2026-02-07T10:00:00.000Z",
    idempotencyKey: `${prefix}-res1-${String(index)}`,
  });
  await engine.claims.approveClaim({
    claimId,
    expectedVersion: 3,
    actorId: "bench-approve",
    at: "2026-02-07T11:00:00.000Z",
    idempotencyKey: `${prefix}-approve-${String(index)}`,
  });
  await engine.claims.startExecution({
    claimId,
    expectedVersion: 4,
    actorId: "bench-start",
    reason: "bench execution start",
    at: "2026-02-08T10:00:00.000Z",
    idempotencyKey: `${prefix}-start-${String(index)}`,
  });
  await engine.claims.confirmExecution({
    claimId,
    expectedVersion: 5,
    lineId: "repair",
    quantity: "1",
    occurredAt: "2026-02-09T10:00:00.000Z",
    recordedAt: "2026-02-09T10:05:00.000Z",
    reference: {
      source: "workorder",
      resourceType: "work-order",
      resourceId: `${prefix}-wo-${String(index)}`,
    },
    actorId: "bench-exec",
    executionId: `${prefix}-exec-repair-${String(index)}`,
    idempotencyKey: `${prefix}-exec-repair-key-${String(index)}`,
  });
  await engine.claims.reviseResolution({
    claimId,
    expectedVersion: 6,
    actorId: "bench-resolution",
    reason: "bench revise after execution",
    lines: [
      line("repair", "repair", "1"),
      line("terminate", "refund", "1", { effect: "terminate" }),
      line("preserve", "reject", "1", { description: "bench reject" }),
      line("replacement", "replacement", "1"),
      line("reject", "reject", "1", { description: "bench reject" }),
    ],
    recordedAt: "2026-02-09T11:00:00.000Z",
    idempotencyKey: `${prefix}-res2-${String(index)}`,
  });
  await engine.claims.confirmExecution({
    claimId,
    expectedVersion: 7,
    lineId: "terminate",
    quantity: "1",
    occurredAt: "2026-02-10T10:00:00.000Z",
    recordedAt: "2026-02-10T10:05:00.000Z",
    reference: {
      source: "billing",
      resourceType: "refund-confirmation",
      resourceId: `${prefix}-refund-${String(index)}`,
    },
    actorId: "bench-exec",
    executionId: `${prefix}-exec-terminate-${String(index)}`,
    idempotencyKey: `${prefix}-exec-terminate-key-${String(index)}`,
  });
  const replacement = await engine.claims.confirmReplacement({
    claimId,
    expectedVersion: 8,
    lineId: "replacement",
    quantity: "1",
    occurredAt: "2026-02-11T10:00:00.000Z",
    recordedAt: "2026-02-11T10:05:00.000Z",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: `${prefix}-rd-${String(index)}`,
    },
    successorSubject: {
      kind: "quantity",
      sellableId: "sellable-2",
      quantity: "1",
      physicalReferences: [],
    },
    successorGrantId: `${prefix}-succ-${String(index)}`,
    executionId: `${prefix}-exec-replacement-${String(index)}`,
    transferId: `${prefix}-transfer-${String(index)}`,
    actorId: "bench-exec",
    idempotencyKey: `${prefix}-replace-key-${String(index)}`,
  });
  if (replacement.claim.status !== "resolved" || replacement.sourceBalance.available !== "3") {
    throw new Error(`mixed flow invariant failed for ${claimId}`);
  }
  return { commands: 9, executions: 3, transfers: 1 };
}

async function repairPartialFlow(engine, prefix, index) {
  const grantId = `${prefix}-grant-${String(index)}`;
  const claimId = `${prefix}-claim-${String(index)}`;
  await engine.claims.openClaim({
    id: claimId,
    grantId,
    counterpartyId: "party-1",
    quantity: "2",
    description: "bench partial repair claim",
    actorId: "bench-open",
    openedAt: "2026-02-05T10:00:00.000Z",
    idempotencyKey: `${prefix}-open-${String(index)}`,
  });
  await engine.claims.startClaimReview({
    claimId,
    expectedVersion: 1,
    actorId: "bench-review",
    at: "2026-02-06T09:00:00.000Z",
    idempotencyKey: `${prefix}-review-${String(index)}`,
  });
  await engine.claims.reviseResolution({
    claimId,
    expectedVersion: 2,
    actorId: "bench-resolution",
    reason: "bench repair 2",
    lines: [line("1", "repair", "2")],
    recordedAt: "2026-02-07T10:00:00.000Z",
    idempotencyKey: `${prefix}-res-${String(index)}`,
  });
  await engine.claims.approveClaim({
    claimId,
    expectedVersion: 3,
    actorId: "bench-approve",
    at: "2026-02-07T11:00:00.000Z",
    idempotencyKey: `${prefix}-approve-${String(index)}`,
  });
  await engine.claims.startExecution({
    claimId,
    expectedVersion: 4,
    actorId: "bench-start",
    reason: "bench execution start",
    at: "2026-02-08T10:00:00.000Z",
    idempotencyKey: `${prefix}-start-${String(index)}`,
  });
  const partial = await engine.claims.confirmExecution({
    claimId,
    expectedVersion: 5,
    lineId: "1",
    quantity: "1",
    occurredAt: "2026-02-09T10:00:00.000Z",
    recordedAt: "2026-02-09T10:05:00.000Z",
    reference: {
      source: "workorder",
      resourceType: "work-order",
      resourceId: `${prefix}-wo-${String(index)}`,
    },
    actorId: "bench-exec",
    executionId: `${prefix}-exec-partial-${String(index)}`,
    idempotencyKey: `${prefix}-exec-partial-key-${String(index)}`,
  });
  if (partial.status !== "inExecution") {
    throw new Error(`repair partial invariant failed for ${claimId}`);
  }
  const resolved = await engine.claims.confirmExecution({
    claimId,
    expectedVersion: 6,
    lineId: "1",
    quantity: "1",
    occurredAt: "2026-02-10T10:00:00.000Z",
    recordedAt: "2026-02-10T10:05:00.000Z",
    reference: {
      source: "workorder",
      resourceType: "work-order",
      resourceId: `${prefix}-wo-${String(index)}`,
    },
    actorId: "bench-exec",
    executionId: `${prefix}-exec-final-${String(index)}`,
    idempotencyKey: `${prefix}-exec-final-key-${String(index)}`,
  });
  if (resolved.status !== "resolved") {
    throw new Error(`repair final invariant failed for ${claimId}`);
  }
  return { commands: 7, executions: 2, transfers: 0 };
}

async function replacementChainFlow(engine, prefix, index) {
  const sourceGrantId = `${prefix}-grant-${String(index)}`;
  const successorGrantId = `${prefix}-succ1-${String(index)}`;
  const secondSuccessorGrantId = `${prefix}-succ2-${String(index)}`;
  const firstClaimId = `${prefix}-claim1-${String(index)}`;
  await engine.claims.openClaim({
    id: firstClaimId,
    grantId: sourceGrantId,
    counterpartyId: "party-1",
    quantity: "1",
    description: "bench replacement claim 1",
    actorId: "bench-open",
    openedAt: "2026-02-05T10:00:00.000Z",
    idempotencyKey: `${prefix}-open1-${String(index)}`,
  });
  await engine.claims.startClaimReview({
    claimId: firstClaimId,
    expectedVersion: 1,
    actorId: "bench-review",
    at: "2026-02-06T09:00:00.000Z",
    idempotencyKey: `${prefix}-review1-${String(index)}`,
  });
  await engine.claims.reviseResolution({
    claimId: firstClaimId,
    expectedVersion: 2,
    actorId: "bench-resolution",
    reason: "bench replacement 1",
    lines: [line("1", "replacement", "1")],
    recordedAt: "2026-02-07T10:00:00.000Z",
    idempotencyKey: `${prefix}-res1-${String(index)}`,
  });
  await engine.claims.approveClaim({
    claimId: firstClaimId,
    expectedVersion: 3,
    actorId: "bench-approve",
    at: "2026-02-07T11:00:00.000Z",
    idempotencyKey: `${prefix}-approve1-${String(index)}`,
  });
  const first = await engine.claims.confirmReplacement({
    claimId: firstClaimId,
    expectedVersion: 4,
    lineId: "1",
    quantity: "1",
    occurredAt: "2026-02-10T10:00:00.000Z",
    recordedAt: "2026-02-10T10:05:00.000Z",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: `${prefix}-rd1-${String(index)}`,
    },
    successorSubject: {
      kind: "quantity",
      sellableId: "sellable-2",
      quantity: "1",
      physicalReferences: [],
    },
    successorGrantId,
    executionId: `${prefix}-exec1-${String(index)}`,
    transferId: `${prefix}-transfer1-${String(index)}`,
    actorId: "bench-exec",
    idempotencyKey: `${prefix}-replace1-key-${String(index)}`,
  });
  if (first.claim.status !== "resolved") {
    throw new Error(`replacement chain first claim failed for ${firstClaimId}`);
  }
  const secondClaimId = `${prefix}-claim2-${String(index)}`;
  await engine.claims.openClaim({
    id: secondClaimId,
    grantId: successorGrantId,
    counterpartyId: "party-1",
    quantity: "1",
    description: "bench replacement claim 2",
    actorId: "bench-open",
    openedAt: "2026-02-12T10:00:00.000Z",
    idempotencyKey: `${prefix}-open2-${String(index)}`,
  });
  await engine.claims.startClaimReview({
    claimId: secondClaimId,
    expectedVersion: 1,
    actorId: "bench-review",
    at: "2026-02-13T09:00:00.000Z",
    idempotencyKey: `${prefix}-review2-${String(index)}`,
  });
  await engine.claims.reviseResolution({
    claimId: secondClaimId,
    expectedVersion: 2,
    actorId: "bench-resolution",
    reason: "bench replacement 2",
    lines: [line("1", "replacement", "1")],
    recordedAt: "2026-02-13T10:00:00.000Z",
    idempotencyKey: `${prefix}-res2-${String(index)}`,
  });
  await engine.claims.approveClaim({
    claimId: secondClaimId,
    expectedVersion: 3,
    actorId: "bench-approve",
    at: "2026-02-13T11:00:00.000Z",
    idempotencyKey: `${prefix}-approve2-${String(index)}`,
  });
  const second = await engine.claims.confirmReplacement({
    claimId: secondClaimId,
    expectedVersion: 4,
    lineId: "1",
    quantity: "1",
    occurredAt: "2026-02-15T10:00:00.000Z",
    recordedAt: "2026-02-15T10:05:00.000Z",
    reference: {
      source: "host",
      resourceType: "replacement-delivery",
      resourceId: `${prefix}-rd2-${String(index)}`,
    },
    successorSubject: {
      kind: "quantity",
      sellableId: "sellable-3",
      quantity: "1",
      physicalReferences: [],
    },
    successorGrantId: secondSuccessorGrantId,
    executionId: `${prefix}-exec2-${String(index)}`,
    transferId: `${prefix}-transfer2-${String(index)}`,
    actorId: "bench-exec",
    idempotencyKey: `${prefix}-replace2-key-${String(index)}`,
  });
  if (
    second.claim.status !== "resolved" ||
    second.successorGrant.replacementProvenance?.previousGrantId !== successorGrantId
  ) {
    throw new Error(`replacement chain second claim failed for ${secondClaimId}`);
  }
  return { commands: 10, executions: 2, transfers: 2 };
}

const CASES = [
  {
    name: "mixed-5-unit",
    flow: mixedFlow,
    seed: { quantity: "5", endsAt: "2026-05-01T00:00:00.000Z" },
    expected: (iterations) => ({
      grants: iterations * 2,
      claims: iterations,
      executions: iterations * 3,
      transfers: iterations,
      activeReservations: 0,
      resolved: iterations,
      topics: {
        "warranty.claim-opened": iterations,
        "warranty.claim-approved": iterations,
        "warranty.resolution-revised": iterations * 2,
        "warranty.execution-confirmed": iterations * 3,
        "warranty.coverage-terminated": iterations,
        "warranty.claim-resolved": iterations,
        "warranty.grant-registered": iterations,
        "warranty.coverage-transferred": iterations,
      },
    }),
  },
  {
    name: "repair-partial",
    flow: repairPartialFlow,
    seed: { quantity: "2", endsAt: "2026-05-01T00:00:00.000Z" },
    expected: (iterations) => ({
      grants: iterations,
      claims: iterations,
      executions: iterations * 2,
      transfers: 0,
      activeReservations: 0,
      resolved: iterations,
      topics: {
        "warranty.claim-opened": iterations,
        "warranty.claim-approved": iterations,
        "warranty.resolution-revised": iterations,
        "warranty.execution-confirmed": iterations * 2,
        "warranty.claim-resolved": iterations,
      },
    }),
  },
  {
    name: "replacement-chain",
    flow: replacementChainFlow,
    seed: { quantity: "1", endsAt: "2026-05-01T00:00:00.000Z" },
    expected: (iterations) => ({
      grants: iterations * 3,
      claims: iterations * 2,
      executions: iterations * 2,
      transfers: iterations * 2,
      activeReservations: 0,
      resolved: iterations * 2,
      topics: {
        "warranty.claim-opened": iterations * 2,
        "warranty.claim-approved": iterations * 2,
        "warranty.resolution-revised": iterations * 2,
        "warranty.execution-confirmed": iterations * 2,
        "warranty.claim-resolved": iterations * 2,
        "warranty.grant-registered": iterations * 2,
        "warranty.coverage-transferred": iterations * 2,
      },
    }),
  },
];

function engineFor(pool, companyId, prefix) {
  const scope = scopeFor(companyId);
  const store = new PostgresWarrantyPolicyStore(pool, scope);
  return createWarrantyEngine({
    store,
    clock: FIXED_CLOCK,
    idGenerator: createIds(prefix),
  });
}

async function readCounts(pool, companyId) {
  return withCompanyTx(pool, companyId, async (client) => {
    const counts = await client.query(
      `select
         (select count(*)::int from warranty.grants) as grants,
         (select count(*)::int from warranty.claims) as claims,
         (select count(*)::int from warranty.claim_executions) as executions,
         (select count(*)::int from warranty.claim_coverage_transfers) as transfers,
         (select count(*)::int from warranty.grant_coverage_reservations
           where status = 'active') as active_reservations,
         (select count(*)::int from warranty.claims where status = 'resolved') as resolved`,
    );
    const topics = await client.query(
      `select topic, count(*)::int as count
         from warranty.outbox_message
        group by topic`,
    );
    return {
      row: counts.rows[0],
      topics: Object.fromEntries(topics.rows.map((row) => [row.topic, row.count])),
    };
  });
}

async function sanityCheck(pool, companyId, caseDef, iterations) {
  const failures = [];
  const expected = caseDef.expected(iterations);
  const actual = await readCounts(pool, companyId);
  const expectedCounts = {
    grants: expected.grants,
    claims: expected.claims,
    executions: expected.executions,
    transfers: expected.transfers,
    active_reservations: expected.activeReservations,
    resolved: expected.resolved,
  };
  for (const [key, value] of Object.entries(expectedCounts)) {
    if (actual.row[key] !== value) {
      failures.push(
        `claims/${caseDef.name}: ${key} ${String(actual.row[key])} != ${String(value)}`,
      );
    }
  }
  const expectedTopics = Object.fromEntries(
    Object.entries(expected.topics).filter(([, value]) => value > 0),
  );
  const actualTopics = Object.fromEntries(
    Object.entries(actual.topics).filter(([, value]) => value > 0),
  );
  const actualKeys = Object.keys(actualTopics).toSorted();
  const expectedKeys = Object.keys(expectedTopics).toSorted();
  const topicsMatch =
    actualKeys.length === expectedKeys.length &&
    actualKeys.every(
      (key, position) =>
        key === expectedKeys[position] && actualTopics[key] === expectedTopics[key],
    );
  if (!topicsMatch) {
    failures.push(
      `claims/${caseDef.name}: outbox topics ${JSON.stringify(actualTopics)} != ` +
        `${JSON.stringify(expectedTopics)}`,
    );
  }
  return failures;
}

function addCounters(count, value) {
  count("flows", 1);
  count("commands", value.commands);
  count("executions", value.executions);
  count("transfers", value.transfers);
}

export const pgClaimsExecutions = {
  name: "pg-claims-executions",
  needsDb: true,
  description:
    "Flujos end-to-end de reclamos, resoluciones, ejecuciones parciales y transferencias " +
    "(mixed 5-unit con repair/refund terminate/replacement/reject y revision tras ejecucion, " +
    "repair parcial y cadena de reemplazo) sobre PostgreSQL real con concurrencia y verificacion " +
    "de eventos/outbox.",
  async run({ options, runIndex, pool, monitor }) {
    const cases = [];
    const sanityFailures = [];
    const iterations = options.workloads.claims;
    for (const caseDef of CASES) {
      for (const workers of options.concurrencies) {
        const base = `claims-${caseDef.name}-r${String(runIndex + 1)}-w${String(workers)}`;
        const warmCount = warmupCount(options.warmups.claims, workers);
        let warmupTasks = [];
        if (warmCount > 0) {
          const warmPrefix = `${base}-warm`;
          const warmCompany = `bench-${warmPrefix}`;
          await seedFlowGrants(pool, warmCompany, warmPrefix, warmCount, caseDef.seed);
          const warmEngine = engineFor(pool, warmCompany, warmPrefix);
          warmupTasks = Array.from({ length: warmCount }, (_, index) => async () => {
            await caseDef.flow(warmEngine, warmPrefix, index);
          });
        }
        const prefix = `${base}-main`;
        const companyId = `bench-${prefix}`;
        await seedFlowGrants(pool, companyId, prefix, iterations, caseDef.seed);
        const engine = engineFor(pool, companyId, prefix);
        let next = 0;
        const worker = async ({ measure, count }) => {
          for (;;) {
            const current = next;
            next += 1;
            if (current >= iterations) return;
            const outcome = await measure(() => caseDef.flow(engine, prefix, current));
            if (outcome.ok) addCounters(count, outcome.value);
          }
        };
        const raw = await measureCase({
          name: `workers=${String(workers)}/${caseDef.name}`,
          params: {
            workers,
            flows: iterations,
            case: caseDef.name,
            mix: "open-review-revise-approve-execute-replace",
          },
          concurrency: workers,
          operations: iterations,
          monitor,
          worker,
          warmupTasks,
        });
        sanityFailures.push(...(await sanityCheck(pool, companyId, caseDef, iterations)));
        cases.push(raw);
      }
    }
    return { cases, sanityFailures };
  },
};
