import type { CurrencyJSON, ExchangeRateJSON, MoneyJSON } from "@pazos-dev/money";
import type {
  AccountKind,
  AccountState,
  AllocationSourceKind,
  CancellationTargetKind,
  KeysetPage,
  ObligationDirection,
  PaymentMethod,
  PaymentState,
  ReceiptState,
  ReconciliationTargetKind,
} from "../../domain/index.js";

export interface RegisterAccountDto {
  readonly kind: string;
  readonly currency: CurrencyJSON;
  readonly accountingReference?: string | null | undefined;
  readonly idempotencyKey: string;
}

export interface CloseAccountDto {
  readonly accountId: string;
  readonly idempotencyKey: string;
}

export interface AccountDto {
  readonly id: string;
  readonly kind: AccountKind;
  readonly currency: CurrencyJSON;
  readonly state: AccountState;
  readonly accountingReference: string | null;
}

export type RegisterAccountResult =
  | { readonly status: "created"; readonly account: AccountDto }
  | { readonly status: "alreadyRecorded"; readonly account: AccountDto };

export type CloseAccountResult =
  | { readonly status: "created"; readonly account: AccountDto }
  | { readonly status: "alreadyRecorded"; readonly account: AccountDto };

export interface RegisterPaymentDto {
  readonly partyId: string;
  readonly accountId?: string | null | undefined;
  readonly method: string;
  readonly date: string;
  readonly amount: MoneyJSON;
  readonly currency?: CurrencyJSON | null | undefined;
  readonly externalReference?: string | null | undefined;
  readonly idempotencyKey: string;
}

export interface PaymentDto {
  readonly id: string;
  readonly partyId: string;
  readonly accountId: string | null;
  readonly method: PaymentMethod;
  readonly date: string;
  readonly amount: MoneyJSON;
  readonly currency: CurrencyJSON;
  readonly externalReference: string | null;
  readonly state: PaymentState;
  readonly idempotencyKey: string;
}

export type RegisterPaymentResult =
  | { readonly status: "created"; readonly payment: PaymentDto }
  | { readonly status: "alreadyRecorded"; readonly payment: PaymentDto };

export interface RegisterReceiptDto {
  readonly partyId: string;
  readonly accountId?: string | null | undefined;
  readonly method: string;
  readonly date: string;
  readonly amount: MoneyJSON;
  readonly currency?: CurrencyJSON | null | undefined;
  readonly externalReference?: string | null | undefined;
  readonly idempotencyKey: string;
}

export interface ReceiptDto {
  readonly id: string;
  readonly partyId: string;
  readonly accountId: string | null;
  readonly method: PaymentMethod;
  readonly date: string;
  readonly amount: MoneyJSON;
  readonly currency: CurrencyJSON;
  readonly externalReference: string | null;
  readonly state: ReceiptState;
  readonly idempotencyKey: string;
}

export type RegisterReceiptResult =
  | { readonly status: "created"; readonly receipt: ReceiptDto }
  | { readonly status: "alreadyRecorded"; readonly receipt: ReceiptDto };

export interface ObligationSnapshotDto {
  readonly id: string;
  readonly partyId: string;
  readonly direction: ObligationDirection;
  readonly documentId?: string | null | undefined;
  readonly installmentId?: string | null | undefined;
  readonly dueDate?: string | null | undefined;
  readonly noteId?: string | null | undefined;
  readonly obligationAmount: MoneyJSON;
  readonly currency?: CurrencyJSON | undefined;
}

export interface RecordAllocationDto {
  readonly paymentId?: string | null | undefined;
  readonly receiptId?: string | null | undefined;
  readonly date: string;
  readonly amount: MoneyJSON;
  readonly obligation: ObligationSnapshotDto;
  readonly exchangeRate?: ExchangeRateJSON | null | undefined;
  readonly idempotencyKey: string;
}

export interface AllocationDto {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly sourceKind: AllocationSourceKind;
  readonly paymentId: string | null;
  readonly receiptId: string | null;
  readonly date: string;
  readonly amount: MoneyJSON;
  readonly appliedAmount: MoneyJSON;
  readonly exchangeRate: ExchangeRateJSON | null;
  readonly obligation: ObligationSnapshotDto;
}

export type RecordAllocationResult =
  | { readonly status: "created"; readonly allocation: AllocationDto }
  | { readonly status: "alreadyRecorded"; readonly allocation: AllocationDto };

export interface CancelMovementDto {
  readonly targetKind: string;
  readonly targetId: string;
  readonly reason: string;
  readonly date: string;
  readonly idempotencyKey: string;
}

export interface CancellationDto {
  readonly id: string;
  readonly targetKind: CancellationTargetKind;
  readonly targetId: string;
  readonly reason: string;
  readonly date: string;
  readonly amount: MoneyJSON;
}

export type CancelMovementResult =
  | { readonly status: "created"; readonly cancellation: CancellationDto }
  | { readonly status: "alreadyRecorded"; readonly cancellation: CancellationDto };

export interface ReconcileMovementDto {
  readonly targetKind: string;
  readonly targetId: string;
  readonly date: string;
  readonly statementReference?: string | null | undefined;
  readonly idempotencyKey: string;
}

export interface ReconciliationDto {
  readonly id: string;
  readonly targetKind: ReconciliationTargetKind;
  readonly targetId: string;
  readonly date: string;
  readonly statementReference: string | null;
}

export type ReconcileMovementResult =
  | { readonly status: "created"; readonly reconciliation: ReconciliationDto }
  | { readonly status: "alreadyRecorded"; readonly reconciliation: ReconciliationDto };

export interface MovementDto {
  readonly kind: "payment" | "receipt";
  readonly id: string;
  readonly partyId: string;
  readonly accountId: string | null;
  readonly method: PaymentMethod;
  readonly date: string;
  readonly amount: MoneyJSON;
  readonly currency: CurrencyJSON;
  readonly externalReference: string | null;
  readonly state: PaymentState | ReceiptState;
}

export interface MovementsQueryDto {
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
}

export type MovementsPageDto = KeysetPage<MovementDto>;

export interface MovementAvailabilityQueryDto {
  readonly kind?: "payment" | "receipt" | undefined;
  readonly partyId?: string | undefined;
  readonly advanceOnly?: boolean | undefined;
}

export interface MovementAvailabilityDto {
  readonly kind: "payment" | "receipt";
  readonly id: string;
  readonly partyId: string;
  readonly date: string;
  readonly currency: CurrencyJSON;
  readonly amount: MoneyJSON;
  readonly availableAmount: MoneyJSON;
  readonly isAdvance: boolean;
  readonly state: PaymentState | ReceiptState;
}

export interface DerivedBalanceQueryDto {
  readonly obligationId: string;
  readonly obligationAmount: MoneyJSON;
  readonly noteAmounts?: readonly MoneyJSON[] | undefined;
}

export interface DerivedBalanceDto {
  readonly obligationId: string;
  readonly balance: MoneyJSON;
}

export interface ReconciliationStatusQueryDto {
  readonly targetKind: string;
  readonly targetId: string;
}

export interface ReconciliationStatusDto {
  readonly targetKind: ReconciliationTargetKind;
  readonly targetId: string;
  readonly reconciled: boolean;
  readonly reconciliation: ReconciliationDto | null;
}
