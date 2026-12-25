import { WarrantyFactCommands } from "../../../packages/core/dist/index.js";
import { PostgresWarrantyPolicyStore } from "../../../packages/postgres/dist/index.js";

import {
  FIXED_CLOCK,
  billingFactSpec,
  createIds,
  verifySameConsumeResult,
} from "../support/fixtures.mjs";
import { measureCase } from "../support/case.mjs";
import { scopeFor, warmupCount, withCompanyTx } from "../support/pg-fixtures.mjs";

const CONFLICT_NAMES = ["IdempotencyKeyConflictError"];

function prepareContext(pool, scope, prefix) {
  const store = new PostgresWarrantyPolicyStore(pool, scope);
  const commands = new WarrantyFactCommands(store, {
    idGenerator: createIds(`${prefix}-id`),
    clock: FIXED_CLOCK,
  });
  return { store, commands };
}

function buildSpecs(companyId, prefix, count) {
  return Array.from({ length: count }, (_, index) => billingFactSpec({ companyId, prefix, index }));
}

function expectedCounts(specs) {
  const grants = specs.filter((spec) => spec.expectedOutcome === "grant").length;
  return { grants, returns: specs.length - grants, messages: specs.length };
}

async function readCounts(pool, companyId) {
  return withCompanyTx(pool, companyId, async (client) => {
    const { rows } = await client.query(
      `select
         (select count(*)::int from warranty.grants) as grants,
         (select count(*)::int from warranty.inbox_message where status = 'processed') as processed,
         (select count(*)::int from warranty.inbox_message where status = 'ignored') as ignored,
         (select count(*)::int from warranty.inbox_message) as inbox_total,
         (select count(*)::int from warranty.outbox_message
           where topic = 'warranty.grant-registered') as registered`,
    );
    return rows[0];
  });
}

function checkCounts(label, counts, expected, failures) {
  if (counts.grants !== expected.grants) {
    failures.push(`${label}: grants ${String(counts.grants)} != ${String(expected.grants)}`);
  }
  if (counts.processed !== expected.grants) {
    failures.push(
      `${label}: inbox processed ${String(counts.processed)} != ${String(expected.grants)}`,
    );
  }
  if (counts.ignored !== expected.returns) {
    failures.push(
      `${label}: inbox ignored ${String(counts.ignored)} != ${String(expected.returns)}`,
    );
  }
  if (counts.inbox_total !== expected.messages) {
    failures.push(
      `${label}: inbox total ${String(counts.inbox_total)} != ${String(expected.messages)}`,
    );
  }
  if (counts.registered !== expected.grants) {
    failures.push(
      `${label}: outbox registered ${String(counts.registered)} != ${String(expected.grants)}`,
    );
  }
}

function consumeAndReplayTask(commands, spec, label) {
  return async () => {
    const first = await commands.consumeBillingFact(spec.envelope);
    const replay = await commands.consumeBillingFact(spec.envelope);
    verifySameConsumeResult(first, replay, label);
    return first.outcome === "grant" ? "grant" : "noGrant";
  };
}

function conflictTask(commands, spec, label) {
  return async () => {
    await commands.consumeBillingFact(spec.conflictEnvelope);
    throw new Error(`${label}: expected conflicting replay did not fail`);
  };
}

export const pgInboxConsume = {
  name: "pg-inbox-consume",
  needsDb: true,
  description:
    "Consumo de hechos v1 de Billing (cantidad/unidad/recepcion/devolucion) con inbox atomico, " +
    "replay idempotente exacto y replay conflictivo esperado (IdempotencyKeyConflictError) en " +
    "PostgreSQL real, sin importar el motor Billing.",
  async run({ options, runIndex, pool, monitor }) {
    const cases = [];
    const sanityFailures = [];
    const iterations = options.workloads.inbox;
    for (const workers of options.concurrencies) {
      const base = `inbox-r${String(runIndex + 1)}-w${String(workers)}`;
      const warmCount = warmupCount(options.warmups.inbox, workers);
      const warmPrefix = `${base}-warm`;
      const warmScope = scopeFor(`bench-${warmPrefix}`);
      const warmCtx = prepareContext(pool, warmScope, warmPrefix);
      const warmSpecs = buildSpecs(warmScope.companyId, warmPrefix, warmCount);
      const warmConsumeTasks = warmSpecs.map((spec) =>
        consumeAndReplayTask(warmCtx.commands, spec, `${warmPrefix}/${String(spec.index)}`),
      );
      const warmConflictTasks = warmSpecs.map((spec) =>
        conflictTask(warmCtx.commands, spec, `${warmPrefix}/${String(spec.index)}`),
      );

      const prefix = `${base}-main`;
      const scope = scopeFor(`bench-${prefix}`);
      const ctx = prepareContext(pool, scope, prefix);
      const specs = buildSpecs(scope.companyId, prefix, iterations);
      const expected = expectedCounts(specs);

      let nextConsume = 0;
      const consumeWorker = async ({ measure, count }) => {
        for (;;) {
          const current = nextConsume;
          nextConsume += 1;
          if (current >= specs.length) return;
          const spec = specs[current];
          const outcome = await measure(() =>
            consumeAndReplayTask(ctx.commands, spec, `${prefix}/${String(spec.index)}`)(),
          );
          if (outcome.ok) {
            count("newMessages", 1);
            count("replays", 1);
            count(outcome.value, 1);
          }
        }
      };
      const rawConsume = await measureCase({
        name: `workers=${String(workers)}/consume-replay`,
        params: {
          workers,
          calls: iterations,
          mix: "quantity-delivery/unit-delivery/goods-receipt/customer-return",
        },
        concurrency: Math.min(workers, iterations),
        monitor,
        worker: consumeWorker,
        warmupTasks: warmConsumeTasks,
      });
      const afterConsume = await readCounts(pool, scope.companyId);
      checkCounts(`${base}/consume`, afterConsume, expected, sanityFailures);
      if (Number(rawConsume.counters.newMessages ?? 0) !== iterations) {
        sanityFailures.push(
          `${base}: new messages ${String(rawConsume.counters.newMessages ?? 0)} != ${String(iterations)}`,
        );
      }
      if (Number(rawConsume.counters.replays ?? 0) !== iterations) {
        sanityFailures.push(
          `${base}: replays ${String(rawConsume.counters.replays ?? 0)} != ${String(iterations)}`,
        );
      }
      cases.push(rawConsume);

      const conflictTasks = specs.map((spec) =>
        conflictTask(ctx.commands, spec, `${prefix}/${String(spec.index)}`),
      );
      const rawConflict = await measureCase({
        name: `workers=${String(workers)}/conflict-replay`,
        params: {
          workers,
          calls: iterations,
          expectedConflict: "IDEMPOTENCY_KEY_CONFLICT",
        },
        concurrency: Math.min(workers, iterations),
        conflictNames: CONFLICT_NAMES,
        monitor,
        tasks: conflictTasks,
        warmupTasks: warmConflictTasks,
      });
      if (rawConflict.conflicts !== iterations) {
        sanityFailures.push(
          `${base}: expected conflicts ${String(rawConflict.conflicts)} != ${String(iterations)}`,
        );
      }
      const afterConflict = await readCounts(pool, scope.companyId);
      checkCounts(`${base}/conflict`, afterConflict, expected, sanityFailures);
      cases.push(rawConflict);
    }
    return { cases, sanityFailures };
  },
};
