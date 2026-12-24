import type { Decimal } from "@pazos-dev/money";

import { RoundingPolicy } from "../../domain/calculation/index.js";
import { FulfillmentError } from "../../domain/fulfillment/index.js";
import { FulfillmentRules } from "../../domain/fulfillment/rules.js";
import type { StockPolicy } from "../../domain/fulfillment/index.js";
import { SaleError, type Sale } from "../../domain/sales/index.js";
import type { SaleStockLine, SaleConfirmationContext, StockItem } from "./ports.js";
import type { ConfirmSaleDto } from "./dto.js";

const PAIR_SEP = "\u0000";

export function requireSaleId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw SaleError.invalidId();
  }
  return value.trim();
}

export function stockLinesOf(sale: Sale): readonly SaleStockLine[] {
  const lines: SaleStockLine[] = [];
  for (const line of sale.lines) {
    if (line.kind !== "product" || line.stockEffect === null) continue;
    const quantity = FulfillmentRules.positiveInteger(line.quantity);
    lines.push(
      Object.freeze({
        lineId: line.lineId,
        articleId: line.stockEffect.articleId,
        warehouseId: line.stockEffect.warehouseId,
        quantity,
        lotIds:
          line.stockEffect.lotIds === undefined
            ? null
            : Object.freeze([...line.stockEffect.lotIds]),
      }),
    );
  }
  return Object.freeze(lines);
}

export function buildReserveItems(lines: readonly SaleStockLine[]): readonly StockItem[] {
  const byPair = new Map<string, { articleId: string; warehouseId: string; quantity: Decimal }>();
  for (const line of lines) {
    const key = `${line.articleId}${PAIR_SEP}${line.warehouseId}`;
    const known = byPair.get(key);
    if (known === undefined) {
      byPair.set(key, {
        articleId: line.articleId,
        warehouseId: line.warehouseId,
        quantity: line.quantity,
      });
    } else {
      known.quantity = known.quantity.add(line.quantity);
    }
  }
  return Object.freeze(
    [...byPair.entries()]
      .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([, entry]) =>
        Object.freeze({
          articleId: entry.articleId,
          warehouseId: entry.warehouseId,
          quantity: entry.quantity,
        }),
      ),
  );
}

export async function confirmSaleWithStock(
  context: SaleConfirmationContext,
  dto: ConfirmSaleDto,
): Promise<Sale> {
  const saleId = requireSaleId(dto.saleId);
  const policy: StockPolicy = FulfillmentRules.stockPolicy(dto.stockPolicy);
  const expiresAt = FulfillmentRules.expiresAt(dto.expiresAt);
  const current = await context.sales.findById(saleId);
  if (current === null) {
    throw SaleError.notFound(saleId);
  }
  // Una venta convertida conserva la politica congelada del presupuesto aceptado.
  const policyRounding =
    current.quoteId !== null
      ? current.roundingPolicy
      : ((context.roundingPolicies === null ? null : await context.roundingPolicies.find("sale"))
          ?.policy ?? RoundingPolicy.default());
  const next = current.confirm(dto.expectedRevision, policyRounding);
  const lines = stockLinesOf(current);
  if (lines.length > 0 && policy === "reserve") {
    if (context.stock === null) {
      throw FulfillmentError.stockPortRequired();
    }
    const items = buildReserveItems(lines);
    await context.stock.reserve({
      reference: saleId,
      items,
      ...(expiresAt === null ? {} : { expiresAt }),
    });
    await context.stock.confirm({ reference: saleId });
  }
  const outcome = await context.saleWriter.update(next, dto.expectedRevision);
  if (outcome === "notFound") {
    throw SaleError.notFound(next.id);
  }
  if (outcome === "revisionConflict") {
    throw SaleError.revisionConflict(next.id, dto.expectedRevision);
  }
  return next;
}
