const FIELDS = [
  "calls",
  "opsPerSecond",
  "p50",
  "p95",
  "p99",
  "errors",
  "conflicts",
  "errorRate",
  "conflictRate",
];

export function percentile(sorted, quantile) {
  if (sorted.length === 0) return 0;
  const rank = Math.max(1, Math.ceil(quantile * sorted.length));
  return sorted[Math.min(sorted.length, rank) - 1];
}

export function computeStats(samplesMs, elapsedMs) {
  const sorted = [...samplesMs].toSorted((left, right) => left - right);
  const calls = sorted.length;
  return {
    calls,
    opsPerSecond: elapsedMs > 0 ? calls / (elapsedMs / 1000) : 0,
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
  };
}

export function warmupSummary(raw) {
  if (raw === null || raw === undefined) {
    return { calls: 0, elapsedMs: 0, opsPerSecond: 0, errors: 0, conflicts: 0, firstError: null };
  }
  const stats = computeStats(raw.samplesMs, raw.elapsedMs);
  return {
    calls: stats.calls,
    elapsedMs: raw.elapsedMs,
    opsPerSecond: stats.opsPerSecond,
    errors: raw.errors,
    conflicts: raw.conflicts,
    firstError: raw.firstError,
  };
}

export async function runWorkers({ concurrency, worker, conflictNames = [], operations = null }) {
  const requested = Math.max(1, concurrency);
  const workerCount =
    operations === null || operations === undefined
      ? requested
      : Math.max(1, Math.min(requested, operations));
  const samplesMs = [];
  let errors = 0;
  let conflicts = 0;
  let firstError = null;
  let activeOperations = 0;
  let peakActiveOperations = 0;
  const reasons = {};
  const counters = {};
  const count = (name, amount = 1) => {
    counters[name] = (counters[name] ?? 0) + amount;
  };
  const classify = (error) => {
    const name =
      error !== null && typeof error === "object" && typeof error.name === "string"
        ? error.name
        : "Error";
    reasons[name] = (reasons[name] ?? 0) + 1;
    if (conflictNames.includes(name)) {
      conflicts += 1;
      return;
    }
    errors += 1;
    if (firstError === null) {
      const detail = error instanceof Error ? error.message : String(error);
      firstError = `${name}: ${detail}`;
    }
  };
  const measure = async (fn) => {
    activeOperations += 1;
    if (activeOperations > peakActiveOperations) peakActiveOperations = activeOperations;
    try {
      const started = process.hrtime.bigint();
      try {
        const value = await fn();
        samplesMs.push(Number(process.hrtime.bigint() - started) / 1e6);
        return { ok: true, value };
      } catch (error) {
        samplesMs.push(Number(process.hrtime.bigint() - started) / 1e6);
        classify(error);
        return { ok: false, error };
      }
    } finally {
      activeOperations -= 1;
    }
  };

  const started = process.hrtime.bigint();
  await Promise.all(
    Array.from({ length: workerCount }, (_, index) => worker({ measure, count }, index)),
  );
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  return {
    concurrency: workerCount,
    requestedConcurrency: requested,
    operations,
    workersStarted: workerCount,
    effectiveConcurrency: peakActiveOperations,
    samplesMs,
    elapsedMs,
    errors,
    conflicts,
    firstError,
    reasons,
    counters,
  };
}

export async function runTasks({ concurrency, tasks, conflictNames = [] }) {
  if (!Array.isArray(tasks) || tasks.length === 0) {
    return {
      concurrency: 0,
      requestedConcurrency: Math.max(1, concurrency),
      operations: 0,
      workersStarted: 0,
      effectiveConcurrency: 0,
      samplesMs: [],
      elapsedMs: 0,
      errors: 0,
      conflicts: 0,
      firstError: null,
      reasons: {},
      counters: {},
    };
  }
  let next = 0;
  return runWorkers({
    concurrency,
    operations: tasks.length,
    conflictNames,
    worker: async ({ measure }) => {
      for (;;) {
        const current = next;
        next += 1;
        if (current >= tasks.length) return;
        const task = tasks[current];
        await measure(task);
      }
    },
  });
}

function mergeContention(cases) {
  const entries = cases.map((entry) => entry.contention).filter((entry) => entry !== null);
  if (entries.length === 0) return null;
  return {
    samples: entries.reduce((sum, entry) => sum + entry.samples, 0),
    lockWaitSamples: entries.reduce((sum, entry) => sum + entry.lockWaitSamples, 0),
    maxWaitingSessions: Math.max(...entries.map((entry) => entry.maxWaitingSessions)),
    maxUngrantedLocks: Math.max(...entries.map((entry) => entry.maxUngrantedLocks)),
  };
}

function mergeCounters(cases) {
  const result = {};
  for (const entry of cases) {
    for (const [key, value] of Object.entries(entry.counters)) {
      result[key] = (result[key] ?? 0) + value;
    }
  }
  return result;
}

export function finalizeCase(raw) {
  const stats = computeStats(raw.samplesMs, raw.elapsedMs);
  return {
    name: raw.name,
    params: raw.params ?? {},
    concurrency: raw.concurrency,
    requestedConcurrency: raw.requestedConcurrency ?? raw.concurrency,
    operations: raw.operations ?? null,
    workersStarted: raw.workersStarted ?? raw.concurrency,
    effectiveConcurrency: raw.effectiveConcurrency ?? raw.concurrency,
    calls: stats.calls,
    elapsedMs: raw.elapsedMs,
    opsPerSecond: stats.opsPerSecond,
    p50: stats.p50,
    p95: stats.p95,
    p99: stats.p99,
    errors: raw.errors,
    conflicts: raw.conflicts,
    errorRate: stats.calls === 0 ? 0 : (raw.errors / stats.calls) * 100,
    conflictRate: stats.calls === 0 ? 0 : (raw.conflicts / stats.calls) * 100,
    firstError: raw.firstError,
    reasons: raw.reasons,
    counters: raw.counters,
    warmup: raw.warmup,
    contention: raw.contention,
  };
}

export function aggregateRun(rawCases, meta) {
  const cases = rawCases.map(finalizeCase);
  const samplesMs = rawCases.flatMap((entry) => entry.samplesMs);
  const measuredMs = rawCases.reduce((sum, entry) => sum + entry.elapsedMs, 0);
  const stats = computeStats(samplesMs, measuredMs);
  const errors = rawCases.reduce((sum, entry) => sum + entry.errors, 0);
  const conflicts = rawCases.reduce((sum, entry) => sum + entry.conflicts, 0);
  const warmupCases = rawCases.map((entry) => entry.warmup ?? null).filter(Boolean);
  const warmup = {
    calls: warmupCases.reduce((sum, entry) => sum + entry.calls, 0),
    elapsedMs: warmupCases.reduce((sum, entry) => sum + entry.elapsedMs, 0),
    errors: warmupCases.reduce((sum, entry) => sum + entry.errors, 0),
    conflicts: warmupCases.reduce((sum, entry) => sum + entry.conflicts, 0),
    firstError: warmupCases.find((entry) => entry.firstError)?.firstError ?? null,
  };
  return {
    totalMs: meta.totalMs,
    measuredMs,
    warmup,
    calls: stats.calls,
    opsPerSecond: stats.opsPerSecond,
    p50: stats.p50,
    p95: stats.p95,
    p99: stats.p99,
    errors,
    conflicts,
    errorRate: stats.calls === 0 ? 0 : (errors / stats.calls) * 100,
    conflictRate: stats.calls === 0 ? 0 : (conflicts / stats.calls) * 100,
    counters: mergeCounters(rawCases),
    contention: mergeContention(rawCases),
    memory: meta.memory,
    cpu: meta.cpu,
    cases,
  };
}

export { FIELDS };
