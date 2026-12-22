import { OutboxError } from "../../dist/index.js";

export function createFakePosting() {
  const jobs = new Map();
  let mapping = null;
  const outbox = [];
  const stats = { jobInserts: 0, transitions: 0, mappingSets: 0, outboxEnqueues: 0 };

  const snapshot = () => ({
    jobs: new Map(jobs),
    mapping,
    outbox: outbox.map((entry) => ({ ...entry })),
    stats: { ...stats },
  });
  const restore = (saved) => {
    jobs.clear();
    for (const [key, value] of saved.jobs) jobs.set(key, value);
    mapping = saved.mapping;
    outbox.length = 0;
    outbox.push(...saved.outbox);
    Object.assign(stats, saved.stats);
  };

  const postingJobReader = {
    async findById(factId) {
      return jobs.get(factId) ?? null;
    },
    async list(filter, after, limit) {
      return [...jobs.values()]
        .filter((job) => (after === null ? true : job.factId > after))
        .filter((job) => (filter.status === undefined ? true : job.status === filter.status))
        .filter((job) =>
          filter.documentKind === undefined ? true : job.documentKind === filter.documentKind,
        )
        .filter((job) =>
          filter.documentId === undefined ? true : job.documentId === filter.documentId,
        )
        .toSorted((left, right) =>
          left.factId < right.factId ? -1 : left.factId > right.factId ? 1 : 0,
        )
        .slice(0, limit);
    },
  };

  const postingJobWriter = {
    async insert(job) {
      stats.jobInserts += 1;
      if (jobs.has(job.factId)) return { status: "idTaken" };
      jobs.set(job.factId, job);
      return { status: "inserted" };
    },
    async transition(factId, expectedStatus, job) {
      stats.transitions += 1;
      const current = jobs.get(factId);
      if (current === undefined) return "notFound";
      if (current.status !== expectedStatus) return "statusConflict";
      jobs.set(factId, job);
      return "updated";
    },
  };

  const accountingMappingReader = {
    async get() {
      return mapping;
    },
  };

  const accountingMappingWriter = {
    async set(value) {
      stats.mappingSets += 1;
      mapping = value;
    },
  };

  const outboxStore = {
    async enqueue(request) {
      stats.outboxEnqueues += 1;
      const duplicate = outbox.some(
        (entry) => entry.topic === request.topic && entry.idempotencyKey === request.idempotencyKey,
      );
      if (duplicate) {
        throw OutboxError.duplicateMessage(request.topic, request.idempotencyKey);
      }
      outbox.push({ producer: "billing", ...request });
    },
  };

  return {
    postingJobReader,
    postingJobWriter,
    accountingMappingReader,
    accountingMappingWriter,
    outboxStore,
    stats,
    jobs,
    outboxMessages: outbox,
    get mapping() {
      return mapping;
    },
    snapshot,
    restore,
  };
}
