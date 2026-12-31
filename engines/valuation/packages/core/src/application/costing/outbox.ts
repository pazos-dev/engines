import type {
  CompanyScope,
  CostEntry,
  CostOfSaleRecord,
  CostOutflowPurpose,
  CostOutflowRecord,
  CostTransferRecord,
} from "../../domain/index.js";
import type { OutboxMessage } from "../shared/index.js";

export const VALUATION_PRODUCER = "valuation";
export const COST_OF_SALE_RECORDED_TOPIC = "valuation.cost-of-sale-recorded";
export const COST_LOSS_RECORDED_TOPIC = "valuation.cost-loss-recorded";
export const COST_SERVICE_CONSUMPTION_RECORDED_TOPIC =
  "valuation.cost-service-consumption-recorded";
export const PURCHASE_RETURN_COST_RECORDED_TOPIC = "valuation.purchase-return-cost-recorded";
export const COST_TRANSFERRED_RECORDED_TOPIC = "valuation.cost-transferred-recorded";
export const CUSTOMER_RETURN_COST_RECORDED_TOPIC = "valuation.customer-return-cost-recorded";

function outflowTopic(purpose: CostOutflowPurpose): string {
  if (purpose === "loss") return COST_LOSS_RECORDED_TOPIC;
  if (purpose === "service-consumption") return COST_SERVICE_CONSUMPTION_RECORDED_TOPIC;
  return PURCHASE_RETURN_COST_RECORDED_TOPIC;
}

export function buildCostOutflowRecordedMessage(
  scope: CompanyScope,
  record: CostOutflowRecord,
): OutboxMessage {
  const payloadVersion = 1;
  return {
    producer: VALUATION_PRODUCER,
    messageId: `cost-outflow:${record.id.value}`,
    topic: outflowTopic(record.purpose),
    companyId: scope.companyId,
    aggregateId: record.id.value,
    idempotencyKey: `cost-outflow:${record.id.value}:recorded`,
    payloadVersion,
    payload: {
      payloadVersion,
      recordId: record.id.value,
      purpose: record.purpose,
      articleId: record.articleId.value,
      warehouseId: record.warehouseId.value,
      source: record.source.toJSON(),
      quantity: record.quantity.toDecimal(),
      cost: record.cost.toJSON(),
      method: record.method,
      ...(record.targetEntryId === undefined ? {} : { targetEntryId: record.targetEntryId.value }),
      occurredAt: record.occurredAt.toISOString(),
    },
  };
}

export function buildCostTransferRecordedMessage(
  scope: CompanyScope,
  record: CostTransferRecord,
): OutboxMessage {
  const payloadVersion = 1;
  return {
    producer: VALUATION_PRODUCER,
    messageId: `cost-transfer:${record.id.value}`,
    topic: COST_TRANSFERRED_RECORDED_TOPIC,
    companyId: scope.companyId,
    aggregateId: record.id.value,
    idempotencyKey: `cost-transfer:${record.id.value}:recorded`,
    payloadVersion,
    payload: {
      payloadVersion,
      recordId: record.id.value,
      articleId: record.articleId.value,
      originWarehouseId: record.originWarehouseId.value,
      destinationWarehouseId: record.destinationWarehouseId.value,
      source: record.source.toJSON(),
      quantity: record.quantity.toDecimal(),
      cost: record.cost.toJSON(),
      originMethod: record.originMethod,
      destinationMethod: record.destinationMethod,
      occurredAt: record.occurredAt.toISOString(),
    },
  };
}

export function buildCustomerReturnRecordedMessage(
  scope: CompanyScope,
  entry: CostEntry,
): OutboxMessage {
  const payloadVersion = 1;
  return {
    producer: VALUATION_PRODUCER,
    messageId: `customer-return:${entry.id.value}`,
    topic: CUSTOMER_RETURN_COST_RECORDED_TOPIC,
    companyId: scope.companyId,
    aggregateId: entry.id.value,
    idempotencyKey: `customer-return:${entry.id.value}:recorded`,
    payloadVersion,
    payload: {
      payloadVersion,
      entryId: entry.id.value,
      articleId: entry.articleId.value,
      warehouseId: entry.warehouseId.value,
      source: entry.source.toJSON(),
      quantity: entry.quantity.toDecimal(),
      cost: entry.functionalMoney.toJSON(),
      occurredAt: entry.occurredAt.toISOString(),
    },
  };
}

export function buildCostOfSaleRecordedMessage(
  scope: CompanyScope,
  record: CostOfSaleRecord,
): OutboxMessage {
  const payloadVersion = 1;
  return {
    producer: VALUATION_PRODUCER,
    messageId: `cost-of-sale:${record.id.value}`,
    topic: COST_OF_SALE_RECORDED_TOPIC,
    companyId: scope.companyId,
    aggregateId: record.id.value,
    idempotencyKey: `cost-of-sale:${record.id.value}:recorded`,
    payloadVersion,
    payload: {
      payloadVersion,
      costOfSaleRecordId: record.id.value,
      articleId: record.articleId.value,
      warehouseId: record.warehouseId.value,
      source: record.source.toJSON(),
      quantity: record.quantity.toDecimal(),
      cost: record.cost.toJSON(),
      method: record.method,
      occurredAt: record.occurredAt.toISOString(),
    },
  };
}
