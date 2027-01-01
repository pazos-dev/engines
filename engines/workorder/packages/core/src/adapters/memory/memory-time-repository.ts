import type { TimeEntryRepository, TimeListCriteria } from "../../application/index.js";
import type { TimeEntry } from "../../domain/index.js";
import type { MemoryCompanyState } from "./memory-state.js";

function matches(entry: TimeEntry, criteria: TimeListCriteria): boolean {
  const { orderId, lineId, technicianId, open } = criteria;
  return (
    (orderId === undefined || entry.orderId.value === orderId) &&
    (lineId === undefined || entry.lineId.value === lineId) &&
    (technicianId === undefined || entry.technicianId === technicianId) &&
    (open === undefined || (entry.status !== "stopped") === open)
  );
}

export function createMemoryTimeEntryRepository(state: MemoryCompanyState): TimeEntryRepository {
  const select = (criteria: TimeListCriteria) =>
    [...state.timeEntries.values()]
      .map((entry, index) => ({ position: index + 1, entry }))
      .filter(({ entry }) => matches(entry, criteria));
  return {
    async insert(entry) {
      if (state.timeEntries.has(entry.id.value)) return false;
      state.timeEntries.set(entry.id.value, entry);
      return true;
    },
    async update(entry, expectedVersion) {
      if (state.timeEntries.get(entry.id.value)?.version !== expectedVersion) return false;
      state.timeEntries.set(entry.id.value, entry);
      return true;
    },
    async findById(id) {
      return state.timeEntries.get(id.value) ?? null;
    },
    async listByOrder(orderId) {
      return select({ orderId: orderId.value }).map(({ entry }) => entry);
    },
    async list(criteria, limit, afterPosition = 0) {
      return select(criteria)
        .filter(({ position }) => position > afterPosition)
        .slice(0, limit);
    },
    async count(criteria) {
      return select(criteria).length;
    },
    async sumMs(criteria, at) {
      return select(criteria).reduce((total, { entry }) => total + entry.elapsedMs(at), 0);
    },
  };
}
