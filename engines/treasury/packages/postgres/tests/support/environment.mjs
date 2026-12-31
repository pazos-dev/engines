import {
  CompanyScope,
  Currency,
  Money,
  SettlementCommands,
  SettlementQueries,
  createMemorySettlementStore,
} from "@pazos-dev/treasury-core";

import { PgSession, TreasuryDb } from "../../dist/index.js";

export const USD = Currency.create("USD", 2);
export const UYU = Currency.create("UYU", 2);

export function moneyDto(text = "100.00", currency = UYU) {
  return Money.fromDecimal(text, currency).toJSON();
}

export function rateDto(factor, from = USD, to = UYU) {
  return { from: from.toJSON(), to: to.toJSON(), factor };
}

export function accountDto(overrides = {}) {
  return {
    kind: overrides.kind ?? "cash",
    currency: overrides.currency ?? USD.toJSON(),
    ...(overrides.accountingReference === undefined
      ? {}
      : { accountingReference: overrides.accountingReference }),
    idempotencyKey: overrides.idempotencyKey ?? "account-key-1",
  };
}

export function movementDto(overrides = {}) {
  return {
    partyId: overrides.partyId ?? "party-1",
    method: overrides.method ?? "transfer",
    date: overrides.date ?? "2026-01-15",
    amount: overrides.amount ?? moneyDto("100.00", USD),
    ...(overrides.accountId === undefined ? {} : { accountId: overrides.accountId }),
    ...(overrides.currency === undefined ? {} : { currency: overrides.currency }),
    ...(overrides.externalReference === undefined
      ? {}
      : { externalReference: overrides.externalReference }),
    idempotencyKey: overrides.idempotencyKey ?? "movement-key-1",
  };
}

export function obligationDto(overrides = {}) {
  return {
    id: overrides.id ?? "obligation-1",
    partyId: overrides.partyId ?? "party-1",
    direction: overrides.direction ?? "payable",
    ...(overrides.documentId === undefined ? {} : { documentId: overrides.documentId }),
    ...(overrides.installmentId === undefined ? {} : { installmentId: overrides.installmentId }),
    ...(overrides.dueDate === undefined ? {} : { dueDate: overrides.dueDate }),
    ...(overrides.noteId === undefined ? {} : { noteId: overrides.noteId }),
    obligationAmount: overrides.obligationAmount ?? moneyDto("1000.00", UYU),
    ...(overrides.currency === undefined ? {} : { currency: overrides.currency }),
  };
}

export function allocationDto(overrides = {}) {
  return {
    ...(overrides.paymentId === undefined ? {} : { paymentId: overrides.paymentId }),
    ...(overrides.receiptId === undefined ? {} : { receiptId: overrides.receiptId }),
    date: overrides.date ?? "2026-01-16",
    amount: overrides.amount ?? moneyDto("10.00", USD),
    obligation: overrides.obligation ?? obligationDto(),
    ...(overrides.exchangeRate === undefined ? {} : { exchangeRate: overrides.exchangeRate }),
    idempotencyKey: overrides.idempotencyKey ?? "allocation-key-1",
  };
}

export function cancellationDto(overrides = {}) {
  return {
    targetKind: overrides.targetKind ?? "allocation",
    targetId: overrides.targetId ?? "allocation-1",
    reason: overrides.reason ?? "duplicate entry",
    date: overrides.date ?? "2026-01-18",
    idempotencyKey: overrides.idempotencyKey ?? "cancellation-key-1",
  };
}

export function reconciliationDto(overrides = {}) {
  return {
    targetKind: overrides.targetKind ?? "payment",
    targetId: overrides.targetId ?? "payment-1",
    date: overrides.date ?? "2026-01-20",
    ...(overrides.statementReference === undefined
      ? {}
      : { statementReference: overrides.statementReference }),
    idempotencyKey: overrides.idempotencyKey ?? "reconciliation-key-1",
  };
}

export function deterministicDependencies(prefix) {
  let tick = 0;
  let nextId = 0;
  const baseTime = Date.parse("2026-01-01T00:00:00.000Z");
  return {
    clock: {
      now() {
        tick += 1;
        return new Date(baseTime + tick * 1000);
      },
    },
    idGenerator: {
      newId() {
        nextId += 1;
        return `${prefix}-id-${nextId}`;
      },
    },
  };
}

function clientFor(unitOfWork, scope) {
  return {
    scope,
    commands: {
      registerAccount: (dto) => SettlementCommands.registerAccount(unitOfWork, scope, dto),
      closeAccount: (dto) => SettlementCommands.closeAccount(unitOfWork, scope, dto),
      registerPayment: (dto) => SettlementCommands.registerPayment(unitOfWork, scope, dto),
      registerReceipt: (dto) => SettlementCommands.registerReceipt(unitOfWork, scope, dto),
      recordAllocation: (dto) => SettlementCommands.recordAllocation(unitOfWork, scope, dto),
      cancelMovement: (dto) => SettlementCommands.cancelMovement(unitOfWork, scope, dto),
      reconcileMovement: (dto) => SettlementCommands.reconcileMovement(unitOfWork, scope, dto),
    },
    queries: {
      derivedBalance: (query) => SettlementQueries.derivedBalance(unitOfWork, scope, query),
      movements: (query) => SettlementQueries.movements(unitOfWork, scope, query),
      movementAvailability: (query) =>
        SettlementQueries.movementAvailability(unitOfWork, scope, query),
      reconciliationStatus: (query) =>
        SettlementQueries.reconciliationStatus(unitOfWork, scope, query),
    },
  };
}

export function createMemoryEnvironment({ companyId = "company-a" } = {}) {
  const dependencies = deterministicDependencies(companyId);
  const store = createMemorySettlementStore(dependencies);
  const scope = new CompanyScope(companyId);
  return {
    store,
    scope,
    unitOfWork: store.unitOfWork,
    ...clientFor(store.unitOfWork, scope),
    clientFor: (otherScope) => clientFor(store.unitOfWork, otherScope),
  };
}

export function createPostgresEnvironment(app, { companyId = "company-a" } = {}) {
  const dependencies = deterministicDependencies(companyId);
  const session = new PgSession(app);
  const db = TreasuryDb.fromSession(session, dependencies);
  const scope = new CompanyScope(companyId);
  return {
    db,
    session,
    scope,
    unitOfWork: db.unitOfWork,
    ...clientFor(db.unitOfWork, scope),
    clientFor: (otherScope) => clientFor(db.unitOfWork, otherScope),
  };
}
