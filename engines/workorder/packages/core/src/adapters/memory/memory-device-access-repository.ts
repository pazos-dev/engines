import type { SecretRepository } from "../../application/index.js";
import type { MemoryCompanyState } from "./memory-state.js";

export function createMemorySecretRepository(state: MemoryCompanyState): SecretRepository {
  const at = (orderId: { readonly value: string }, itemId: string) =>
    JSON.stringify([orderId.value, itemId]);
  return {
    async save(orderId, itemId, ciphertext) {
      state.secrets.set(at(orderId, itemId), ciphertext);
    },
    async find(orderId, itemId) {
      return state.secrets.get(at(orderId, itemId)) ?? null;
    },
    async delete(orderId, itemId) {
      return state.secrets.delete(at(orderId, itemId));
    },
  };
}
