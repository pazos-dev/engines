import type {
  Account,
  AccountId,
  Allocation,
  AllocationId,
  Cancellation,
  CancellationTargetKind,
  CompanyScope,
  Payment,
  PaymentId,
  Receipt,
  ReceiptId,
  Reconciliation,
  ReconciliationTargetKind,
} from "../../domain/index.js";
import type { Clock, IdGenerator, IdempotencyStore, OutboxStore } from "../shared/index.js";

export type AccountInsertion =
  { readonly status: "inserted" } | { readonly status: "idTaken"; readonly account: Account };

export interface AccountRepository {
  insert(account: Account): Promise<AccountInsertion>;
  findById(id: AccountId): Promise<Account | null>;
  update(account: Account): Promise<boolean>;
}

export type PaymentInsertion =
  | { readonly status: "inserted" }
  | { readonly status: "alreadyRecorded"; readonly payment: Payment }
  | { readonly status: "idTaken"; readonly payment: Payment };

export interface PaymentRepository {
  insert(payment: Payment): Promise<PaymentInsertion>;
  findById(id: PaymentId): Promise<Payment | null>;
  list(): Promise<readonly Payment[]>;
}

export type ReceiptInsertion =
  | { readonly status: "inserted" }
  | { readonly status: "alreadyRecorded"; readonly receipt: Receipt }
  | { readonly status: "idTaken"; readonly receipt: Receipt };

export interface ReceiptRepository {
  insert(receipt: Receipt): Promise<ReceiptInsertion>;
  findById(id: ReceiptId): Promise<Receipt | null>;
  list(): Promise<readonly Receipt[]>;
}

export type AllocationInsertion =
  | { readonly status: "inserted" }
  | { readonly status: "alreadyRecorded"; readonly allocation: Allocation }
  | { readonly status: "idTaken"; readonly allocation: Allocation };

export interface AllocationRepository {
  insert(allocation: Allocation): Promise<AllocationInsertion>;
  findById(id: AllocationId): Promise<Allocation | null>;
  listByPayment(paymentId: PaymentId): Promise<readonly Allocation[]>;
  listByReceipt(receiptId: ReceiptId): Promise<readonly Allocation[]>;
  listByObligation(obligationId: string): Promise<readonly Allocation[]>;
  list(): Promise<readonly Allocation[]>;
}

export type CancellationInsertion =
  | { readonly status: "inserted" }
  | { readonly status: "idTaken"; readonly cancellation: Cancellation };

export interface CancellationRepository {
  insert(cancellation: Cancellation): Promise<CancellationInsertion>;
  listByTarget(
    targetKind: CancellationTargetKind,
    targetId: string,
  ): Promise<readonly Cancellation[]>;
  list(): Promise<readonly Cancellation[]>;
}

export type ReconciliationInsertion =
  | { readonly status: "inserted" }
  | { readonly status: "idTaken"; readonly reconciliation: Reconciliation };

export interface ReconciliationRepository {
  insert(reconciliation: Reconciliation): Promise<ReconciliationInsertion>;
  listByTarget(
    targetKind: ReconciliationTargetKind,
    targetId: string,
  ): Promise<readonly Reconciliation[]>;
}

/** Todo lo que una unidad de trabajo de settlement expone ya acotado por empresa y transaccion. */
export interface SettlementTransaction {
  readonly accounts: AccountRepository;
  readonly payments: PaymentRepository;
  readonly receipts: ReceiptRepository;
  readonly allocations: AllocationRepository;
  readonly cancellations: CancellationRepository;
  readonly reconciliations: ReconciliationRepository;
  readonly idempotency: IdempotencyStore;
  readonly outbox: OutboxStore;
  readonly clock: Clock;
  readonly idGenerator: IdGenerator;
}

/** Unidad de trabajo que ejecuta hecho, idempotencia y outbox en una sola transaccion. */
export interface SettlementUnitOfWork {
  run<T>(scope: CompanyScope, work: (tx: SettlementTransaction) => Promise<T>): Promise<T>;
  runRead<T>(scope: CompanyScope, work: (tx: SettlementTransaction) => Promise<T>): Promise<T>;
}
