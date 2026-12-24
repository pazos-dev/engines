import { Decimal } from "@pazos-dev/money";
import type { Money } from "@pazos-dev/money";

import type { GoodsReceipt } from "../../domain/fulfillment/index.js";
import type { Purchase, PurchaseLine } from "../../domain/purchases/index.js";
import type { ReceivedLineQuantity } from "./ports.js";

const ZERO = Decimal.fromDecimal("0");

export interface ReceiptLineCost {
  readonly purchaseLineId: string;
  readonly net: Money;
  readonly recoverableTaxes: Money;
  readonly nonRecoverableTaxes: Money;
  readonly costComponents: Money;
  readonly cost: Money;
}

/**
 * Reparte el costo de cada linea de compra entre recepciones por cantidad recibida acumulada.
 *
 * La porcion acumulada se calcula con `Money.allocate([recibido, pendiente])` y cada recepcion
 * recibe la diferencia contra lo ya reconocido, asi la ultima recepcion toma el remanente exacto y
 * ninguna unidad menor se duplica entre recepciones.
 */
export function allocateReceiptCosts(
  purchase: Purchase,
  receipt: GoodsReceipt,
  previous: readonly ReceivedLineQuantity[],
): readonly ReceiptLineCost[] {
  const previousByLine = new Map(
    previous.map((entry) => [entry.purchaseLineId, entry.quantity] as const),
  );
  return Object.freeze(
    receipt.lines.map((line) => {
      const purchaseLine = findPurchaseLine(purchase, line.purchaseLineId);
      const costLine = purchase.costBreakdown.lines.find(
        (candidate) => candidate.lineId === line.purchaseLineId,
      );
      if (costLine === undefined) {
        throw new Error(`invariant: purchase cost line ${line.purchaseLineId} is missing`);
      }
      const totalQuantity = wholeQuantity(purchaseLine.quantity);
      const before = wholeQuantity(previousByLine.get(line.purchaseLineId) ?? ZERO);
      const after = before + wholeQuantity(line.quantity);
      if (after > totalQuantity) {
        throw new Error("invariant: receipt exceeds the purchase line quantity");
      }
      const net = shareDelta(costLine.net, totalQuantity, before, after);
      const recoverableTaxes = shareDelta(costLine.recoverableTaxes, totalQuantity, before, after);
      const nonRecoverableTaxes = shareDelta(
        costLine.nonRecoverableTaxes,
        totalQuantity,
        before,
        after,
      );
      const costComponents = shareDelta(costLine.costComponents, totalQuantity, before, after);
      const cost = net.add(nonRecoverableTaxes).add(costComponents);
      return Object.freeze({
        purchaseLineId: line.purchaseLineId,
        net,
        recoverableTaxes,
        nonRecoverableTaxes,
        costComponents,
        cost,
      });
    }),
  );
}

function findPurchaseLine(purchase: Purchase, lineId: string): PurchaseLine {
  const line = purchase.lines.find((candidate) => candidate.lineId === lineId);
  if (line === undefined) {
    throw new Error(`invariant: purchase line ${lineId} is missing`);
  }
  return line;
}

export function shareDelta(
  total: Money,
  totalQuantity: bigint,
  before: bigint,
  after: bigint,
): Money {
  return cumulativeShare(total, totalQuantity, after).subtract(
    cumulativeShare(total, totalQuantity, before),
  );
}

function cumulativeShare(total: Money, totalQuantity: bigint, units: bigint): Money {
  if (units <= 0n) {
    return total.subtract(total);
  }
  if (units >= totalQuantity) {
    return total;
  }
  const parts = total.allocate([units, totalQuantity - units]);
  const first = parts[0];
  if (first === undefined) {
    throw new Error("invariant: allocation returned no parts");
  }
  return first;
}

export function wholeQuantity(value: Decimal): bigint {
  if (!(value instanceof Decimal)) {
    throw new Error("invariant: stock quantity must be a Decimal");
  }
  const divisor = 10n ** BigInt(value.scale);
  if (value.coefficient % divisor !== 0n) {
    throw new Error("invariant: stock quantity must be a whole number");
  }
  const whole = value.coefficient / divisor;
  if (whole < 0n) {
    throw new Error("invariant: stock quantity must not be negative");
  }
  return whole;
}
