import { measureCase } from "../support/case.mjs";
import { scopeFor } from "../support/pg-fixtures.mjs";

const KEY_SCOPE = "bench";
const OPERATION = "idempotency-replay";
const FINGERPRINT = "fp-fixed";

async function claimAndComplete(db, scope, key) {
  return db.unitOfWork.run(scope, async () => {
    const claim = await db.idempotency.claim({
      scope: KEY_SCOPE,
      operation: OPERATION,
      key,
      fingerprint: FINGERPRINT,
    });
    if (claim.status === "replayed") {
      return { outcome: "replayed", resultRef: claim.resultRef };
    }
    const completed = await db.idempotency.complete({
      scope: KEY_SCOPE,
      operation: OPERATION,
      key,
      claimId: claim.claimId,
      resultRef: "result-1",
      result: { ok: true },
    });
    if (!completed) {
      throw new Error("idempotency complete lost its claim");
    }
    return { outcome: "acquired", resultRef: "result-1" };
  });
}

export const pgIdempotencyReplay = {
  name: "pg-idempotency-replay",
  needsDb: true,
  description:
    "Replay y reclamo concurrente sobre la misma clave idempotente: una llamada adquiere y " +
    "completa, las demas esperan la fila y reciben el resultado guardado.",
  async run({ options, runIndex, db, monitor }) {
    const cases = [];
    const sanityFailures = [];
    const iterations = options.workloads.idempotency;
    for (const workers of options.workers) {
      const base = `idemp-r${String(runIndex + 1)}-w${String(workers)}`;
      const warmCount =
        options.workloads.idempotencyWarmup === 0
          ? 0
          : Math.max(options.workloads.idempotencyWarmup, workers);
      const scope = scopeFor(`bench-${base}`);
      const warmScope = scopeFor(`bench-${base}-warm`);
      const warmKey = `${base}-warm-key`;
      const warmupTasks = Array.from({ length: warmCount }, () => async () => {
        await claimAndComplete(db, warmScope, warmKey);
      });
      const key = `${base}-key`;
      let next = 0;
      const worker = async ({ measure, count }) => {
        for (;;) {
          const current = next;
          next += 1;
          if (current >= iterations) return;
          const outcome = await measure(() => claimAndComplete(db, scope, key));
          if (outcome.ok) count(outcome.value.outcome, 1);
        }
      };
      const raw = await measureCase({
        name: `workers=${String(workers)}`,
        params: { workers, calls: iterations },
        concurrency: Math.min(workers, iterations),
        monitor,
        worker,
        warmupTasks,
      });
      if (Number(raw.counters.acquired ?? 0) !== 1) {
        sanityFailures.push(`${base}: acquired ${String(raw.counters.acquired ?? 0)} != 1`);
      }
      if (Number(raw.counters.replayed ?? 0) !== iterations - 1) {
        sanityFailures.push(
          `${base}: replayed ${String(raw.counters.replayed ?? 0)} != ${String(iterations - 1)}`,
        );
      }
      cases.push(raw);
    }
    return { cases, sanityFailures };
  },
};
