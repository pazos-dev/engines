import type { PreventivePlanRepository } from "../../application/index.js";
import type { PreventiveOccurrence, PreventivePlan } from "../../domain/index.js";
import type { MemoryCompanyState } from "./memory-state.js";

const occurrenceKey = (occurrence: PreventiveOccurrence) =>
  occurrence.kind === "calendar" ? occurrence.dueDate : occurrence.threshold;

const sameOccurrence = (left: PreventiveOccurrence, right: PreventiveOccurrence) =>
  left.planId === right.planId &&
  (left.kind === "calendar"
    ? right.kind === "calendar" && left.dueDate === right.dueDate
    : right.kind === "usage" && left.threshold.equals(right.threshold));

export function createMemoryPreventiveRepository(
  state: MemoryCompanyState,
): PreventivePlanRepository {
  const select = (active: boolean | undefined) =>
    [...state.preventivePlans.values()]
      .map((plan, index) => ({ position: index + 1, plan }))
      .filter(({ plan }) => active === undefined || (plan.deactivated === undefined) === active);
  const replace = (
    id: string,
    expectedVersion: number,
    change: (current: PreventivePlan) => PreventivePlan,
  ) => {
    const current = state.preventivePlans.get(id);
    if (current?.version !== expectedVersion || current.deactivated !== undefined) return false;
    state.preventivePlans.set(id, change(current));
    return true;
  };
  const occurrencesOf = (planId: string) =>
    state.preventiveOccurrences
      .filter((occurrence) => occurrence.planId === planId)
      .map((occurrence, index) => ({ position: index + 1, occurrence }));
  return {
    async insert(plan) {
      if (state.preventivePlans.has(plan.id.value)) return false;
      state.preventivePlans.set(plan.id.value, plan);
      return true;
    },
    async appendVersion(id, change, expectedVersion) {
      return replace(id.value, expectedVersion, (current) => current.revise(change));
    },
    async deactivate(id, stamp, expectedVersion) {
      return replace(id.value, expectedVersion, (current) => current.deactivate(stamp));
    },
    async findById(id) {
      return state.preventivePlans.get(id.value) ?? null;
    },
    // Las transacciones en memoria ya estan serializadas.
    async findForUpdate(id) {
      return state.preventivePlans.get(id.value) ?? null;
    },
    async list({ active }, limit, afterPosition = 0) {
      return select(active)
        .filter(({ position }) => position > afterPosition)
        .slice(0, limit);
    },
    async count({ active }) {
      return select(active).length;
    },
    async progress(id) {
      const lastReading = state.preventiveReadings.get(id.value)?.value;
      let lastDueDate: string | undefined;
      let lastThreshold;
      // Cada ocurrencia de un tipo cubre mas que las anteriores: la ultima es la mayor.
      for (const { occurrence } of occurrencesOf(id.value)) {
        const key = occurrenceKey(occurrence);
        if (typeof key === "string") lastDueDate = key;
        else lastThreshold = key;
      }
      return {
        ...(lastReading === undefined ? {} : { lastReading }),
        ...(lastDueDate === undefined ? {} : { lastDueDate }),
        ...(lastThreshold === undefined ? {} : { lastThreshold }),
      };
    },
    async appendReading(id, reading) {
      state.preventiveReadings.set(id.value, reading);
    },
    async insertOccurrence(occurrence) {
      if (state.preventiveOccurrences.some((other) => sameOccurrence(occurrence, other))) {
        return false;
      }
      state.preventiveOccurrences.push(Object.freeze({ ...occurrence }));
      return true;
    },
    async listOccurrences(id, limit, afterPosition = 0) {
      return occurrencesOf(id.value)
        .filter(({ position }) => position > afterPosition)
        .slice(0, limit);
    },
    async countOccurrences(id) {
      return occurrencesOf(id.value).length;
    },
  };
}
