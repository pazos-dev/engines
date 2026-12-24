import { runTasks, runWorkers, warmupSummary } from "../metrics.mjs";

function summarize(raw) {
  return warmupSummary(raw);
}

export async function measureCase({
  name,
  params = {},
  concurrency = 1,
  conflictNames = [],
  monitor = null,
  tasks = null,
  warmupTasks = null,
  worker = null,
  warmupWorker = null,
}) {
  let warmupRaw = null;
  if (Array.isArray(warmupTasks) && warmupTasks.length > 0) {
    warmupRaw = await runTasks({ concurrency, tasks: warmupTasks, conflictNames });
  } else if (typeof warmupWorker === "function") {
    warmupRaw = await runWorkers({ concurrency, worker: warmupWorker, conflictNames });
  }
  const warmup = summarize(warmupRaw);
  if (monitor !== null) monitor.start();
  let measured;
  try {
    if (Array.isArray(tasks)) {
      measured = await runTasks({ concurrency, tasks, conflictNames });
    } else if (typeof worker === "function") {
      measured = await runWorkers({ concurrency, worker, conflictNames });
    } else {
      throw new Error("measureCase requires tasks or worker");
    }
  } finally {
    if (monitor !== null) {
      measured = measured ?? {};
      measured.contention = await monitor.stop();
    }
  }
  return {
    name,
    params,
    warmup,
    contention: measured.contention ?? null,
    concurrency: measured.concurrency,
    samplesMs: measured.samplesMs,
    elapsedMs: measured.elapsedMs,
    errors: measured.errors,
    conflicts: measured.conflicts,
    firstError: measured.firstError,
    reasons: measured.reasons,
    counters: measured.counters,
  };
}
