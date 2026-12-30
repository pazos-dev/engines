import type {
  Account,
  Allocation,
  Cancellation,
  CompanyScope,
  Payment,
  Receipt,
  Reconciliation,
} from "../../domain/index.js";
import type { OutboxMessage } from "../shared/index.js";
import { moneyToDto } from "./mappers.js";

export const TREASURY_PRODUCER = "treasury";
export const ACCOUNT_REGISTERED_TOPIC = "treasury.account-registered";
export const ACCOUNT_CLOSED_TOPIC = "treasury.account-closed";
export const MOVEMENT_REGISTERED_TOPIC = "treasury.movement-registered";
export const ALLOCATION_RECORDED_TOPIC = "treasury.allocation-recorded";
export const MOVEMENT_CANCELLED_TOPIC = "treasury.movement-cancelled";
export const MOVEMENT_RECONCILED_TOPIC = "treasury.movement-reconciled";

const PAYLOAD_VERSION = 1;

export function buildAccountRegisteredMessage(
  scope: CompanyScope,
  account: Account,
): OutboxMessage {
  const messageId = `account:${account.id.value}:registered`;
  return {
    producer: TREASURY_PRODUCER,
    messageId,
    topic: ACCOUNT_REGISTERED_TOPIC,
    companyId: scope.companyId,
    aggregateId: account.id.value,
    idempotencyKey: messageId,
    payloadVersion: PAYLOAD_VERSION,
    payload: {
      payloadVersion: PAYLOAD_VERSION,
      accountId: account.id.value,
      kind: account.kind,
      currency: account.currency.toJSON(),
      state: account.state,
      accountingReference: account.accountingReference,
    },
  };
}

export function buildAccountClosedMessage(scope: CompanyScope, account: Account): OutboxMessage {
  const messageId = `account:${account.id.value}:closed`;
  return {
    producer: TREASURY_PRODUCER,
    messageId,
    topic: ACCOUNT_CLOSED_TOPIC,
    companyId: scope.companyId,
    aggregateId: account.id.value,
    idempotencyKey: messageId,
    payloadVersion: PAYLOAD_VERSION,
    payload: {
      payloadVersion: PAYLOAD_VERSION,
      accountId: account.id.value,
      kind: account.kind,
      currency: account.currency.toJSON(),
      state: account.state,
      accountingReference: account.accountingReference,
    },
  };
}

export function buildMovementRegisteredMessage(
  scope: CompanyScope,
  kind: "payment" | "receipt",
  movement: Payment | Receipt,
): OutboxMessage {
  const messageId = `movement:${kind}:${movement.id.value}:registered`;
  return {
    producer: TREASURY_PRODUCER,
    messageId,
    topic: MOVEMENT_REGISTERED_TOPIC,
    companyId: scope.companyId,
    aggregateId: movement.id.value,
    idempotencyKey: messageId,
    payloadVersion: PAYLOAD_VERSION,
    payload: {
      payloadVersion: PAYLOAD_VERSION,
      kind,
      movementId: movement.id.value,
      partyId: movement.partyId,
      accountId: movement.accountId === null ? null : movement.accountId.value,
      method: movement.method,
      date: movement.date,
      amount: moneyToDto(movement.amount),
      currency: movement.currency.toJSON(),
      externalReference: movement.externalReference,
      state: movement.state,
    },
  };
}

export function buildAllocationRecordedMessage(
  scope: CompanyScope,
  allocation: Allocation,
): OutboxMessage {
  const messageId = `allocation:${allocation.id.value}:recorded`;
  return {
    producer: TREASURY_PRODUCER,
    messageId,
    topic: ALLOCATION_RECORDED_TOPIC,
    companyId: scope.companyId,
    aggregateId: allocation.id.value,
    idempotencyKey: messageId,
    payloadVersion: PAYLOAD_VERSION,
    payload: {
      payloadVersion: PAYLOAD_VERSION,
      allocationId: allocation.id.value,
      sourceKind: allocation.sourceKind,
      paymentId: allocation.paymentId === null ? null : allocation.paymentId.value,
      receiptId: allocation.receiptId === null ? null : allocation.receiptId.value,
      date: allocation.date,
      amount: moneyToDto(allocation.amount),
      appliedAmount: moneyToDto(allocation.appliedAmount),
      exchangeRate:
        allocation.exchangeRate === null
          ? null
          : {
              from: allocation.exchangeRate.from.toJSON(),
              to: allocation.exchangeRate.to.toJSON(),
              factor: allocation.exchangeRate.factor.toDecimal(),
            },
      obligation: {
        id: allocation.obligation.id,
        partyId: allocation.obligation.partyId,
        direction: allocation.obligation.direction,
        documentId: allocation.obligation.documentId,
        installmentId: allocation.obligation.installmentId,
        dueDate: allocation.obligation.dueDate,
        noteId: allocation.obligation.noteId,
        obligationAmount: moneyToDto(allocation.obligation.obligationAmount),
      },
    },
  };
}

export function buildMovementCancelledMessage(
  scope: CompanyScope,
  cancellation: Cancellation,
): OutboxMessage {
  const messageId = `cancellation:${cancellation.id.value}:recorded`;
  return {
    producer: TREASURY_PRODUCER,
    messageId,
    topic: MOVEMENT_CANCELLED_TOPIC,
    companyId: scope.companyId,
    aggregateId: cancellation.id.value,
    idempotencyKey: messageId,
    payloadVersion: PAYLOAD_VERSION,
    payload: {
      payloadVersion: PAYLOAD_VERSION,
      cancellationId: cancellation.id.value,
      targetKind: cancellation.targetKind,
      targetId: cancellation.targetId,
      reason: cancellation.reason,
      date: cancellation.date,
      amount: moneyToDto(cancellation.amount),
    },
  };
}

export function buildMovementReconciledMessage(
  scope: CompanyScope,
  reconciliation: Reconciliation,
): OutboxMessage {
  const messageId = `reconciliation:${reconciliation.id.value}:recorded`;
  return {
    producer: TREASURY_PRODUCER,
    messageId,
    topic: MOVEMENT_RECONCILED_TOPIC,
    companyId: scope.companyId,
    aggregateId: reconciliation.id.value,
    idempotencyKey: messageId,
    payloadVersion: PAYLOAD_VERSION,
    payload: {
      payloadVersion: PAYLOAD_VERSION,
      reconciliationId: reconciliation.id.value,
      targetKind: reconciliation.targetKind,
      targetId: reconciliation.targetId,
      date: reconciliation.date,
      statementReference: reconciliation.statementReference,
    },
  };
}
