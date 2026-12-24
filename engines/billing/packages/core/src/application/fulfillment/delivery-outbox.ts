import type { Delivery } from "../../domain/fulfillment/index.js";
import type { OutboxMessageRequest } from "../shared/outbox/index.js";
import type { ResolvedDeliveryLine } from "./ports.js";

export const DELIVERY_COMPLETED_TOPIC = "billing.delivery-completed";

export function buildDeliveryOutboxMessage(
  delivery: Delivery,
  lines: readonly ResolvedDeliveryLine[],
): OutboxMessageRequest {
  return {
    id: `delivery-completed:${delivery.id}`,
    topic: DELIVERY_COMPLETED_TOPIC,
    aggregateId: delivery.id,
    idempotencyKey: `delivery:${delivery.id}:completed`,
    payload: {
      payloadVersion: 1,
      deliveryId: delivery.id,
      saleId: delivery.saleId,
      occurredAt: delivery.occurredAt === null ? null : delivery.occurredAt.toISOString(),
      lines: lines.map((line) => ({
        saleLineId: line.saleLineId,
        kind: line.kind,
        sellableId: line.sellableId,
        articleId: line.articleId,
        warehouseId: line.warehouseId,
        quantity: line.quantity.toDecimal(),
        unitIds: line.unitIds === null ? null : [...line.unitIds],
        lots:
          line.lots === null
            ? null
            : line.lots.map((lot) => ({
                lotId: lot.lotId,
                quantity: lot.quantity.toDecimal(),
              })),
      })),
    },
  };
}
