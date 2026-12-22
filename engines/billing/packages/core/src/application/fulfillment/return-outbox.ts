import { Money, Decimal } from "@pazos-dev/money";

import type { Return } from "../../domain/fulfillment/index.js";
import type { Purchase } from "../../domain/purchases/index.js";
import type { OutboxMessageRequest } from "../shared/outbox/index.js";
import { shareDelta, wholeQuantity } from "./goods-receipt-cost.js";
import type { ResolvedReturnLine } from "./ports.js";

export const RETURN_COMPLETED_TOPIC = "billing.return-completed";
export const COST_RECORDED_TOPIC = "billing.cost-recorded";

const ZERO = Decimal.fromDecimal("0");

export function buildReturnOutboxMessage(
  entry: Return,
  lines: readonly ResolvedReturnLine[],
): OutboxMessageRequest {
  return {
    id: `return-completed:${entry.id}`,
    topic: RETURN_COMPLETED_TOPIC,
    aggregateId: entry.id,
    idempotencyKey: `return:${entry.id}:completed`,
    payload: {
      payloadVersion: 1,
      returnId: entry.id,
      direction: entry.direction,
      saleId: entry.saleId,
      purchaseId: entry.purchaseId,
      reason: entry.reason,
      actorId: entry.actorId,
      occurredAt: entry.occurredAt === null ? null : entry.occurredAt.toISOString(),
      lines: lines.map((line) => ({
        sourceLineId: line.sourceLineId,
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
        destination: line.destination,
      })),
    },
  };
}

export function buildSupplierReturnCostOutboxMessage(
  entry: Return,
  purchase: Purchase,
  lines: readonly ResolvedReturnLine[],
  returnedBefore: ReadonlyMap<string, Decimal>,
): OutboxMessageRequest {
  let totalDeltaMinor = 0n;
  const payloadLines = lines.map((line) => {
    const purchaseLine = purchase.lines.find((candidate) => candidate.lineId === line.sourceLineId);
    const costLine = purchase.costBreakdown.lines.find(
      (candidate) => candidate.lineId === line.sourceLineId,
    );
    if (purchaseLine === undefined || costLine === undefined) {
      throw new Error(`invariant: purchase line ${line.sourceLineId} is missing its cost`);
    }
    const totalQuantity = wholeQuantity(purchaseLine.quantity);
    const beforeQuantity = wholeQuantity(returnedBefore.get(line.sourceLineId) ?? ZERO);
    const afterQuantity = beforeQuantity + wholeQuantity(line.quantity);
    if (afterQuantity > totalQuantity) {
      throw new Error("invariant: return exceeds the purchase line quantity");
    }
    const net = negate(shareDelta(costLine.net, totalQuantity, beforeQuantity, afterQuantity));
    const recoverableTaxes = negate(
      shareDelta(costLine.recoverableTaxes, totalQuantity, beforeQuantity, afterQuantity),
    );
    const nonRecoverableTaxes = negate(
      shareDelta(costLine.nonRecoverableTaxes, totalQuantity, beforeQuantity, afterQuantity),
    );
    const costComponents = negate(
      shareDelta(costLine.costComponents, totalQuantity, beforeQuantity, afterQuantity),
    );
    const cost = negate(shareDelta(costLine.cost, totalQuantity, beforeQuantity, afterQuantity));
    totalDeltaMinor += cost.minorUnits;
    return {
      purchaseLineId: line.sourceLineId,
      articleId: line.articleId,
      warehouseId: line.warehouseId,
      returnedQuantity: line.quantity.toDecimal(),
      cumulativeReturnedQuantity: afterQuantity.toString(),
      totalPurchaseQuantity: purchaseLine.quantity.toDecimal(),
      delta: {
        net: moneyPayload(net),
        recoverableTaxes: moneyPayload(recoverableTaxes),
        nonRecoverableTaxes: moneyPayload(nonRecoverableTaxes),
        costComponents: moneyPayload(costComponents),
        cost: moneyPayload(cost),
      },
    };
  });
  const totalDelta = Money.fromMinorUnits(totalDeltaMinor, purchase.currency);
  return {
    id: `cost-recorded:return:${entry.id}`,
    topic: COST_RECORDED_TOPIC,
    aggregateId: entry.id,
    idempotencyKey: `return:${entry.id}:cost-recorded`,
    payload: {
      payloadVersion: 1,
      kind: "supplier-return",
      returnId: entry.id,
      purchaseId: purchase.id,
      occurredAt: entry.occurredAt === null ? null : entry.occurredAt.toISOString(),
      currency: { code: purchase.currency.code, scale: purchase.currency.scale },
      delta: moneyPayload(totalDelta),
      lines: payloadLines,
    },
  };
}

function negate(value: Money): Money {
  return Money.fromMinorUnits(-value.minorUnits, value.currency);
}

function moneyPayload(value: Money): { readonly minorUnits: string; readonly currency: unknown } {
  return { minorUnits: value.minorUnits.toString(), currency: value.currency.toJSON() };
}
