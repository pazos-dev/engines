import { IdempotencyError } from "../../domain/index.js";
import type {
  IdempotencyClaimRequest,
  IdempotencyClaimResult,
  IdempotencyCompleteRequest,
  IdempotencyStore,
} from "../../application/shared/index.js";
import { cloneJson, idempotencyRecordKey } from "./memory-state.js";
import type { MemoryCompanyState, MemoryIdempotencyRecord } from "./memory-state.js";

export interface ClaimCounter {
  value: number;
}

export function createMemoryIdempotencyStore(
  state: MemoryCompanyState,
  counter: ClaimCounter,
): IdempotencyStore {
  return {
    async claim(request: IdempotencyClaimRequest): Promise<IdempotencyClaimResult> {
      const recordKey = idempotencyRecordKey(request.scope, request.operation, request.key);
      const existing = state.idempotency.get(recordKey);
      if (existing !== undefined) {
        if (existing.requestFingerprint !== request.fingerprint) {
          throw IdempotencyError.keyConflict(request.operation, request.key);
        }
        if (existing.status === "completed") {
          return {
            status: "replayed",
            resultRef: existing.resultRef,
            result: cloneJson(existing.result),
          };
        }
        throw IdempotencyError.inProgress(request.operation);
      }
      counter.value += 1;
      const operationId = `memory-operation-${counter.value}`;
      counter.value += 1;
      const claimId = `memory-claim-${counter.value}`;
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
      const recordKey = idempotencyRecordKey(request.scope, request.operation, request.key);
      const existing = state.idempotency.get(recordKey);
      if (
        existing === undefined ||
        existing.status !== "in_progress" ||
        existing.claimId !== request.claimId
      ) {
        return false;
      }
      state.idempotency.set(recordKey, {
        ...existing,
        status: "completed",
        resultRef: request.resultRef ?? null,
        result: cloneJson(request.result ?? null),
      });
      return true;
    },
  };
}
