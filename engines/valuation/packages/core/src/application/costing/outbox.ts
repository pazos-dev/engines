import type { CompanyScope, CostOfSaleRecord } from "../../domain/index.js";
import type { OutboxMessage } from "../shared/index.js";

export const VALUATION_PRODUCER = "valuation";
export const COST_OF_SALE_RECORDED_TOPIC = "valuation.cost-of-sale-recorded";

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
