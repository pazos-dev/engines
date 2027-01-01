import { IdempotencyError } from "../../application/index.js";
import type { IdempotencyStore } from "../../application/index.js";

export interface MemoryIdempotencyRecord {
  readonly fingerprint: string;
  readonly claimId: string;
  readonly completed: boolean;
  readonly resultRef: string | null;
  readonly result: string | null;
}

export function createMemoryIdempotencyStore(
  records: Map<string, MemoryIdempotencyRecord>,
  newClaimId: () => string,
): IdempotencyStore {
  const recordKey = (parts: { scope: string; operation: string; key: string }) =>
    JSON.stringify([parts.scope, parts.operation, parts.key]);
  return {
    async claim(request) {
      const existing = records.get(recordKey(request));
      if (existing !== undefined) {
        if (existing.fingerprint !== request.fingerprint) {
          throw IdempotencyError.keyConflict(request.operation);
        }
        if (!existing.completed) throw IdempotencyError.inProgress(request.operation);
        return {
          status: "replayed",
          resultRef: existing.resultRef,
          result: existing.result === null ? null : (JSON.parse(existing.result) as unknown),
        };
      }
      const claimId = newClaimId();
      records.set(recordKey(request), {
        fingerprint: request.fingerprint,
        claimId,
        completed: false,
        resultRef: null,
        result: null,
      });
      return { status: "acquired", operationId: claimId, claimId };
    },
    async complete(request) {
      const existing = records.get(recordKey(request));
      if (existing === undefined || existing.completed || existing.claimId !== request.claimId) {
        return false;
      }
      records.set(recordKey(request), {
        ...existing,
        completed: true,
        resultRef: request.resultRef ?? null,
        result: JSON.stringify(request.result ?? null),
      });
      return true;
    },
  };
}
