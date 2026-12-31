import type {
  Account,
  Allocation,
  Cancellation,
  Payment,
  Receipt,
  Reconciliation,
} from "../../domain/index.js";
import type { StoredOutboxMessage } from "../../application/shared/index.js";

export interface MemoryIdempotencyRecord {
  readonly scope: string;
  readonly operation: string;
  readonly key: string;
  readonly requestFingerprint: string;
  readonly status: "in_progress" | "completed";
  readonly operationId: string;
  readonly claimId: string;
  readonly resultRef: string | null;
  readonly result: unknown;
}

export interface MemoryCompanyState {
  readonly accounts: Map<string, Account>;
  readonly payments: Map<string, Payment>;
  readonly receipts: Map<string, Receipt>;
  readonly allocations: Map<string, Allocation>;
  readonly cancellations: Map<string, Cancellation>;
  readonly reconciliations: Map<string, Reconciliation>;
  readonly idempotency: Map<string, MemoryIdempotencyRecord>;
  readonly outbox: Map<string, StoredOutboxMessage>;
}

export function emptyCompanyState(): MemoryCompanyState {
  return {
    accounts: new Map(),
    payments: new Map(),
    receipts: new Map(),
    allocations: new Map(),
    cancellations: new Map(),
    reconciliations: new Map(),
    idempotency: new Map(),
    outbox: new Map(),
  };
}

export function cloneCompanyState(state: MemoryCompanyState): MemoryCompanyState {
  return {
    accounts: new Map(state.accounts),
    payments: new Map(state.payments),
    receipts: new Map(state.receipts),
    allocations: new Map(state.allocations),
    cancellations: new Map(state.cancellations),
    reconciliations: new Map(state.reconciliations),
    idempotency: new Map(state.idempotency),
    outbox: new Map(state.outbox),
  };
}

export function idempotencyRecordKey(scope: string, operation: string, key: string): string {
  return JSON.stringify([scope, operation, key]);
}

export function outboxMessageKey(producer: string, messageId: string): string {
  return JSON.stringify([producer, messageId]);
}

export function cloneJson<T>(value: T): T {
  if (value === undefined) return value;
  return JSON.parse(JSON.stringify(value)) as T;
}

export function cloneStoredOutboxMessage(message: StoredOutboxMessage): StoredOutboxMessage {
  const payload = Object.freeze(cloneJson(message.payload));
  return Object.freeze({
    ...message,
    payload,
    createdAt: new Date(message.createdAt.getTime()),
    updatedAt: new Date(message.updatedAt.getTime()),
  });
}
