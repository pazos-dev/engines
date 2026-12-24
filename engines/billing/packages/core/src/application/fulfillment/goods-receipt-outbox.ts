import { Decimal } from "@pazos-dev/money";
import type { Money } from "@pazos-dev/money";

import type { GoodsReceipt } from "../../domain/fulfillment/index.js";
import type { Purchase } from "../../domain/purchases/index.js";
import type { OutboxMessageRequest } from "../shared/outbox/index.js";
import type { ReceiptLineCost } from "./goods-receipt-cost.js";
import type { ReceivedLineQuantity, ResolvedGoodsReceiptLine } from "./ports.js";

const ZERO = Decimal.fromDecimal("0");

export const GOODS_RECEIVED_TOPIC = "billing.goods-received";
export const COST_RECORDED_TOPIC = "billing.cost-recorded";

export function buildGoodsReceivedOutboxMessage(
  receipt: GoodsReceipt,
  purchase: Purchase,
  lines: readonly ResolvedGoodsReceiptLine[],
): OutboxMessageRequest {
  return {
    id: `goods-received:${receipt.id}`,
    topic: GOODS_RECEIVED_TOPIC,
    aggregateId: receipt.id,
    idempotencyKey: `goods-receipt:${receipt.id}:received`,
    payload: {
      payloadVersion: 1,
      receiptId: receipt.id,
      purchaseId: purchase.id,
      invoiceId: receipt.invoiceId,
      quoteId: purchase.quoteId,
      occurredAt: receipt.occurredAt === null ? null : receipt.occurredAt.toISOString(),
      lines: lines.map((line) => ({
        purchaseLineId: line.purchaseLineId,
        articleId: line.articleId,
        warehouseId: line.warehouseId,
        quantity: line.quantity.toDecimal(),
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

export function buildCostRecordedOutboxMessage(
  receipt: GoodsReceipt,
  purchase: Purchase,
  lines: readonly ResolvedGoodsReceiptLine[],
  costs: readonly ReceiptLineCost[],
  previous: readonly ReceivedLineQuantity[],
): OutboxMessageRequest {
  const costByLine = new Map(costs.map((cost) => [cost.purchaseLineId, cost] as const));
  const previousByLine = new Map(
    previous.map((entry) => [entry.purchaseLineId, entry.quantity] as const),
  );
  return {
    id: `cost-recorded:${receipt.id}`,
    topic: COST_RECORDED_TOPIC,
    aggregateId: receipt.id,
    idempotencyKey: `goods-receipt:${receipt.id}:cost-recorded`,
    payload: {
      payloadVersion: 1,
      receiptId: receipt.id,
      purchaseId: purchase.id,
      invoiceId: receipt.invoiceId,
      quoteId: purchase.quoteId,
      occurredAt: receipt.occurredAt === null ? null : receipt.occurredAt.toISOString(),
      currency: { code: purchase.currency.code, scale: purchase.currency.scale },
      counterparty: {
        partyId: purchase.counterparty.partyId,
        name: purchase.counterparty.name,
        taxId: purchase.counterparty.taxId,
        taxCondition: purchase.counterparty.taxCondition,
        address: purchase.counterparty.address,
      },
      lines: lines.map((line) => {
        const cost = costByLine.get(line.purchaseLineId);
        if (cost === undefined) {
          throw new Error(`invariant: receipt cost ${line.purchaseLineId} is missing`);
        }
        const purchaseLine = purchase.lines.find(
          (candidate) => candidate.lineId === line.purchaseLineId,
        );
        if (purchaseLine === undefined) {
          throw new Error(`invariant: purchase line ${line.purchaseLineId} is missing`);
        }
        const before = previousByLine.get(line.purchaseLineId) ?? ZERO;
        return {
          purchaseLineId: line.purchaseLineId,
          articleId: line.articleId,
          warehouseId: line.warehouseId,
          receivedQuantity: line.quantity.toDecimal(),
          cumulativeReceivedQuantity: before.add(line.quantity).toDecimal(),
          totalPurchaseQuantity: purchaseLine.quantity.toDecimal(),
          lots:
            line.lots === null
              ? null
              : line.lots.map((lot) => ({
                  lotId: lot.lotId,
                  quantity: lot.quantity.toDecimal(),
                })),
          net: moneyPayload(cost.net),
          recoverableTaxes: moneyPayload(cost.recoverableTaxes),
          nonRecoverableTaxes: moneyPayload(cost.nonRecoverableTaxes),
          costComponents: moneyPayload(cost.costComponents),
          cost: moneyPayload(cost.cost),
        };
      }),
    },
  };
}

function moneyPayload(value: Money): { readonly minorUnits: string; readonly currency: unknown } {
  return { minorUnits: value.minorUnits.toString(), currency: value.currency.toJSON() };
}
