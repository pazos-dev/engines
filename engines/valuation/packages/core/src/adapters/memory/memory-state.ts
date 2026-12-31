import type { Currency } from "@pazos-dev/money";
import type { CostState } from "../../application/costing/index.js";
import type { StoredOutboxMessage } from "../../application/shared/index.js";
import type {
  ArticleId,
  ClosedPeriod,
  CostAdjustment,
  CostEntry,
  CostMethodConfig,
  CostOfSaleRecord,
  CostOutflowRecord,
  CostTransferRecord,
  SourceReference,
  WarehouseId,
} from "../../domain/index.js";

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
  readonly methodConfigs: Map<string, CostMethodConfig>;
  functionalCurrency: Currency | null;
  readonly costStates: Map<string, CostState>;
  readonly entries: Map<string, CostEntry>;
  readonly costOfSales: Map<string, CostOfSaleRecord>;
  readonly outflows: Map<string, CostOutflowRecord>;
  readonly outflowSources: Map<string, CostOutflowRecord>;
  readonly transfers: Map<string, CostTransferRecord>;
  readonly transferSources: Map<string, CostTransferRecord>;
  readonly adjustments: Map<string, CostAdjustment>;
  readonly adjustmentSources: Map<string, CostAdjustment>;
  readonly closedPeriods: Map<string, ClosedPeriod>;
  readonly idempotency: Map<string, MemoryIdempotencyRecord>;
  readonly outbox: Map<string, StoredOutboxMessage>;
}

export function emptyCompanyState(): MemoryCompanyState {
  return {
    methodConfigs: new Map(),
    functionalCurrency: null,
    costStates: new Map(),
    entries: new Map(),
    costOfSales: new Map(),
    outflows: new Map(),
    outflowSources: new Map(),
    transfers: new Map(),
    transferSources: new Map(),
    adjustments: new Map(),
    adjustmentSources: new Map(),
    closedPeriods: new Map(),
    idempotency: new Map(),
    outbox: new Map(),
  };
}

export function cloneCompanyState(state: MemoryCompanyState): MemoryCompanyState {
  return {
    methodConfigs: new Map(state.methodConfigs),
    functionalCurrency: state.functionalCurrency,
    costStates: new Map(state.costStates),
    entries: new Map(state.entries),
    costOfSales: new Map(state.costOfSales),
    outflows: new Map(state.outflows),
    outflowSources: new Map(state.outflowSources),
    transfers: new Map(state.transfers),
    transferSources: new Map(state.transferSources),
    adjustments: new Map(state.adjustments),
    adjustmentSources: new Map(state.adjustmentSources),
    closedPeriods: new Map(state.closedPeriods),
    idempotency: new Map(state.idempotency),
    outbox: new Map(state.outbox),
  };
}

export function stateKey(articleId: ArticleId, warehouseId: WarehouseId): string {
  return JSON.stringify([articleId.value, warehouseId.value]);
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

export function findEntryBySource(
  entries: Map<string, CostEntry>,
  source: SourceReference,
): CostEntry | null {
  for (const entry of entries.values()) {
    if (entry.source.equals(source)) return entry;
  }
  return null;
}

export function findSaleBySource(
  records: Map<string, CostOfSaleRecord>,
  source: SourceReference,
): CostOfSaleRecord | null {
  for (const record of records.values()) {
    if (record.source.equals(source)) return record;
  }
  return null;
}

export function sourceReferenceKey(source: SourceReference): string {
  return JSON.stringify([source.kind, source.referenceId]);
}

export function findAdjustmentBySource(
  adjustmentSources: Map<string, CostAdjustment>,
  source: SourceReference,
): CostAdjustment | null {
  return adjustmentSources.get(sourceReferenceKey(source)) ?? null;
}

export function findOutflowBySource(
  outflowSources: Map<string, CostOutflowRecord>,
  source: SourceReference,
): CostOutflowRecord | null {
  return outflowSources.get(sourceReferenceKey(source)) ?? null;
}

export function findTransferBySource(
  transferSources: Map<string, CostTransferRecord>,
  source: SourceReference,
): CostTransferRecord | null {
  return transferSources.get(sourceReferenceKey(source)) ?? null;
}
