import { IdempotencyError } from "../../application/shared/index.js";
import type {
  IdempotencyClaimRequest,
  IdempotencyClaimResult,
  IdempotencyCompleteRequest,
  IdempotencyStore,
} from "../../application/shared/index.js";
import { idempotencyRecordKey } from "./memory-state.js";
import type { MemoryIdempotencyRecord, MemoryState } from "./memory-state.js";

export function createMemoryIdempotencyStore(current: () => MemoryState): IdempotencyStore {
  let sequence = 0;
  return {
    async claim(request: IdempotencyClaimRequest): Promise<IdempotencyClaimResult> {
      const state = current();
      const recordKey = idempotencyRecordKey(request.scope, request.operation, request.key);
      const existing = state.idempotency.get(recordKey);
      if (existing !== undefined) {
        if (existing.requestFingerprint !== request.fingerprint) {
          throw IdempotencyError.keyConflict(request.operation);
        }
        if (existing.status === "completed") {
          return { status: "replayed", resultRef: existing.resultRef, result: existing.result };
        }
        throw IdempotencyError.inProgress(request.operation);
      }
      sequence += 1;
      const operationId = `memory-operation-${sequence}`;
      sequence += 1;
      const claimId = `memory-claim-${sequence}`;
      const record: MemoryIdempotencyRecord = {
        scope: request.scope,
        operation: request.operation,
        key: request.key,
        requestFingerprint: request.fingerprint,
        status: "in_progress",
        operationId,
        claimId,
        resultRef: null,
        result: null,
      };
      state.idempotency.set(recordKey, record);
      return { status: "acquired", operationId, claimId };
    },
    async complete(request: IdempotencyCompleteRequest): Promise<boolean> {
      const state = current();
      const recordKey = idempotencyRecordKey(request.scope, request.operation, request.key);
      const existing = state.idempotency.get(recordKey);
      if (existing === undefined) return false;
      if (existing.status !== "in_progress" || existing.claimId !== request.claimId) return false;
      state.idempotency.set(recordKey, {
        ...existing,
        status: "completed",
        resultRef: request.resultRef ?? null,
        result: request.result ?? null,
      });
      return true;
    },
  };
}
