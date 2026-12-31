import type { ExecutionRepository, MaterialFactRepository } from "../../application/index.js";
import type { OrderId } from "../../domain/index.js";
import type { MemoryCompanyState } from "./memory-state.js";

interface Fact {
  readonly id: { readonly value: string };
  readonly orderId: { equals(other: OrderId): boolean };
}

/** Hechos inmutables por identidad de negocio: solo se agregan. */
function factRepository<F extends Fact>(facts: Map<string, F>) {
  return {
    async insert(fact: F) {
      if (facts.has(fact.id.value)) return false;
      facts.set(fact.id.value, fact);
      return true;
    },
    async findById(id: { readonly value: string }) {
      return facts.get(id.value) ?? null;
    },
    async listByOrder(orderId: OrderId) {
      return [...facts.values()].filter((fact) => fact.orderId.equals(orderId));
    },
  };
}

export function createMemoryExecutionRepository(state: MemoryCompanyState): ExecutionRepository {
  return factRepository(state.executions);
}

export function createMemoryMaterialFactRepository(
  state: MemoryCompanyState,
): MaterialFactRepository {
  return factRepository(state.materialFacts);
}
