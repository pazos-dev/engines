import assert from "node:assert/strict";
import { Currency, Money } from "@pazos-dev/money";
import {
  ApplicationError,
  CompanyScope,
  CostingCommands,
  CostingQueries,
  DomainError,
  createMemoryCostingStore,
} from "../../dist/index.js";

export const USD = Currency.create("USD", 2);
export const ARS = Currency.create("ARS", 2);

export function moneyDto(text = "100.00", currency = USD) {
  return Money.fromDecimal(text, currency).toJSON();
}

export function exchangeRateDto(factor = "0.001", from = ARS, to = USD) {
  return { from: from.toJSON(), to: to.toJSON(), factor };
}

export function createEnvironment({ companyId = "company-a" } = {}) {
  let clockTick = 0;
  const baseTime = Date.parse("2026-01-01T00:00:00.000Z");
  const clock = {
    now() {
      clockTick += 1;
      return new Date(baseTime + clockTick * 1000);
    },
  };
  let idSequence = 0;
  const idGenerator = {
    newId() {
      idSequence += 1;
      return `${companyId}-id-${idSequence}`;
    },
  };
  const store = createMemoryCostingStore({ clock, idGenerator });
  const scope = new CompanyScope(companyId);
  const unitOfWork = store.unitOfWork;
  return {
    store,
    scope,
    clock,
    idGenerator,
    unitOfWork,
    commands: {
      setConfig: (dto) => CostingCommands.setMethodConfig(unitOfWork, scope, dto),
      setCurrency: (currency = USD) =>
        CostingCommands.setFunctionalCurrency(unitOfWork, scope, { currency: currency.toJSON() }),
      closePeriod: (dto) => CostingCommands.closePeriod(unitOfWork, scope, dto),
      recordEntry: (dto) => CostingCommands.recordEntry(unitOfWork, scope, dto),
      recordIssue: (dto) => CostingCommands.recordIssue(unitOfWork, scope, dto),
      recordAdjustment: (dto) => CostingCommands.recordAdjustment(unitOfWork, scope, dto),
      recordLoss: (dto) => CostingCommands.recordLoss(unitOfWork, scope, dto),
      recordServiceConsumption: (dto) =>
        CostingCommands.recordServiceConsumption(unitOfWork, scope, dto),
      recordPurchaseReturn: (dto) => CostingCommands.recordPurchaseReturn(unitOfWork, scope, dto),
      recordTransfer: (dto) => CostingCommands.recordTransfer(unitOfWork, scope, dto),
      recordCustomerReturn: (dto) => CostingCommands.recordCustomerReturn(unitOfWork, scope, dto),
    },
    queries: {
      unitCost: (dto) => CostingQueries.unitCost(unitOfWork, scope, dto),
      inventoryValue: (dto) => CostingQueries.inventoryValue(unitOfWork, scope, dto),
      costOfSales: (dto) => CostingQueries.costOfSales(unitOfWork, scope, dto),
      costLayers: (dto) => CostingQueries.costLayers(unitOfWork, scope, dto),
      costAdjustments: (dto) => CostingQueries.costAdjustments(unitOfWork, scope, dto),
      costOutflows: (dto) => CostingQueries.costOutflows(unitOfWork, scope, dto),
      costTransfers: (dto) => CostingQueries.costTransfers(unitOfWork, scope, dto),
    },
  };
}

export async function configure(
  environment,
  { method = "weighted-average", warehouseId = null, currency = USD } = {},
) {
  if (currency !== null) {
    await environment.commands.setCurrency(currency);
  }
  if (method !== null) {
    await environment.commands.setConfig({
      method,
      ...(warehouseId === null ? {} : { warehouseId }),
    });
  }
}

export function entryDto(overrides = {}) {
  return {
    articleId: overrides.articleId ?? "article-1",
    warehouseId: overrides.warehouseId ?? "warehouse-1",
    source: overrides.source ?? {
      kind: "purchase",
      referenceId: overrides.referenceId ?? "purchase-1",
    },
    quantity: overrides.quantity ?? "10",
    documentMoney: overrides.documentMoney ?? moneyDto("1000.00", overrides.currency ?? USD),
    ...(overrides.exchangeRate === undefined ? {} : { exchangeRate: overrides.exchangeRate }),
    occurredAt: overrides.occurredAt ?? "2026-01-01T10:00:00.000Z",
    ...(overrides.idempotencyKey === undefined ? {} : { idempotencyKey: overrides.idempotencyKey }),
  };
}

export function issueDto(overrides = {}) {
  return {
    articleId: overrides.articleId ?? "article-1",
    warehouseId: overrides.warehouseId ?? "warehouse-1",
    source: overrides.source ?? {
      kind: "movement",
      referenceId: overrides.referenceId ?? "sale-1",
    },
    quantity: overrides.quantity ?? "4",
    occurredAt: overrides.occurredAt ?? "2026-01-05T10:00:00.000Z",
    ...(overrides.idempotencyKey === undefined ? {} : { idempotencyKey: overrides.idempotencyKey }),
  };
}

export function adjustmentDto(overrides = {}) {
  const idempotencyKey = overrides.idempotencyKey ?? "adjustment-key-1";
  return {
    articleId: overrides.articleId ?? "article-1",
    warehouseId: overrides.warehouseId ?? "warehouse-1",
    source: overrides.source ?? {
      kind: "manual",
      referenceId:
        overrides.referenceId ??
        (idempotencyKey.length > 0 ? idempotencyKey : "adjustment-source-1"),
    },
    ...(overrides.targetEntryId === undefined ? {} : { targetEntryId: overrides.targetEntryId }),
    amount: overrides.amount ?? moneyDto("100.00", overrides.currency ?? USD),
    reason: overrides.reason ?? "Freight correction",
    occurredAt: overrides.occurredAt ?? "2026-01-15T10:00:00.000Z",
    idempotencyKey,
  };
}

export function outflowDto(overrides = {}) {
  return {
    articleId: overrides.articleId ?? "article-1",
    warehouseId: overrides.warehouseId ?? "warehouse-1",
    source: overrides.source ?? {
      kind: "movement",
      referenceId: overrides.referenceId ?? "outflow-1",
    },
    quantity: overrides.quantity ?? "4",
    occurredAt: overrides.occurredAt ?? "2026-01-05T10:00:00.000Z",
    ...(overrides.targetEntryId === undefined ? {} : { targetEntryId: overrides.targetEntryId }),
    ...(overrides.idempotencyKey === undefined ? {} : { idempotencyKey: overrides.idempotencyKey }),
  };
}

export function transferDto(overrides = {}) {
  return {
    articleId: overrides.articleId ?? "article-1",
    originWarehouseId: overrides.originWarehouseId ?? "warehouse-1",
    destinationWarehouseId: overrides.destinationWarehouseId ?? "warehouse-2",
    source: overrides.source ?? {
      kind: "movement",
      referenceId: overrides.referenceId ?? "transfer-1",
    },
    quantity: overrides.quantity ?? "4",
    occurredAt: overrides.occurredAt ?? "2026-01-10T10:00:00.000Z",
    ...(overrides.idempotencyKey === undefined ? {} : { idempotencyKey: overrides.idempotencyKey }),
  };
}

export async function seedWeightedStock(
  environment,
  { firstAmount = "1000.00", secondAmount = "1500.00", quantity = "10" } = {},
) {
  await configure(environment, { method: "weighted-average" });
  await environment.commands.recordEntry(
    entryDto({
      source: { kind: "purchase", referenceId: "purchase-1" },
      quantity,
      documentMoney: moneyDto(firstAmount),
      occurredAt: "2026-01-01T10:00:00.000Z",
    }),
  );
  await environment.commands.recordEntry(
    entryDto({
      source: { kind: "purchase", referenceId: "purchase-2" },
      quantity,
      documentMoney: moneyDto(secondAmount),
      occurredAt: "2026-01-02T10:00:00.000Z",
    }),
  );
}

export function assertApplicationError(error, name, code) {
  assert.ok(error instanceof ApplicationError, `expected ApplicationError, got ${error?.name}`);
  assert.equal(error.name, name);
  if (code !== undefined) {
    assert.equal(error.code, code);
  }
  return true;
}

export function assertDomainError(error, name) {
  assert.ok(error instanceof DomainError, `expected DomainError, got ${error?.name}`);
  assert.equal(error.name, name);
  return true;
}

export function assertMoney(money, text, currency = USD) {
  assert.deepEqual(money, moneyDto(text, currency));
}
