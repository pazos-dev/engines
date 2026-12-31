import { CompanyScope } from "../../domain/index.js";
import type {
  AccountRepository,
  AllocationRepository,
  CancellationRepository,
  PaymentRepository,
  ReceiptRepository,
  ReconciliationRepository,
  SettlementTransaction,
  SettlementUnitOfWork,
} from "../../application/settlement/index.js";
import type { Clock, IdGenerator, StoredOutboxMessage } from "../../application/shared/index.js";
import { createMemoryIdempotencyStore } from "./memory-idempotency.js";
import type { ClaimCounter } from "./memory-idempotency.js";
import { createMemoryOutboxStore } from "./memory-outbox.js";
import { cloneCompanyState, cloneStoredOutboxMessage, emptyCompanyState } from "./memory-state.js";
import type { MemoryCompanyState } from "./memory-state.js";

export interface MemorySettlementStoreOptions {
  readonly clock?: Clock | undefined;
  readonly idGenerator?: IdGenerator | undefined;
}

export interface MemorySettlementStore {
  readonly unitOfWork: SettlementUnitOfWork;
  listOutboxMessages(scope: CompanyScope): readonly StoredOutboxMessage[];
}

/** Adaptador en memoria: una transaccion por ejecucion serializada y estado por empresa. */
export function createMemorySettlementStore(
  options: MemorySettlementStoreOptions = {},
): MemorySettlementStore {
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

  function run<T>(
    scope: CompanyScope,
    work: (tx: SettlementTransaction) => Promise<T>,
  ): Promise<T> {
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
  }

  const unitOfWork: SettlementUnitOfWork = {
    run,
    runRead: run,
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
): SettlementTransaction {
  const accounts: AccountRepository = {
    async insert(account) {
      const existing = state.accounts.get(account.id.value);
      if (existing !== undefined) {
        return { status: "idTaken", account: existing };
      }
      state.accounts.set(account.id.value, account);
      return { status: "inserted" };
    },
    async findById(id) {
      return state.accounts.get(id.value) ?? null;
    },
    async update(account) {
      if (!state.accounts.has(account.id.value)) return false;
      state.accounts.set(account.id.value, account);
      return true;
    },
  };

  const payments: PaymentRepository = {
    async insert(payment) {
      for (const existing of state.payments.values()) {
        if (existing.idempotencyKey === payment.idempotencyKey) {
          return { status: "alreadyRecorded", payment: existing };
        }
      }
      const byId = state.payments.get(payment.id.value);
      if (byId !== undefined) {
        return { status: "idTaken", payment: byId };
      }
      state.payments.set(payment.id.value, payment);
      return { status: "inserted" };
    },
    async findById(id) {
      return state.payments.get(id.value) ?? null;
    },
    async list() {
      return [...state.payments.values()];
    },
  };

  const receipts: ReceiptRepository = {
    async insert(receipt) {
      for (const existing of state.receipts.values()) {
        if (existing.idempotencyKey === receipt.idempotencyKey) {
          return { status: "alreadyRecorded", receipt: existing };
        }
      }
      const byId = state.receipts.get(receipt.id.value);
      if (byId !== undefined) {
        return { status: "idTaken", receipt: byId };
      }
      state.receipts.set(receipt.id.value, receipt);
      return { status: "inserted" };
    },
    async findById(id) {
      return state.receipts.get(id.value) ?? null;
    },
    async list() {
      return [...state.receipts.values()];
    },
  };

  const allocations: AllocationRepository = {
    async insert(allocation) {
      for (const existing of state.allocations.values()) {
        if (existing.idempotencyKey === allocation.idempotencyKey) {
          return { status: "alreadyRecorded", allocation: existing };
        }
      }
      const byId = state.allocations.get(allocation.id.value);
      if (byId !== undefined) {
        return { status: "idTaken", allocation: byId };
      }
      state.allocations.set(allocation.id.value, allocation);
      return { status: "inserted" };
    },
    async findById(id) {
      return state.allocations.get(id.value) ?? null;
    },
    async listByPayment(paymentId) {
      return [...state.allocations.values()].filter(
        (allocation) =>
          allocation.sourceKind === "payment" &&
          allocation.paymentId !== null &&
          allocation.paymentId.equals(paymentId),
      );
    },
    async listByReceipt(receiptId) {
      return [...state.allocations.values()].filter(
        (allocation) =>
          allocation.sourceKind === "receipt" &&
          allocation.receiptId !== null &&
          allocation.receiptId.equals(receiptId),
      );
    },
    async listByObligation(obligationId) {
      return [...state.allocations.values()].filter(
        (allocation) => allocation.obligation.id === obligationId,
      );
    },
    async list() {
      return [...state.allocations.values()];
    },
  };

  const cancellations: CancellationRepository = {
    async insert(cancellation) {
      const existing = state.cancellations.get(cancellation.id.value);
      if (existing !== undefined) {
        return { status: "idTaken", cancellation: existing };
      }
      state.cancellations.set(cancellation.id.value, cancellation);
      return { status: "inserted" };
    },
    async listByTarget(targetKind, targetId) {
      return [...state.cancellations.values()].filter(
        (cancellation) =>
          cancellation.targetKind === targetKind && cancellation.targetId === targetId,
      );
    },
    async list() {
      return [...state.cancellations.values()];
    },
  };

  const reconciliations: ReconciliationRepository = {
    async insert(reconciliation) {
      const existing = state.reconciliations.get(reconciliation.id.value);
      if (existing !== undefined) {
        return { status: "idTaken", reconciliation: existing };
      }
      state.reconciliations.set(reconciliation.id.value, reconciliation);
      return { status: "inserted" };
    },
    async listByTarget(targetKind, targetId) {
      return [...state.reconciliations.values()].filter(
        (reconciliation) =>
          reconciliation.targetKind === targetKind && reconciliation.targetId === targetId,
      );
    },
  };

  return {
    accounts,
    payments,
    receipts,
    allocations,
    cancellations,
    reconciliations,
    idempotency: createMemoryIdempotencyStore(state, claimCounter),
    outbox: createMemoryOutboxStore(state, scope, clock),
    clock,
    idGenerator,
  };
}
