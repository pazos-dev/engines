import type { Currency } from "@pazos-dev/money";
import type {
  ClosedPeriodRepository,
  ConfigurationLock,
  CostAdjustmentRepository,
  CostEntryRepository,
  CostLedger,
  CostMethodConfigRepository,
  CostOfSaleRecordRepository,
  CostOutflowRepository,
  CostTransferRepository,
  CostingSettingsRepository,
  CostingTransaction,
  CostingUnitOfWork,
  CostStateRepository,
} from "../../application/costing/index.js";
import type { Clock, IdGenerator, StoredOutboxMessage } from "../../application/shared/index.js";
import { CompanyScope } from "../../domain/index.js";
import { createMemoryIdempotencyStore } from "./memory-idempotency.js";
import type { ClaimCounter } from "./memory-idempotency.js";
import { createMemoryOutboxStore } from "./memory-outbox.js";
import {
  cloneCompanyState,
  cloneStoredOutboxMessage,
  emptyCompanyState,
  findAdjustmentBySource,
  findEntryBySource,
  findOutflowBySource,
  findSaleBySource,
  findTransferBySource,
  sourceReferenceKey,
  stateKey,
} from "./memory-state.js";
import type { MemoryCompanyState } from "./memory-state.js";

export interface MemoryCostingStoreOptions {
  readonly clock?: Clock | undefined;
  readonly idGenerator?: IdGenerator | undefined;
}

export interface MemoryCostingStore {
  readonly unitOfWork: CostingUnitOfWork;
  listOutboxMessages(scope: CompanyScope): readonly StoredOutboxMessage[];
}

const memoryConfigurationLock: ConfigurationLock = {
  acquireShared: () => Promise.resolve(),
  acquireExclusive: () => Promise.resolve(),
};

/** Adaptador en memoria: una transaccion por ejecucion serializada y estado por empresa. */
export function createMemoryCostingStore(
  options: MemoryCostingStoreOptions = {},
): MemoryCostingStore {
  const clock = options.clock ?? { now: () => new Date() };
  let nextId = 0;
  const idGenerator = options.idGenerator ?? {
    newId: () => {
      nextId += 1;
      return `memory-${nextId}`;
    },
  };
  const companies = new Map<string, MemoryCompanyState>();
  const claimCounter: ClaimCounter = { value: 0 };
  let queue: Promise<void> = Promise.resolve();

  const unitOfWork: CostingUnitOfWork = {
    run<T>(scope: CompanyScope, work: (tx: CostingTransaction) => Promise<T>): Promise<T> {
      let authorized: CompanyScope;
      try {
        authorized = CompanyScope.from(scope);
      } catch (error) {
        return Promise.reject(error);
      }
      const result = queue.then(async () => {
        const current = companies.get(authorized.companyId) ?? emptyCompanyState();
        const draft = cloneCompanyState(current);
        const tx = createTransaction(draft, authorized, clock, idGenerator, claimCounter);
        const value = await work(tx);
        companies.set(authorized.companyId, draft);
        return value;
      });
      queue = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
    runReadOnly<T>(scope: CompanyScope, work: (tx: CostingTransaction) => Promise<T>): Promise<T> {
      let authorized: CompanyScope;
      try {
        authorized = CompanyScope.from(scope);
      } catch (error) {
        return Promise.reject(error);
      }
      const result = queue.then(async () => {
        const current = companies.get(authorized.companyId) ?? emptyCompanyState();
        const draft = cloneCompanyState(current);
        const tx = createTransaction(draft, authorized, clock, idGenerator, claimCounter);
        return work(tx);
      });
      queue = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  };

  return {
    unitOfWork,
    listOutboxMessages(scope: CompanyScope): readonly StoredOutboxMessage[] {
      const state = companies.get(CompanyScope.from(scope).companyId);
      if (state === undefined) return Object.freeze([]);
      return Object.freeze([...state.outbox.values()].map(cloneStoredOutboxMessage));
    },
  };
}

function createTransaction(
  state: MemoryCompanyState,
  scope: CompanyScope,
  clock: Clock,
  idGenerator: IdGenerator,
  claimCounter: ClaimCounter,
): CostingTransaction {
  const methodConfigs: CostMethodConfigRepository = {
    async save(config) {
      state.methodConfigs.set(config.id.value, config);
    },
    async list() {
      return [...state.methodConfigs.values()]
        .map((config, index) => ({ config, index }))
        .toSorted(
          (left, right) =>
            right.config.recordedAt.getTime() - left.config.recordedAt.getTime() ||
            right.index - left.index,
        )
        .map((entry) => entry.config);
    },
  };

  const settings: CostingSettingsRepository = {
    async findFunctionalCurrency() {
      return state.functionalCurrency;
    },
    async saveFunctionalCurrency(currency: Currency) {
      state.functionalCurrency = currency;
    },
  };

  const costStates: CostStateRepository = {
    async find(articleId, warehouseId) {
      return state.costStates.get(stateKey(articleId, warehouseId)) ?? null;
    },
    async save(costState) {
      state.costStates.set(stateKey(costState.articleId, costState.warehouseId), costState);
    },
    async list(filter = {}) {
      return [...state.costStates.values()]
        .filter(
          (costState) =>
            (filter.articleId === undefined || costState.articleId.equals(filter.articleId)) &&
            (filter.warehouseId === undefined || costState.warehouseId.equals(filter.warehouseId)),
        )
        .toSorted(
          (left, right) =>
            compareText(left.articleId.value, right.articleId.value) ||
            compareText(left.warehouseId.value, right.warehouseId.value),
        );
    },
  };

  const entries: CostEntryRepository = {
    async insert(entry) {
      const existing = findEntryBySource(state.entries, entry.source);
      if (existing !== null) {
        return { status: "alreadyRecorded", entry: existing };
      }
      state.entries.set(entry.id.value, entry);
      return { status: "inserted" };
    },
    async findBySource(source) {
      return findEntryBySource(state.entries, source);
    },
  };

  const costOfSales: CostOfSaleRecordRepository = {
    async insert(record) {
      const existing = findSaleBySource(state.costOfSales, record.source);
      if (existing !== null) {
        return { status: "alreadyRecorded", record: existing };
      }
      state.costOfSales.set(record.id.value, record);
      return { status: "inserted" };
    },
    async findBySource(source) {
      return findSaleBySource(state.costOfSales, source);
    },
    async listByPeriod(from, to) {
      const fromMs = from.getTime();
      const toMs = to.getTime();
      return [...state.costOfSales.values()].filter((record) => {
        const occurredAt = record.occurredAt.getTime();
        return occurredAt >= fromMs && occurredAt < toMs;
      });
    },
  };

  const adjustments: CostAdjustmentRepository = {
    async insert(adjustment) {
      const existing = findAdjustmentBySource(state.adjustmentSources, adjustment.source);
      if (existing !== null) {
        return { status: "alreadyRecorded", adjustment: existing };
      }
      state.adjustments.set(adjustment.id.value, adjustment);
      state.adjustmentSources.set(sourceReferenceKey(adjustment.source), adjustment);
      return { status: "inserted" };
    },
    async findBySource(source) {
      return findAdjustmentBySource(state.adjustmentSources, source);
    },
    async list(filter = {}) {
      return [...state.adjustments.values()].filter(
        (adjustment) =>
          (filter.articleId === undefined || adjustment.articleId.equals(filter.articleId)) &&
          (filter.warehouseId === undefined || adjustment.warehouseId.equals(filter.warehouseId)),
      );
    },
  };

  const outflows: CostOutflowRepository = {
    async insert(record) {
      const existing = findOutflowBySource(state.outflowSources, record.source);
      if (existing !== null) {
        return { status: "alreadyRecorded", record: existing };
      }
      state.outflows.set(record.id.value, record);
      state.outflowSources.set(sourceReferenceKey(record.source), record);
      return { status: "inserted" };
    },
    async findBySource(source) {
      return findOutflowBySource(state.outflowSources, source);
    },
    async list(filter = {}) {
      const fromMs = filter.from?.getTime();
      const toMs = filter.to?.getTime();
      return [...state.outflows.values()].filter((record) => {
        if (filter.articleId !== undefined && !record.articleId.equals(filter.articleId)) {
          return false;
        }
        if (filter.warehouseId !== undefined && !record.warehouseId.equals(filter.warehouseId)) {
          return false;
        }
        if (filter.purpose !== undefined && record.purpose !== filter.purpose) {
          return false;
        }
        const occurredAt = record.occurredAt.getTime();
        if (fromMs !== undefined && occurredAt < fromMs) return false;
        if (toMs !== undefined && occurredAt >= toMs) return false;
        return true;
      });
    },
  };

  const transfers: CostTransferRepository = {
    async insert(record) {
      const existing = findTransferBySource(state.transferSources, record.source);
      if (existing !== null) {
        return { status: "alreadyRecorded", record: existing };
      }
      state.transfers.set(record.id.value, record);
      state.transferSources.set(sourceReferenceKey(record.source), record);
      return { status: "inserted" };
    },
    async findBySource(source) {
      return findTransferBySource(state.transferSources, source);
    },
    async list(filter = {}) {
      const fromMs = filter.from?.getTime();
      const toMs = filter.to?.getTime();
      return [...state.transfers.values()].filter((record) => {
        if (filter.articleId !== undefined && !record.articleId.equals(filter.articleId)) {
          return false;
        }
        if (
          filter.warehouseId !== undefined &&
          !record.originWarehouseId.equals(filter.warehouseId) &&
          !record.destinationWarehouseId.equals(filter.warehouseId)
        ) {
          return false;
        }
        const occurredAt = record.occurredAt.getTime();
        if (fromMs !== undefined && occurredAt < fromMs) return false;
        if (toMs !== undefined && occurredAt >= toMs) return false;
        return true;
      });
    },
  };

  const ledger: CostLedger = {
    entries,
    costOfSales,
    outflows,
    transfers,
    adjustments,
    async lastMovementAt(articleId, warehouseId) {
      let latest: number | undefined;
      for (const entry of state.entries.values()) {
        if (!entry.articleId.equals(articleId) || !entry.warehouseId.equals(warehouseId)) {
          continue;
        }
        const time = entry.occurredAt.getTime();
        if (latest === undefined || time > latest) latest = time;
      }
      for (const record of state.costOfSales.values()) {
        if (!record.articleId.equals(articleId) || !record.warehouseId.equals(warehouseId)) {
          continue;
        }
        const time = record.occurredAt.getTime();
        if (latest === undefined || time > latest) latest = time;
      }
      for (const outflow of state.outflows.values()) {
        if (!outflow.articleId.equals(articleId) || !outflow.warehouseId.equals(warehouseId)) {
          continue;
        }
        const time = outflow.occurredAt.getTime();
        if (latest === undefined || time > latest) latest = time;
      }
      for (const transfer of state.transfers.values()) {
        if (!transfer.articleId.equals(articleId)) continue;
        if (
          !transfer.originWarehouseId.equals(warehouseId) &&
          !transfer.destinationWarehouseId.equals(warehouseId)
        ) {
          continue;
        }
        const time = transfer.occurredAt.getTime();
        if (latest === undefined || time > latest) latest = time;
      }
      return latest === undefined ? null : new Date(latest);
    },
  };

  const closedPeriods: ClosedPeriodRepository = {
    async save(period) {
      state.closedPeriods.set(period.id.value, period);
    },
    async list() {
      return [...state.closedPeriods.values()];
    },
  };

  return {
    methodConfigs,
    settings,
    costStates,
    ledger,
    closedPeriods,
    configurationLock: memoryConfigurationLock,
    idempotency: createMemoryIdempotencyStore(state, claimCounter),
    outbox: createMemoryOutboxStore(state, scope, clock),
    clock,
    idGenerator,
  };
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
