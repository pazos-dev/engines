import { Currency, Decimal, ExchangeRate, Money } from "@pazos-dev/money";
import type { CurrencyJSON, ExchangeRateJSON, MoneyJSON } from "@pazos-dev/money";
import { AllocationError, ObligationSnapshot } from "../../domain/index.js";
import type {
  Account,
  Allocation,
  Cancellation,
  ObligationDirection,
  Payment,
  Receipt,
  Reconciliation,
} from "../../domain/index.js";
import type {
  AccountDto,
  AllocationDto,
  CancellationDto,
  MovementDto,
  ObligationSnapshotDto,
  PaymentDto,
  ReceiptDto,
  ReconciliationDto,
} from "./dto.js";
import { fieldNullableText, fieldText, requireRecord } from "./mapper-support.js";

export function freezeCurrencyDto(value: CurrencyJSON): CurrencyJSON {
  return Object.freeze({ code: value.code, scale: value.scale });
}

export function freezeMoneyDto(value: MoneyJSON): MoneyJSON {
  return Object.freeze({
    minorUnits: value.minorUnits,
    currency: freezeCurrencyDto(value.currency),
  });
}

export function freezeExchangeRateDto(value: ExchangeRateJSON): ExchangeRateJSON {
  return Object.freeze({
    from: freezeCurrencyDto(value.from),
    to: freezeCurrencyDto(value.to),
    factor: value.factor,
  });
}

export function moneyToDto(money: Money): MoneyJSON {
  return freezeMoneyDto(money.toJSON());
}

export function moneyFromDto(value: unknown): Money {
  return Money.fromJSON(value);
}

export function exchangeRateFromDto(value: unknown): ExchangeRate {
  const record = requireRecord(value, () => AllocationError.invalidExchangeRate());
  const factor = record["factor"];
  if (typeof factor !== "string") {
    throw AllocationError.invalidExchangeRate();
  }
  return ExchangeRate.create({
    from: Currency.fromJSON(record["from"]),
    to: Currency.fromJSON(record["to"]),
    factor: Decimal.fromDecimal(factor),
  });
}

export function accountToDto(account: Account): AccountDto {
  return Object.freeze({
    id: account.id.value,
    kind: account.kind,
    currency: freezeCurrencyDto(account.currency.toJSON()),
    state: account.state,
    accountingReference: account.accountingReference,
  });
}

export function paymentToDto(payment: Payment): PaymentDto {
  return Object.freeze({
    id: payment.id.value,
    partyId: payment.partyId,
    accountId: payment.accountId === null ? null : payment.accountId.value,
    method: payment.method,
    date: payment.date,
    amount: moneyToDto(payment.amount),
    currency: freezeCurrencyDto(payment.currency.toJSON()),
    externalReference: payment.externalReference,
    state: payment.state,
    idempotencyKey: payment.idempotencyKey,
  });
}

export function receiptToDto(receipt: Receipt): ReceiptDto {
  return Object.freeze({
    id: receipt.id.value,
    partyId: receipt.partyId,
    accountId: receipt.accountId === null ? null : receipt.accountId.value,
    method: receipt.method,
    date: receipt.date,
    amount: moneyToDto(receipt.amount),
    currency: freezeCurrencyDto(receipt.currency.toJSON()),
    externalReference: receipt.externalReference,
    state: receipt.state,
    idempotencyKey: receipt.idempotencyKey,
  });
}

export function obligationToDto(obligation: ObligationSnapshot): ObligationSnapshotDto {
  return Object.freeze({
    id: obligation.id,
    partyId: obligation.partyId,
    direction: obligation.direction,
    documentId: obligation.documentId,
    installmentId: obligation.installmentId,
    dueDate: obligation.dueDate,
    noteId: obligation.noteId,
    obligationAmount: moneyToDto(obligation.obligationAmount),
    currency: freezeCurrencyDto(obligation.currency.toJSON()),
  });
}

export function obligationFromDto(value: unknown): ObligationSnapshot {
  const record = requireRecord(value, () => AllocationError.invalidObligation());
  const currencyValue = record["currency"];
  return new ObligationSnapshot({
    id: fieldText(record, "id", () => AllocationError.invalidObligationId()),
    partyId: fieldText(record, "partyId", () => AllocationError.invalidObligationPartyId()),
    direction: obligationDirectionFromDto(record["direction"]),
    documentId: fieldNullableText(record, "documentId", () =>
      AllocationError.invalidObligationDocumentId(),
    ),
    installmentId: fieldNullableText(record, "installmentId", () =>
      AllocationError.invalidObligationInstallmentId(),
    ),
    dueDate: fieldNullableText(record, "dueDate", () => AllocationError.invalidObligationDueDate()),
    noteId: fieldNullableText(record, "noteId", () => AllocationError.invalidObligationNoteId()),
    obligationAmount: Money.fromJSON(record["obligationAmount"]),
    ...(currencyValue === undefined || currencyValue === null
      ? {}
      : { currency: Currency.fromJSON(currencyValue) }),
  });
}

function obligationDirectionFromDto(value: unknown): ObligationDirection {
  if (value === "receivable" || value === "payable") {
    return value;
  }
  throw AllocationError.invalidObligationDirection();
}

export function allocationToDto(allocation: Allocation): AllocationDto {
  return Object.freeze({
    id: allocation.id.value,
    idempotencyKey: allocation.idempotencyKey,
    sourceKind: allocation.sourceKind,
    paymentId: allocation.paymentId === null ? null : allocation.paymentId.value,
    receiptId: allocation.receiptId === null ? null : allocation.receiptId.value,
    date: allocation.date,
    amount: moneyToDto(allocation.amount),
    appliedAmount: moneyToDto(allocation.appliedAmount),
    exchangeRate:
      allocation.exchangeRate === null
        ? null
        : freezeExchangeRateDto(allocation.exchangeRate.toJSON()),
    obligation: obligationToDto(allocation.obligation),
  });
}

export function cancellationToDto(cancellation: Cancellation): CancellationDto {
  return Object.freeze({
    id: cancellation.id.value,
    targetKind: cancellation.targetKind,
    targetId: cancellation.targetId,
    reason: cancellation.reason,
    date: cancellation.date,
    amount: moneyToDto(cancellation.amount),
  });
}

export function reconciliationToDto(reconciliation: Reconciliation): ReconciliationDto {
  return Object.freeze({
    id: reconciliation.id.value,
    targetKind: reconciliation.targetKind,
    targetId: reconciliation.targetId,
    date: reconciliation.date,
    statementReference: reconciliation.statementReference,
  });
}

export function movementToDto(
  kind: "payment" | "receipt",
  movement: Payment | Receipt,
  state: MovementDto["state"] = movement.state,
): MovementDto {
  return Object.freeze({
    kind,
    id: movement.id.value,
    partyId: movement.partyId,
    accountId: movement.accountId === null ? null : movement.accountId.value,
    method: movement.method,
    date: movement.date,
    amount: moneyToDto(movement.amount),
    currency: freezeCurrencyDto(movement.currency.toJSON()),
    externalReference: movement.externalReference,
    state,
  });
}
