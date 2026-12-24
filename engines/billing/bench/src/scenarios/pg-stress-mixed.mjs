import { scopeFor } from "../support/pg-fixtures.mjs";
import { measureCase } from "../support/case.mjs";
import { stressStageSanity } from "../support/stress-sanity.mjs";
import {
  buildStressWorker,
  createStressState,
  registerStressSeries,
  STRESS_WARMUP_SECONDS,
} from "../support/stress-workload.mjs";

export const pgStressMixed = {
  name: "pg-stress-mixed",
  needsDb: true,
  description:
    "Carga mixta concurrente por duracion sobre PostgreSQL real: flujo de orden (venta confirmada, " +
    "borrador y emision atomica sobre serie interna compartida), consultas CQRS keyset, claim+ack " +
    "de outbox generado y replay idempotente de clave compartida; cada operacion es una solicitud.",
  async run({ options, runIndex, db, monitor }) {
    const cases = [];
    const sanityFailures = [];
    const warmupSeconds = Math.min(STRESS_WARMUP_SECONDS, options.stressSeconds);
    for (const workers of options.workers) {
      const base = `stress-r${String(runIndex + 1)}-w${String(workers)}`;
      const warmPrefix = `${base}-warm`;
      const warmScope = scopeFor(`bench-${warmPrefix}`);
      const warmSeriesId = `${warmPrefix}-series`;
      await registerStressSeries(db, warmScope, warmSeriesId);
      const warmupWorker = buildStressWorker({
        db,
        scope: warmScope,
        prefix: warmPrefix,
        seriesId: warmSeriesId,
        state: createStressState(warmPrefix),
        seconds: warmupSeconds,
        batchSize: options.outboxBatch,
        queryLimit: options.queryLimit,
      });
      const scope = scopeFor(`bench-${base}`);
      const seriesId = `${base}-series`;
      await registerStressSeries(db, scope, seriesId);
      const worker = buildStressWorker({
        db,
        scope,
        prefix: base,
        seriesId,
        state: createStressState(base),
        seconds: options.stressSeconds,
        batchSize: options.outboxBatch,
        queryLimit: options.queryLimit,
      });
      const raw = await measureCase({
        name: `workers=${String(workers)}`,
        params: {
          workers,
          seconds: options.stressSeconds,
          warmupSeconds,
          series: "internal",
          batchSize: options.outboxBatch,
          queryLimit: options.queryLimit,
        },
        concurrency: workers,
        monitor,
        worker,
        warmupWorker,
      });
      const failures = await stressStageSanity(db, scope, {
        base,
        seriesId,
        raw,
        queryLimit: options.queryLimit,
      });
      sanityFailures.push(...failures);
      cases.push(raw);
    }
    return { cases, sanityFailures };
  },
};
