import { Currency } from "@pazos-dev/money";
import type { ExchangeRate, Money } from "@pazos-dev/money";
import {
  AccountId,
  AllocationError,
  CancellationRules,
  IdempotencyError,
  IdempotencyRules,
  PaymentId,
  ReceiptId,
  ReconciliationRules,
} from "../../domain/index.js";
import type {
  Allocation,
  CancellationTargetKind,
  ObligationSnapshot,
  Payment,
  Receipt,
  ReconciliationTargetKind,
} from "../../domain/index.js";
import { canonicalJson, sha256Hex } from "../shared/idempotency/fingerprint.js";
import type {
  CancelMovementDto,
  CloseAccountDto,
  RecordAllocationDto,
  ReconcileMovementDto,
  RegisterAccountDto,
  RegisterPaymentDto,
  RegisterReceiptDto,
} from "./dto.js";
import { SettlementApplicationError } from "./errors.js";
import { exchangeRateFromDto, moneyFromDto, obligationFromDto } from "./mappers.js";

export interface ParsedAccountInput {
  readonly kind: string;
  readonly currency: Currency;
  readonly accountingReference: string | null;
  readonly idempotencyKey: string;
}

export interface ParsedCloseAccountInput {
  readonly accountId: AccountId;
  readonly idempotencyKey: string;
}

export interface ParsedMovementInput {
  readonly kind: "payment" | "receipt";
  readonly partyId: string;
  readonly accountId: string | null;
  readonly method: string;
  readonly date: string;
  readonly amount: Money;
  readonly currency: Currency | undefined;
  readonly externalReference: string | null;
  readonly idempotencyKey: string;
}

export interface ParsedAllocationInput {
  readonly paymentId: string | null;
  readonly receiptId: string | null;
  readonly date: string;
  readonly amount: Money;
  readonly obligation: ObligationSnapshot;
  readonly exchangeRate: ExchangeRate | null;
  readonly idempotencyKey: string;
}

export interface ParsedCancellationInput {
  readonly targetKind: CancellationTargetKind;
  readonly targetId: string;
  readonly reason: string;
  readonly date: string;
  readonly idempotencyKey: string;
}

export interface ParsedReconciliationInput {
  readonly targetKind: ReconciliationTargetKind;
  readonly targetId: string;
  readonly date: string;
  readonly statementReference: string | null;
  readonly idempotencyKey: string;
}

export function requireCommandObject(value: unknown): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw SettlementApplicationError.invalidCommand("command input must be an object");
  }
}

export function requiredIdempotencyKey(value: unknown): string {
  if (!IdempotencyRules.isKey(value)) {
    throw IdempotencyError.invalidKey();
  }
  return value;
}

export function parseAccountInput(dto: RegisterAccountDto): ParsedAccountInput {
  requireCommandObject(dto);
  return {
    kind: dto.kind,
    currency: Currency.fromJSON(dto.currency),
    accountingReference: dto.accountingReference ?? null,
    idempotencyKey: requiredIdempotencyKey(dto.idempotencyKey),
  };
}

export function parseCloseAccountInput(dto: CloseAccountDto): ParsedCloseAccountInput {
  requireCommandObject(dto);
  return {
    accountId: new AccountId(dto.accountId),
    idempotencyKey: requiredIdempotencyKey(dto.idempotencyKey),
  };
}

export function parseMovementInput(
  dto: RegisterPaymentDto | RegisterReceiptDto,
  kind: "payment" | "receipt",
): ParsedMovementInput {
  requireCommandObject(dto);
  return {
    kind,
    partyId: dto.partyId,
    accountId: dto.accountId ?? null,
    method: dto.method,
    date: dto.date,
    amount: moneyFromDto(dto.amount),
    currency:
      dto.currency === undefined || dto.currency === null
        ? undefined
        : Currency.fromJSON(dto.currency),
    externalReference: dto.externalReference ?? null,
    idempotencyKey: requiredIdempotencyKey(dto.idempotencyKey),
  };
}

export function parseAllocationInput(dto: RecordAllocationDto): ParsedAllocationInput {
  requireCommandObject(dto);
  const idempotencyKey = requiredIdempotencyKey(dto.idempotencyKey);
  const paymentId = dto.paymentId ?? null;
  const receiptId = dto.receiptId ?? null;
  if (paymentId !== null && receiptId !== null) {
    throw AllocationError.ambiguousSource();
  }
  if (paymentId === null && receiptId === null) {
    throw AllocationError.missingSource();
  }
  return {
    paymentId,
    receiptId,
    date: dto.date,
    amount: moneyFromDto(dto.amount),
    obligation: obligationFromDto(dto.obligation),
    exchangeRate:
      dto.exchangeRate === undefined || dto.exchangeRate === null
        ? null
        : exchangeRateFromDto(dto.exchangeRate),
    idempotencyKey,
  };
}

export function parseCancellationInput(dto: CancelMovementDto): ParsedCancellationInput {
  requireCommandObject(dto);
  return {
    targetKind: CancellationRules.targetKind(dto.targetKind),
    targetId: CancellationRules.targetId(dto.targetId),
    reason: CancellationRules.reason(dto.reason),
    date: CancellationRules.date(dto.date),
    idempotencyKey: requiredIdempotencyKey(dto.idempotencyKey),
  };
}

export function parseReconciliationInput(dto: ReconcileMovementDto): ParsedReconciliationInput {
  requireCommandObject(dto);
  return {
    targetKind: ReconciliationRules.targetKind(dto.targetKind),
    targetId: ReconciliationRules.targetId(dto.targetId),
    date: ReconciliationRules.date(dto.date),
    statementReference: ReconciliationRules.statementReference(dto.statementReference),
    idempotencyKey: requiredIdempotencyKey(dto.idempotencyKey),
  };
}

export function accountFingerprint(input: ParsedAccountInput): string {
  return sha256Hex(
    canonicalJson({
      kind: input.kind,
      currency: input.currency.toJSON(),
      accountingReference: input.accountingReference,
    }),
  );
}

export function closeAccountFingerprint(input: ParsedCloseAccountInput): string {
  return sha256Hex(canonicalJson({ accountId: input.accountId.value }));
}

export function movementFingerprint(input: ParsedMovementInput): string {
  return sha256Hex(
    canonicalJson({
      kind: input.kind,
      partyId: input.partyId,
      accountId: input.accountId,
      method: input.method,
      date: input.date,
      amount: input.amount.toJSON(),
      externalReference: input.externalReference,
    }),
  );
}

export function allocationFingerprint(input: ParsedAllocationInput): string {
  return sha256Hex(
    canonicalJson({
      paymentId: input.paymentId,
      receiptId: input.receiptId,
      date: input.date,
      amount: input.amount.toJSON(),
      obligation: {
        id: input.obligation.id,
        partyId: input.obligation.partyId,
        direction: input.obligation.direction,
        documentId: input.obligation.documentId,
        installmentId: input.obligation.installmentId,
        dueDate: input.obligation.dueDate,
        noteId: input.obligation.noteId,
        obligationAmount: input.obligation.obligationAmount.toJSON(),
        currency: input.obligation.currency.toJSON(),
      },
      exchangeRate: input.exchangeRate?.toJSON() ?? null,
    }),
  );
}

export function cancellationFingerprint(input: ParsedCancellationInput): string {
  return sha256Hex(
    canonicalJson({
      targetKind: input.targetKind,
      targetId: input.targetId,
      reason: input.reason,
      date: input.date,
    }),
  );
}

export function reconciliationFingerprint(input: ParsedReconciliationInput): string {
  return sha256Hex(
    canonicalJson({
      targetKind: input.targetKind,
      targetId: input.targetId,
      date: input.date,
      statementReference: input.statementReference,
    }),
  );
}

export function sameMovementRecord(
  existing: Payment | Receipt,
  candidate: Payment | Receipt,
): boolean {
  return (
    existing.partyId === candidate.partyId &&
    sameAccountId(existing.accountId, candidate.accountId) &&
    existing.method === candidate.method &&
    existing.date === candidate.date &&
    existing.amount.equals(candidate.amount) &&
    existing.currency.equals(candidate.currency) &&
    existing.externalReference === candidate.externalReference &&
    existing.state === candidate.state &&
    existing.idempotencyKey === candidate.idempotencyKey
  );
}

export function sameAllocationRecord(existing: Allocation, candidate: Allocation): boolean {
  return (
    existing.sourceKind === candidate.sourceKind &&
    samePaymentId(existing.paymentId, candidate.paymentId) &&
    sameReceiptId(existing.receiptId, candidate.receiptId) &&
    existing.date === candidate.date &&
    existing.amount.equals(candidate.amount) &&
    existing.appliedAmount.equals(candidate.appliedAmount) &&
    sameExchangeRate(existing.exchangeRate, candidate.exchangeRate) &&
    existing.obligation.equals(candidate.obligation)
  );
}

export function paymentIdFromText(value: string): PaymentId {
  return new PaymentId(value);
}

export function receiptIdFromText(value: string): ReceiptId {
  return new ReceiptId(value);
}

function sameAccountId(left: AccountId | null, right: AccountId | null): boolean {
  if (left === null || right === null) return left === right;
  return left.equals(right);
}

function samePaymentId(left: PaymentId | null, right: PaymentId | null): boolean {
  if (left === null || right === null) return left === right;
  return left.equals(right);
}

function sameReceiptId(left: ReceiptId | null, right: ReceiptId | null): boolean {
  if (left === null || right === null) return left === right;
  return left.equals(right);
}

function sameExchangeRate(left: ExchangeRate | null, right: ExchangeRate | null): boolean {
  if (left === null || right === null) return left === right;
  return left.equals(right);
}
