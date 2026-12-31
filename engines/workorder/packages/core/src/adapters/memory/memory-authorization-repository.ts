import type { AuthorizationRepository } from "../../application/index.js";
import type { MemoryCompanyState } from "./memory-state.js";

export function createMemoryAuthorizationRepository(
  state: MemoryCompanyState,
): AuthorizationRepository {
  return {
    async insert(authorization) {
      if (state.authorizations.has(authorization.id.value)) return false;
      state.authorizations.set(authorization.id.value, authorization);
      return true;
    },
    async listByOrder(orderId) {
      return [...state.authorizations.values()].filter((entry) => entry.orderId.equals(orderId));
    },
  };
}
