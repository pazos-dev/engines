import { GrantCommands } from "../../../packages/core/dist/internal.js";
import { PostgresWarrantyPolicyStore } from "../../../packages/postgres/dist/index.js";

import { createPrng } from "../prng.mjs";
import { FIXED_CLOCK, createIds } from "../support/fixtures.mjs";
import { measureCase } from "../support/case.mjs";
import {
  createPolicyWithSnapshots,
  scopeFor,
  warmupCount,
  withCompanyTx,
} from "../support/pg-fixtures.mjs";

const CONSUMER = "bench-outbox-consumer";

function buildGrantSpecs(count, seed) {
  const prng = createPrng(seed);
  return Array.from({ length: count }, (_, index) => ({
    index,
    kind: index % 5 === 0 ? "unit" : "quantity",
    quantity: prng.int(0, 3) === 0 ? `${String(prng.int(1, 9))}.50` : String(prng.int(1, 20)),
  }));
}

async function seedGrantEvents(store, prefix, specs) {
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
  await store.run(store.scope, async () => {
    for (const spec of specs) {
      const subject =
        spec.kind === "unit"
          ? {
              kind: "unit",
              sellableId: "sellable-1",
              unitId: `${prefix}-unit-${String(spec.index)}`,
              physicalReferences: [],
            }
          : { kind: "quantity", sellableId: "sellable-1", quantity: spec.quantity };
      const grant = await commands.registerGrant({
        id: `${prefix}-grant-${String(spec.index)}`,
        direction: "issued",
        subject,
        counterpartyId: "party-1",
        snapshot: {
          source: "policy",
          policyId,
          policyVersion: 1,
          tracking: spec.kind,
        },
        sourceFact: {
          producer: "billing",
          factKind: "product-delivery",
          factId: `${prefix}-delivery-${String(spec.index)}`,
          sourceDocumentId: `${prefix}-doc-${String(spec.index)}`,
          sourceLineId: "l1",
        },
        recordedAt: "2026-06-01T00:00:00.000Z",
      });
      await commands.activateGrant({
        grantId: grant.id,
        startsAt: "2026-06-05T00:00:00.000Z",
        idempotencyKey: `${prefix}-act-${String(spec.index)}`,
        recordedAt: "2026-06-10T00:00:00.000Z",
      });
    }
  });
}

async function addDeliveries(pool, companyId) {
  await withCompanyTx(pool, companyId, async (client) => {
    await client.query(
      `insert into warranty.outbox_delivery (company_id, producer, message_id, consumer)
       select company_id, producer, id, $2
         from warranty.outbox_message
        where company_id = $1`,
      [companyId, CONSUMER],
    );
  });
}

async function prepareCase(pool, prefix, specs) {
  const scope = scopeFor(`bench-${prefix}`);
  const store = new PostgresWarrantyPolicyStore(pool, scope);
  await seedGrantEvents(store, prefix, specs);
  await addDeliveries(pool, scope.companyId);
  return { store, scope };
}

function addCounts(count, counters) {
  for (const [key, amount] of Object.entries(counters)) {
    if (amount > 0) count(key, amount);
  }
}

function buildWorker({ store, scope, prefix, batchSize, requeue }) {
  const requeued = new Set();
  return async ({ measure, count }, workerIndex) => {
    for (;;) {
      const outcome = await measure(() =>
        store.run(scope, async () => {
          const claimed = await store.outbox.claim({
            consumer: CONSUMER,
            worker: `${prefix}-w${String(workerIndex)}`,
            limit: batchSize,
            leaseMs: 30000,
            maxAttempts: 5,
          });
          const counters = { done: 0, renewed: 0, failed: 0, requeued: 0 };
          for (const delivery of claimed) {
            if (!delivery.topic.startsWith("warranty.grant-")) {
              throw new Error(`outbox: unexpected topic ${delivery.topic}`);
            }
            const renewed = await store.outbox.renewLease({
              messageId: delivery.messageId,
              consumer: delivery.consumer,
              claimId: delivery.claimId,
              leaseMs: 30000,
            });
            if (!(renewed instanceof Date)) {
              throw new Error(`outbox: renewLease lost claim for ${delivery.messageId}`);
            }
            counters.renewed += 1;
            if (requeue && !requeued.has(delivery.messageId)) {
              requeued.add(delivery.messageId);
              const failure = await store.outbox.markFailed({
                messageId: delivery.messageId,
                consumer: delivery.consumer,
                claimId: delivery.claimId,
                error: "bench requeue",
                maxAttempts: 1,
                baseDelayMs: 0,
                maxDelayMs: 0,
              });
              if (failure === null || failure.status !== "failed") {
                throw new Error(`outbox: markFailed did not fail ${delivery.messageId}`);
              }
              const requeuedRows = await store.outbox.requeue({
                messageId: delivery.messageId,
                consumer: delivery.consumer,
              });
              if (requeuedRows !== 1) {
                throw new Error(
                  `outbox: requeue expected 1 row for ${delivery.messageId}, got ${String(requeuedRows)}`,
                );
              }
              counters.failed += 1;
              counters.requeued += 1;
              continue;
            }
            const done = await store.outbox.markDone({
              messageId: delivery.messageId,
              consumer: delivery.consumer,
              claimId: delivery.claimId,
            });
            if (!done) {
              throw new Error(`outbox: markDone lost claim for ${delivery.messageId}`);
            }
            counters.done += 1;
          }
          return { claimed: claimed.length, counters };
        }),
      );
      if (!outcome.ok) return;
      count("batches", 1);
      count("claimed", outcome.value.claimed);
      addCounts(count, outcome.value.counters);
      if (outcome.value.claimed === 0) {
        count("empty", 1);
        return;
      }
    }
  };
}

async function sanityCheck(pool, companyId, grants, counters, kind) {
  const failures = [];
  const counts = await withCompanyTx(pool, companyId, async (client) => {
    const { rows } = await client.query(
      `select
         (select count(*)::int from warranty.outbox_message) as messages,
         (select count(*)::int from warranty.outbox_message where status = 'done') as done_messages,
         (select count(*)::int from warranty.outbox_message
           where topic = 'warranty.grant-registered') as registered,
         (select count(*)::int from warranty.outbox_message
           where topic = 'warranty.grant-activated') as activated,
         (select count(*)::int from warranty.outbox_delivery where consumer = $1) as deliveries,
         (select count(*)::int from warranty.outbox_delivery
           where consumer = $1 and status = 'done') as done_deliveries`,
      [CONSUMER],
    );
    return rows[0];
  });
  const messages = grants * 2;
  if (counts.messages !== messages || counts.done_messages !== messages) {
    failures.push(
      `${kind}: messages/done ${String(counts.messages)}/${String(counts.done_messages)} != ` +
        `${String(messages)}`,
    );
  }
  if (counts.registered !== grants || counts.activated !== grants) {
    failures.push(
      `${kind}: topics registered/activated ${String(counts.registered)}/` +
        `${String(counts.activated)} != ${String(grants)}`,
    );
  }
  if (counts.deliveries !== messages || counts.done_deliveries !== messages) {
    failures.push(
      `${kind}: deliveries/done ${String(counts.deliveries)}/${String(counts.done_deliveries)} ` +
        `!= ${String(messages)}`,
    );
  }
  const expected = {
    claimed: kind === "requeue" ? messages * 2 : messages,
    done: messages,
    renewed: kind === "requeue" ? messages * 2 : messages,
    failed: kind === "requeue" ? messages : 0,
    requeued: kind === "requeue" ? messages : 0,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (Number(counters[key] ?? 0) !== value) {
      failures.push(`${kind}: ${key} ${String(counters[key] ?? 0)} != ${String(value)}`);
    }
  }
  return failures;
}

export const pgOutboxProtocol = {
  name: "pg-outbox-protocol",
  needsDb: true,
  description:
    "Protocolo outbox sobre eventos de grants (warranty.grant-registered y grant-activated): claim " +
    "concurrente, renewLease, markDone y camino markFailed+requeue+re-claim+markDone en PostgreSQL real.",
  async run({ options, runIndex, pool, monitor }) {
    const cases = [];
    const sanityFailures = [];
    const configuredGrants = options.workloads.outboxGrants;
    for (const kind of ["done", "requeue"]) {
      const grants =
        kind === "requeue" ? Math.max(1, Math.floor(configuredGrants / 2)) : configuredGrants;
      for (const workers of options.concurrencies) {
        const base = `outbox-${kind}-r${String(runIndex + 1)}-w${String(workers)}`;
        const warmCount = warmupCount(options.warmups.outbox, workers);
        const warmMessages = warmCount * 2;
        let warmupWorker = null;
        if (warmCount > 0) {
          const warmPrefix = `${base}-warm`;
          const warmSpecs = buildGrantSpecs(warmCount, options.seed);
          const warm = await prepareCase(pool, warmPrefix, warmSpecs);
          warmupWorker = buildWorker({
            store: warm.store,
            scope: warm.scope,
            prefix: warmPrefix,
            batchSize: options.outboxBatch,
            requeue: kind === "requeue",
          });
        }
        const prefix = `${base}-main`;
        const specs = buildGrantSpecs(grants, options.seed);
        const prepared = await prepareCase(pool, prefix, specs);
        const worker = buildWorker({
          store: prepared.store,
          scope: prepared.scope,
          prefix,
          batchSize: options.outboxBatch,
          requeue: kind === "requeue",
        });
        const messages = grants * 2;
        const messagePasses = kind === "requeue" ? messages * 2 : messages;
        const raw = await measureCase({
          name: `workers=${String(workers)}/${kind === "done" ? "claim-renew-done" : "claim-fail-requeue-done"}`,
          params: {
            workers,
            grants,
            messages,
            messagePasses,
            batchSize: options.outboxBatch,
            protocol:
              kind === "done"
                ? "claim/renewLease/markDone"
                : "claim/renewLease/markFailed/requeue/claim/markDone",
          },
          concurrency: workers,
          operations: messagePasses,
          monitor,
          worker,
          warmupWorker,
          warmupOperations: kind === "requeue" ? warmMessages * 2 : warmMessages,
        });
        sanityFailures.push(
          ...(await sanityCheck(pool, prepared.scope.companyId, grants, raw.counters, kind)),
        );
        cases.push(raw);
      }
    }
    return { cases, sanityFailures };
  },
};
