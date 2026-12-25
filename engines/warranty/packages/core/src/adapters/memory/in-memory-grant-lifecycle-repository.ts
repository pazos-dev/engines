import type {
  GrantActivationFact,
  GrantDateCorrection,
  GrantId,
  GrantLifecycle,
} from "../../domain/index.js";
import { GrantApplicationError } from "../../application/grants/errors.js";
import type { GrantLifecycleRepository } from "../../application/grants/ports.js";
import type { MemoryState } from "./memory-state.js";

export function createMemoryGrantLifecycleRepository(
  current: () => MemoryState,
): GrantLifecycleRepository {
  return {
    async load(grantId) {
      return readLifecycle(current(), grantId);
    },
    async loadForUpdate(grantId) {
      const state = current();
      if (!state.grants.has(grantId.value)) {
        throw GrantApplicationError.grantNotFound(grantId.value);
      }
      return readLifecycle(state, grantId);
    },
    async insertActivation(fact) {
      const state = current();
      const existing = state.grantActivations.get(fact.grantId.value) ?? [];
      state.grantActivations.set(fact.grantId.value, [...existing, fact]);
      return "created";
    },
    async insertDateCorrection(correction) {
      const state = current();
      const existing = state.grantDateCorrections.get(correction.grantId.value) ?? [];
      if (existing.some((item) => item.factKey === correction.factKey)) {
        throw GrantApplicationError.invalidCommand(
          `grant date correction fact ${correction.factKey} already exists`,
        );
      }
      state.grantDateCorrections.set(correction.grantId.value, [...existing, correction]);
    },
    async insertCancellation(cancellation) {
      const state = current();
      if (state.grantCancellations.has(cancellation.grantId.value)) {
        return "existing";
      }
      state.grantCancellations.set(cancellation.grantId.value, cancellation);
      return "created";
    },
    async listInvoiceSlices(grantId) {
      return [...(current().grantInvoiceSlices.get(grantId.value) ?? [])];
    },
    async insertInvoiceSlice(slice) {
      const state = current();
      const existing = state.grantInvoiceSlices.get(slice.grantId.value) ?? [];
      if (existing.some((item) => item.factId === slice.factId)) {
        return "existing";
      }
      state.grantInvoiceSlices.set(slice.grantId.value, [...existing, slice]);
      return "created";
    },
  };
}

function readLifecycle(state: MemoryState, grantId: GrantId): GrantLifecycle {
  const activations = state.grantActivations.get(grantId.value) ?? [];
  const corrections = state.grantDateCorrections.get(grantId.value) ?? [];
  return {
    activations: [...activations].toSorted(compareActivations),
    dateCorrections: [...corrections].toSorted(compareCorrections),
    cancellation: state.grantCancellations.get(grantId.value) ?? null,
  };
}

function compareActivations(left: GrantActivationFact, right: GrantActivationFact): number {
  const difference = left.recordedAt.getTime() - right.recordedAt.getTime();
  if (difference !== 0) return difference;
  if (left.id < right.id) return -1;
  if (left.id > right.id) return 1;
  return 0;
}

function compareCorrections(left: GrantDateCorrection, right: GrantDateCorrection): number {
  const difference = left.recordedAt.getTime() - right.recordedAt.getTime();
  if (difference !== 0) return difference;
  if (left.id < right.id) return -1;
  if (left.id > right.id) return 1;
  return 0;
}
