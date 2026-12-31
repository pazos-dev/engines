import {
  CompanyScope,
  CostingCommands,
  CostingQueries,
  createMemoryCostingStore,
} from "@pazos-dev/valuation-core";

import { withCompanyClient } from "./database.mjs";

export const USD = Object.freeze({ code: "USD", scale: 2 });
export const ARS = Object.freeze({ code: "ARS", scale: 2 });

export function money(amount, currency = USD) {
  const negative = amount.startsWith("-");
  const unsigned = negative ? amount.slice(1) : amount;
  const [whole = "0", fraction = ""] = unsigned.split(".");
  const minorDigits = `${whole}${fraction.padEnd(currency.scale, "0")}`.replace(/^0+(?=\d)/, "");
  const sign = negative && minorDigits !== "0" ? "-" : "";
  return Object.freeze({
    minorUnits: `${sign}${minorDigits}`,
    currency,
  });
}

export function exchangeRate(factor = "0.001", from = ARS, to = USD) {
  return { from, to, factor };
}

export function deterministicClock() {
  let tick = 0;
  const base = Date.parse("2026-01-01T00:00:00.000Z");
  return {
    now() {
      tick += 1;
      return new Date(base + tick * 1000);
    },
  };
}

export function deterministicIds(prefix = "id") {
  let sequence = 0;
  return {
    newId() {
      sequence += 1;
      return `${prefix}-${sequence}`;
    },
  };
}

export function costingApi(unitOfWork, companyId) {
  const scope = new CompanyScope(companyId);
  return {
    scope,
    unitOfWork,
    commands: {
      setConfig: (dto) => CostingCommands.setMethodConfig(unitOfWork, scope, dto),
      setCurrency: (currency = USD) =>
        CostingCommands.setFunctionalCurrency(unitOfWork, scope, { currency }),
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
      inventoryValue: (dto = {}) => CostingQueries.inventoryValue(unitOfWork, scope, dto),
      costOfSales: (dto) => CostingQueries.costOfSales(unitOfWork, scope, dto),
      costLayers: (dto) => CostingQueries.costLayers(unitOfWork, scope, dto),
      costAdjustments: (dto = {}) => CostingQueries.costAdjustments(unitOfWork, scope, dto),
      costOutflows: (dto = {}) => CostingQueries.costOutflows(unitOfWork, scope, dto),
      costTransfers: (dto = {}) => CostingQueries.costTransfers(unitOfWork, scope, dto),
    },
  };
}

export function createMemoryEnvironment({ companyId = "company-a", clock, idGenerator } = {}) {
  const store = createMemoryCostingStore({
    clock: clock ?? deterministicClock(),
    idGenerator: idGenerator ?? deterministicIds(),
  });
  return {
    store,
    ...costingApi(store.unitOfWork, companyId),
  };
}

export function createPgEnvironment(db, { companyId = "company-a" } = {}) {
  return {
    db,
    ...costingApi(db.unitOfWork, companyId),
  };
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
    documentMoney: overrides.documentMoney ?? money("1000.00"),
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
    amount: overrides.amount ?? money("100.00"),
    reason: overrides.reason ?? "Freight correction",
    occurredAt: overrides.occurredAt ?? "2026-01-15T10:00:00.000Z",
    idempotencyKey,
  };
}

export async function seedWeightedStock(environment) {
  await environment.commands.setCurrency(USD);
  await environment.commands.setConfig({ method: "weighted-average" });
  await environment.commands.recordEntry(
    entryDto({
      source: { kind: "purchase", referenceId: "purchase-1" },
      quantity: "10",
      documentMoney: money("1000.00"),
      occurredAt: "2026-01-01T10:00:00.000Z",
    }),
  );
  await environment.commands.recordEntry(
    entryDto({
      source: { kind: "purchase", referenceId: "purchase-2" },
      quantity: "10",
      documentMoney: money("1500.00"),
      occurredAt: "2026-01-02T10:00:00.000Z",
    }),
  );
}

export async function listPgOutbox(app, companyId) {
  const rows = await withCompanyClient(app, companyId, async (client) => {
    const result = await client.query(
      `select producer, id, company_id, topic, aggregate_id, idempotency_key, payload, status
         from valuation.outbox_message
        where company_id = $1
        order by producer collate "C" asc, id collate "C" asc`,
      [companyId],
    );
    return result.rows;
  });
  return rows.map((row) =>
    Object.freeze({
      producer: row.producer,
      messageId: row.id,
      topic: row.topic,
      companyId: row.company_id,
      aggregateId: row.aggregate_id,
      idempotencyKey: row.idempotency_key,
      payloadVersion: row.payload.payloadVersion,
      payload: row.payload,
      status: row.status,
    }),
  );
}
