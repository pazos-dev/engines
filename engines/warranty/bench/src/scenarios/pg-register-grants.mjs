import { GrantCommands } from "../../../packages/core/dist/internal.js";
import { PostgresWarrantyPolicyStore } from "../../../packages/postgres/dist/index.js";

import { createPrng } from "../prng.mjs";
import { measureCase } from "../support/case.mjs";
import { BENCH_ACTOR_ID, FIXED_CLOCK, FIXED_NOW_ISO, createIds } from "../support/fixtures.mjs";
import {
  createPolicyWithSnapshots,
  scopeFor,
  warmupCount,
  withCompanyTx,
} from "../support/pg-fixtures.mjs";

const OPS = ["billingQuantity", "billingUnit", "manual", "import"];

function buildSpecs(count, seed) {
  const prng = createPrng(seed);
  return Array.from({ length: count }, (_, index) => ({
    index,
    op: OPS[index % OPS.length],
    quantity: prng.int(0, 3) === 0 ? `${String(prng.int(1, 9))}.50` : String(prng.int(1, 20)),
  }));
}

async function prepareContext(pool, scope, prefix) {
  const store = new PostgresWarrantyPolicyStore(pool, scope);
  const policyId = `${prefix}-policy-issued`;
  await createPolicyWithSnapshots(store, {
    id: policyId,
    direction: "issued",
    startsOn: "delivery",
    trackingModes: ["quantity", "unit"],
  });
  const commands = new GrantCommands(store, {
    idGenerator: createIds(`${prefix}-gid`),
    clock: FIXED_CLOCK,
  });
  return { store, policyId, commands };
}

async function executeSpec(ctx, prefix, spec) {
  const base = {
    direction: "issued",
    subject: { kind: "quantity", sellableId: "sellable-1", quantity: spec.quantity },
    counterpartyId: "party-1",
    recordedAt: FIXED_NOW_ISO,
  };
  if (spec.op === "billingQuantity") {
    await ctx.commands.registerGrant({
      ...base,
      snapshot: {
        source: "policy",
        policyId: ctx.policyId,
        policyVersion: 1,
        tracking: "quantity",
      },
      sourceFact: {
        producer: "billing",
        factKind: "product-delivery",
        factId: `${prefix}-billq-${String(spec.index)}`,
        sourceDocumentId: `${prefix}-qdoc-${String(spec.index)}`,
        sourceLineId: "l1",
      },
    });
    return "billingQuantity";
  }
  if (spec.op === "billingUnit") {
    await ctx.commands.registerGrant({
      ...base,
      subject: {
        kind: "unit",
        sellableId: "sellable-1",
        unitId: `${prefix}-unit-${String(spec.index)}`,
        physicalReferences: [],
      },
      snapshot: { source: "policy", policyId: ctx.policyId, policyVersion: 1, tracking: "unit" },
      sourceFact: {
        producer: "billing",
        factKind: "product-delivery",
        factId: `${prefix}-billu-${String(spec.index)}`,
        sourceDocumentId: `${prefix}-udoc-${String(spec.index)}`,
        sourceLineId: "l1",
      },
    });
    return "billingUnit";
  }
  if (spec.op === "manual") {
    await ctx.commands.registerManualGrant({
      ...base,
      snapshot: {
        source: "policy",
        policyId: ctx.policyId,
        policyVersion: 1,
        tracking: "quantity",
      },
      actorId: BENCH_ACTOR_ID,
      reason: "bench manual grant",
      idempotencyKey: `${prefix}-manual-${String(spec.index)}`,
    });
    return "manual";
  }
  await ctx.commands.importGrant({
    ...base,
    snapshot: { source: "policy", policyId: ctx.policyId, policyVersion: 1, tracking: "quantity" },
    sourceFact: {
      producer: "host-import",
      factKind: "historical-order",
      factId: `${prefix}-import-${String(spec.index)}`,
      sourceDocumentId: `${prefix}-impdoc-${String(spec.index)}`,
      sourceLineId: "l1",
    },
    actorId: BENCH_ACTOR_ID,
    reason: "bench import grant",
    occurredAt: "2025-01-01T00:00:00.000Z",
    startsAt: "2025-01-01T00:00:00.000Z",
    historicalState: "expired",
    historicalFactVerified: true,
  });
  return "import";
}

async function sanityCheck(pool, companyId, iterations, specs) {
  const failures = [];
  const counts = await withCompanyTx(pool, companyId, async (client) => {
    const { rows } = await client.query(
      `select
         (select count(*)::int from warranty.grants) as grants,
         (select count(*)::int from warranty.grants where origin = 'billing') as billing,
         (select count(*)::int from warranty.grants where origin = 'manual') as manual_count,
         (select count(*)::int from warranty.grants where origin = 'import') as imports,
         (select count(*)::int from warranty.outbox_message
           where topic = 'warranty.grant-registered') as registered,
         (select count(*)::int from warranty.outbox_message) as outbox_total`,
    );
    return rows[0];
  });
  const expected = { billing: 0, manual: 0, imports: 0 };
  for (const spec of specs) {
    if (spec.op.startsWith("billing")) expected.billing += 1;
    else if (spec.op === "manual") expected.manual += 1;
    else expected.imports += 1;
  }
  if (counts.grants !== iterations) {
    failures.push(`register: grants ${String(counts.grants)} != ${String(iterations)}`);
  }
  if (counts.registered !== iterations || counts.outbox_total !== iterations) {
    failures.push(
      `register: outbox registered/total ${String(counts.registered)}/` +
        `${String(counts.outbox_total)} != ${String(iterations)}`,
    );
  }
  if (
    counts.billing !== expected.billing ||
    counts.manual_count !== expected.manual ||
    counts.imports !== expected.imports
  ) {
    failures.push(
      `register: origins billing/manual/import ${String(counts.billing)}/` +
        `${String(counts.manual_count)}/${String(counts.imports)} != ` +
        `${String(expected.billing)}/${String(expected.manual)}/${String(expected.imports)}`,
    );
  }
  return failures;
}

export const pgRegisterGrants = {
  name: "pg-register-grants",
  needsDb: true,
  description:
    "Alta de grants con mezcla determinista de billing por cantidad/unidad, manual e import " +
    "sobre PostgreSQL real, verificando eventos outbox warranty.grant-registered por cada alta.",
  async run({ options, runIndex, pool, monitor }) {
    const cases = [];
    const sanityFailures = [];
    const iterations = options.workloads.register;
    for (const workers of options.concurrencies) {
      const base = `reg-r${String(runIndex + 1)}-w${String(workers)}`;
      const warmCount = warmupCount(options.warmups.register, workers);
      let warmupTasks = [];
      if (warmCount > 0) {
        const warmScope = scopeFor(`bench-${base}-warm`);
        const warmCtx = await prepareContext(pool, warmScope, `${base}-warm`);
        const warmSpecs = buildSpecs(warmCount, options.seed);
        warmupTasks = warmSpecs.map((spec) => async () => {
          await executeSpec(warmCtx, `${base}-warm`, spec);
        });
      }
      const scope = scopeFor(`bench-${base}`);
      const ctx = await prepareContext(pool, scope, base);
      const specs = buildSpecs(iterations, options.seed);
      let next = 0;
      const worker = async ({ measure, count }) => {
        for (;;) {
          const current = next;
          next += 1;
          if (current >= specs.length) return;
          const spec = specs[current];
          const outcome = await measure(() => executeSpec(ctx, base, spec));
          if (outcome.ok) count(outcome.value, 1);
        }
      };
      const raw = await measureCase({
        name: `workers=${String(workers)}`,
        params: {
          workers,
          calls: iterations,
          mix: "billing-quantity/billing-unit/manual/import",
        },
        concurrency: workers,
        operations: specs.length,
        monitor,
        worker,
        warmupTasks,
      });
      sanityFailures.push(...(await sanityCheck(pool, scope.companyId, iterations, specs)));
      cases.push(raw);
    }
    return { cases, sanityFailures };
  },
};
