import { measureCase } from "../support/case.mjs";
import { scopeFor } from "../support/pg-fixtures.mjs";

async function seedOutboxMessages(db, scope, prefix, count) {
  await db.unitOfWork.run(scope, async () => {
    for (let index = 0; index < count; index += 1) {
      const id = `${prefix}-msg-${String(index).padStart(5, "0")}`;
      await db.outbox.enqueue({
        id,
        topic: "bench.outbox",
        aggregateId: `${prefix}-agg-${String(index)}`,
        idempotencyKey: `${prefix}-key-${String(index)}`,
        payload: { payloadVersion: 1, seq: index },
      });
      await db.outbox.addDelivery({ messageId: id, consumer: "bench-consumer" });
    }
  });
}

function claimWorker(db, scope, prefix, batchSize) {
  return async ({ measure, count }, workerIndex) => {
    for (;;) {
      const outcome = await measure(() =>
        db.unitOfWork.run(scope, async () => {
          const claimed = await db.outbox.claim({
            consumer: "bench-consumer",
            worker: `${prefix}-w${String(workerIndex)}`,
            limit: batchSize,
            leaseMs: 30000,
            maxAttempts: 5,
          });
          for (const delivery of claimed) {
            await db.outbox.markDone({
              messageId: delivery.messageId,
              consumer: delivery.consumer,
              claimId: delivery.claimId,
            });
          }
          return claimed;
        }),
      );
      if (!outcome.ok) return;
      count("batches", 1);
      count("claimed", outcome.value.length);
      if (outcome.value.length === 0) {
        count("empty", 1);
        return;
      }
    }
  };
}

export const pgOutboxClaim = {
  name: "pg-outbox-claim",
  needsDb: true,
  description:
    "Reclamo concurrente de entregas outbox con FOR UPDATE SKIP LOCKED y acknowledge en el " +
    "mismo lote; trabajadores 1/4/16 compiten por el mismo consumidor.",
  async run({ options, runIndex, db, monitor }) {
    const cases = [];
    const sanityFailures = [];
    const messages = options.workloads.outbox;
    const batchSize = options.outboxBatch;
    for (const workers of options.workers) {
      const base = `outbox-r${String(runIndex + 1)}-w${String(workers)}`;
      const warmCount =
        options.workloads.outboxWarmup === 0
          ? 0
          : Math.max(options.workloads.outboxWarmup, workers);
      let warmupWorker = null;
      if (warmCount > 0) {
        const warmScope = scopeFor(`bench-${base}-warm`);
        await seedOutboxMessages(db, warmScope, `${base}-warm`, warmCount);
        warmupWorker = claimWorker(db, warmScope, `${base}-warm`, batchSize);
      }
      const scope = scopeFor(`bench-${base}`);
      await seedOutboxMessages(db, scope, base, messages);
      const raw = await measureCase({
        name: `workers=${String(workers)}`,
        params: { workers, messages, batchSize },
        concurrency: Math.min(workers, messages),
        monitor,
        worker: claimWorker(db, scope, base, batchSize),
        warmupWorker,
      });
      const check = await db.unitOfWork.run(scope, async () => {
        const { rows } = await db.session.query(
          `select
             (select count(*)::int from billing.outbox_delivery
               where consumer = 'bench-consumer' and status = 'done') as done,
             (select count(*)::int from billing.outbox_delivery) as total`,
        );
        return rows[0];
      });
      if (check.done !== messages || check.total !== messages) {
        sanityFailures.push(
          `${base}: done/total ${String(check.done)}/${String(check.total)} != ${String(messages)}`,
        );
      }
      if (Number(raw.counters.claimed ?? 0) !== messages) {
        sanityFailures.push(
          `${base}: claimed ${String(raw.counters.claimed ?? 0)} != ${String(messages)}`,
        );
      }
      cases.push(raw);
    }
    return { cases, sanityFailures };
  },
};
