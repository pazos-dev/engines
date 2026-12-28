import { GrantCommands, GrantQueries } from "../../../packages/core/dist/internal.js";
import { PostgresWarrantyPolicyStore } from "../../../packages/postgres/dist/index.js";

import { FIXED_CLOCK, QUERY_AT_ISO, createIds } from "../support/fixtures.mjs";
import { measureCase } from "../support/case.mjs";
import {
  createPolicyWithSnapshots,
  scopeFor,
  warmupCount,
  withCompanyTx,
} from "../support/pg-fixtures.mjs";

async function prepareContext(pool, scope, prefix, startsOn) {
  const store = new PostgresWarrantyPolicyStore(pool, scope);
  const policyId = `${prefix}-policy-issued`;
  await createPolicyWithSnapshots(store, {
    id: policyId,
    direction: "issued",
    startsOn,
    trackingModes: ["quantity"],
  });
  const commands = new GrantCommands(store, {
    idGenerator: createIds(`${prefix}-gid`),
    clock: FIXED_CLOCK,
  });
  return { store, policyId, commands, queries: new GrantQueries(store) };
}

async function seedGrants(ctx, prefix, count, quantity) {
  return ctx.store.run(ctx.store.scope, async () => {
    const ids = [];
    for (let index = 0; index < count; index += 1) {
      const grant = await ctx.commands.registerGrant({
        id: `${prefix}-grant-${String(index)}`,
        direction: "issued",
        subject: { kind: "quantity", sellableId: "sellable-1", quantity },
        counterpartyId: "party-1",
        snapshot: {
          source: "policy",
          policyId: ctx.policyId,
          policyVersion: 1,
          tracking: "quantity",
        },
        sourceFact: {
          producer: "billing",
          factKind: "product-delivery",
          factId: `${prefix}-seed-${String(index)}`,
          sourceDocumentId: `${prefix}-seed-doc-${String(index)}`,
          sourceLineId: "l1",
        },
        recordedAt: "2026-06-01T00:00:00.000Z",
      });
      ids.push(grant.id);
    }
    return ids;
  });
}

async function runInvoiceFlow(ctx, prefix, grantId, index) {
  await ctx.commands.activateFromInvoiceFact({
    grantId,
    factId: `${prefix}-inv-a-${String(index)}`,
    sourceDocumentId: `${prefix}-doc-inv`,
    sourceLineId: "l1",
    occurredAt: "2026-06-01T00:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "4" },
    idempotencyKey: `${prefix}-slice-a-${String(index)}`,
    recordedAt: "2026-06-15T10:00:00.000Z",
  });
  const first = await ctx.queries.getCoverage({ grantId, at: QUERY_AT_ISO });
  if (
    first === null ||
    first.status !== "active" ||
    first.balance.pending !== "6" ||
    first.balance.available !== "4"
  ) {
    throw new Error(`invariant invoice slice 4 coverage mismatch for ${grantId}`);
  }
  await ctx.commands.activateFromInvoiceFact({
    grantId,
    factId: `${prefix}-inv-b-${String(index)}`,
    sourceDocumentId: `${prefix}-doc-inv`,
    sourceLineId: "l1",
    occurredAt: "2026-06-10T00:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "6" },
    idempotencyKey: `${prefix}-slice-b-${String(index)}`,
    recordedAt: "2026-06-15T10:00:00.000Z",
  });
  const second = await ctx.queries.getCoverage({ grantId, at: QUERY_AT_ISO });
  if (
    second === null ||
    second.status !== "active" ||
    second.balance.pending !== "0" ||
    second.balance.available !== "10"
  ) {
    throw new Error(`invariant invoice slices 4+6 coverage mismatch for ${grantId}`);
  }
  return { sliceActivations: 2, coverageReads: 2 };
}

async function runDeliveryFlow(ctx, prefix, grantId, index) {
  await ctx.commands.activateGrant({
    grantId,
    startsAt: "2026-06-05T00:00:00.000Z",
    idempotencyKey: `${prefix}-act-${String(index)}`,
    recordedAt: "2026-06-15T10:00:00.000Z",
  });
  const coverage = await ctx.queries.getCoverage({ grantId, at: QUERY_AT_ISO });
  if (
    coverage === null ||
    coverage.status !== "active" ||
    coverage.balance.pending !== "0" ||
    coverage.balance.available !== "3"
  ) {
    throw new Error(`invariant delivery activation coverage mismatch for ${grantId}`);
  }
  return { activations: 1, coverageReads: 1 };
}

function addCounts(count, value) {
  for (const [key, amount] of Object.entries(value)) {
    count(key, amount);
  }
}

async function sanityCheck(pool, companyId, kind, iterations) {
  const failures = [];
  const counts = await withCompanyTx(pool, companyId, async (client) => {
    const { rows } = await client.query(
      `select
         (select count(*)::int from warranty.grants) as grants,
         (select count(*)::int from warranty.outbox_message
           where topic = 'warranty.grant-registered') as registered,
         (select count(*)::int from warranty.outbox_message
           where topic = 'warranty.grant-activated') as activated,
         (select count(*)::int from warranty.grant_invoice_slices) as slices`,
    );
    return rows[0];
  });
  const expectedActivated = kind === "invoice" ? iterations * 2 : iterations;
  const expectedSlices = kind === "invoice" ? iterations * 2 : 0;
  if (counts.grants !== iterations) {
    failures.push(`${kind}: grants ${String(counts.grants)} != ${String(iterations)}`);
  }
  if (counts.registered !== iterations) {
    failures.push(`${kind}: registered ${String(counts.registered)} != ${String(iterations)}`);
  }
  if (counts.activated !== expectedActivated) {
    failures.push(`${kind}: activated ${String(counts.activated)} != ${String(expectedActivated)}`);
  }
  if (counts.slices !== expectedSlices) {
    failures.push(`${kind}: slices ${String(counts.slices)} != ${String(expectedSlices)}`);
  }
  return failures;
}

async function runFlowCase({ kind, options, runIndex, pool, monitor, sanityFailures }) {
  const cases = [];
  const iterations = options.workloads.activate;
  const startsOn = kind === "invoice" ? "invoice" : "delivery";
  const quantity = kind === "invoice" ? "10" : "3";
  const flow = kind === "invoice" ? runInvoiceFlow : runDeliveryFlow;
  for (const workers of options.concurrencies) {
    const base = `${kind}-r${String(runIndex + 1)}-w${String(workers)}`;
    const warmCount = warmupCount(options.warmups.activate, workers);
    let warmupTasks = [];
    if (warmCount > 0) {
      const warmPrefix = `${base}-warm`;
      const warmCtx = await prepareContext(
        pool,
        scopeFor(`bench-${warmPrefix}`),
        warmPrefix,
        startsOn,
      );
      const warmIds = await seedGrants(warmCtx, warmPrefix, warmCount, quantity);
      warmupTasks = warmIds.map((grantId, index) => async () => {
        await flow(warmCtx, warmPrefix, grantId, index);
      });
    }
    const prefix = `${base}-main`;
    const ctx = await prepareContext(pool, scopeFor(`bench-${prefix}`), prefix, startsOn);
    const grantIds = await seedGrants(ctx, prefix, iterations, quantity);
    let next = 0;
    const worker = async ({ measure, count }) => {
      for (;;) {
        const current = next;
        next += 1;
        if (current >= grantIds.length) return;
        const grantId = grantIds[current];
        const outcome = await measure(() => flow(ctx, prefix, grantId, current));
        if (outcome.ok) addCounts(count, outcome.value);
      }
    };
    const raw = await measureCase({
      name: `workers=${String(workers)}/${kind === "invoice" ? "invoice-slices" : "activate-delivery"}`,
      params: {
        workers,
        flows: iterations,
        trigger: kind === "invoice" ? "invoice-slices-4+6-of-10" : "delivery-activation",
      },
      concurrency: workers,
      operations: grantIds.length,
      monitor,
      worker,
      warmupTasks,
    });
    sanityFailures.push(...(await sanityCheck(pool, ctx.store.scope.companyId, kind, iterations)));
    cases.push(raw);
  }
  return cases;
}

export const pgActivateGrants = {
  name: "pg-activate-grants",
  needsDb: true,
  description:
    "Activacion de grants con slices parciales de factura 4+6 sobre 10 (pending/available y eventos " +
    "warranty.grant-activated) y activacion delivery con lectura de cobertura, en PostgreSQL real.",
  async run({ options, runIndex, pool, monitor }) {
    const sanityFailures = [];
    const cases = [];
    cases.push(
      ...(await runFlowCase({
        kind: "invoice",
        options,
        runIndex,
        pool,
        monitor,
        sanityFailures,
      })),
    );
    cases.push(
      ...(await runFlowCase({
        kind: "delivery",
        options,
        runIndex,
        pool,
        monitor,
        sanityFailures,
      })),
    );
    return { cases, sanityFailures };
  },
};
